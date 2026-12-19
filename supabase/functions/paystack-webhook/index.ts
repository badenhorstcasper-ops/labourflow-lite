// Paystack webhook handler for CARA Pocket Consultant (labourflow-lite).
//
// Verifies x-paystack-signature (HMAC-SHA512 using PAYSTACK_SECRET_KEY) and handles:
//   - charge.success:
//       * pay_mode === "trial": schedules the Paystack Subscription starting on tx.billing_date
//         (7 or 14 days out), auto-refunds the R1.00 card verification charge, and activates
//         the user's "trialing" subscription until trial_ends_at.
//       * pay_mode === "now" (and recurring renewals): activates/extends "active" subscription,
//         applies reserved referral credits, and attributes salesperson referrals.
//   - subscription.create: stores paystack:<subscription_code> on subscriptions.payfast_token.
//   - subscription.disable / subscription.not_renew: marks subscription cancelled.
//   - invoice.payment_failed: marks subscription past_due.
import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  createPaystackSubscription,
  paystackPlanCode,
  refundPaystackTransaction,
  verifyPaystackSignature,
} from "../_shared/paystack.ts";

const PLAN_RANK: Record<string, number> = {
  Solo: 1,
  Business: 2,
  Professional: 3,
  Enterprise: 4,
};

function nextPaidUntil(existingPaidUntil: string | null, interval: "monthly" | "yearly"): string {
  const baseMs = existingPaidUntil ? Math.max(Date.now(), new Date(existingPaidUntil).getTime()) : Date.now();
  const next = new Date(baseMs);
  if (interval === "yearly") next.setFullYear(next.getFullYear() + 1);
  else next.setMonth(next.getMonth() + 1);
  return next.toISOString();
}

function ok() {
  return new Response("OK", { status: 200, headers: corsHeaders });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return ok();

  const raw = await req.text();
  const sig = req.headers.get("x-paystack-signature");
  if (!(await verifyPaystackSignature(raw, sig))) {
    return new Response("Bad signature", { status: 400, headers: corsHeaders });
  }

  let payload: { event?: string; data?: Record<string, any> };
  try {
    payload = JSON.parse(raw);
  } catch {
    return new Response("Bad JSON", { status: 400, headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const supabase = createClient(supabaseUrl, serviceKey);

  const event = String(payload.event ?? "");
  const data = payload.data ?? {};
  const reference = typeof data.reference === "string" ? data.reference.trim() : null;
  const providerRef = data.id != null ? `paystack:${String(data.id)}` : reference ? `paystack:${reference}` : null;
  const subCode = typeof data.subscription_code === "string" && data.subscription_code.trim()
    ? data.subscription_code.trim()
    : null;
  const now = new Date().toISOString();

  if (event === "charge.success") {
    const currency = String(data.currency ?? "").toUpperCase();
    if (currency && currency !== "ZAR") return ok();

    let tx: any = null;
    if (reference) {
      const { data: found } = await supabase
        .from("payfast_transactions")
        .select("*")
        .eq("m_payment_id", reference)
        .maybeSingle();
      tx = found;
    }

    // Recurring renewal fallback via payfast_token = paystack:<subCode> or email
    if (!tx && (subCode || data.customer?.email)) {
      const query = subCode
        ? supabase.from("subscriptions").select("*").eq("payfast_token", `paystack:${subCode}`).maybeSingle()
        : supabase.from("subscriptions").select("*").eq("email", String(data.customer.email).toLowerCase()).order("updated_at", { ascending: false }).limit(1).maybeSingle();
      const { data: existingSub } = await query;
      if (existingSub) {
        tx = {
          id: null,
          user_id: existingSub.user_id,
          email: existingSub.email,
          plan_name: existingSub.plan_name,
          billing_interval: existingSub.billing_interval ?? "monthly",
          pay_mode: "now",
          billing_date: null,
          referral_code: null,
          status: "complete",
        };
      }
    }

    if (!tx) return ok();

    const isTrialSetup = tx.pay_mode === "trial";
    const interval: "monthly" | "yearly" = tx.billing_interval === "yearly" ? "yearly" : "monthly";
    const trialEndsAt = tx.billing_date ? new Date(`${tx.billing_date}T00:00:00.000Z`).toISOString() : null;
    let paystackToken = subCode
      ? `paystack:${subCode}`
      : data.authorization?.authorization_code
        ? `paystack_auth:${data.authorization.authorization_code}`
        : null;

    // For card-backed 7/14-day trials, schedule the Paystack Subscription to start on trialEndsAt
    // and auto-refund the R1.00 card verification charge.
    if (isTrialSetup) {
      const planCode = paystackPlanCode(tx.plan_name, interval);
      const customerCode = data.customer?.customer_code ?? data.customer?.email ?? tx.email;
      const authCode = data.authorization?.authorization_code;
      if (planCode && customerCode && trialEndsAt) {
        const subCreated = await createPaystackSubscription({
          customer: String(customerCode),
          plan: planCode,
          authorization: authCode ? String(authCode) : undefined,
          startDateIso: trialEndsAt,
        });
        if (subCreated.ok && subCreated.subscriptionCode) {
          paystackToken = `paystack:${subCreated.subscriptionCode}`;
        }
      }
      if (data.id != null) {
        await refundPaystackTransaction(data.id);
      }
    }

    if (tx.id) {
      await supabase.from("payfast_transactions").update({
        status: "complete",
        pf_payment_id: providerRef,
        ...(paystackToken ? { payfast_token: paystackToken } : {}),
        raw_itn: payload,
        updated_at: now,
      }).eq("id", tx.id);
    }

    // Look up existing subscription by user_id or email
    const { data: sub } = tx.user_id
      ? await supabase.from("subscriptions").select("*").eq("user_id", tx.user_id).order("updated_at", { ascending: false }).limit(1).maybeSingle()
      : await supabase.from("subscriptions").select("*").eq("email", tx.email).order("updated_at", { ascending: false }).limit(1).maybeSingle();

    const existingLive =
      !!sub &&
      (sub.status === "active" || sub.status === "trialing") &&
      !!sub.paid_until &&
      new Date(sub.paid_until).getTime() > Date.now();
    const keepExistingPlan = existingLive && (PLAN_RANK[tx.plan_name] ?? 0) < (PLAN_RANK[sub?.plan_name ?? ""] ?? 0);

    const subscriptionRow: Record<string, unknown> = {
      user_id: tx.user_id ?? sub?.user_id ?? null,
      email: tx.email,
      plan_name: keepExistingPlan ? sub!.plan_name : tx.plan_name,
      ...(keepExistingPlan ? {} : { billing_interval: interval }),
      status: isTrialSetup ? "trialing" : "active",
      trial_ends_at: isTrialSetup ? trialEndsAt : null,
      paid_until: isTrialSetup ? trialEndsAt : nextPaidUntil(sub?.paid_until ?? null, interval),
      pf_payment_id: providerRef,
      provisional_until: null,
      payfast_status: "running",
      payfast_checked_at: now,
      payfast_note: keepExistingPlan ? `Extra payment recorded; kept ${sub!.plan_name}` : null,
      updated_at: now,
      ...(paystackToken ? { payfast_token: paystackToken } : {}),
    };

    if (sub) {
      await supabase.from("subscriptions").update(subscriptionRow).eq("id", sub.id);
    } else {
      await supabase.from("subscriptions").insert(subscriptionRow);
    }

    // Apply reserved referral credits on paid checkout
    if (!isTrialSetup && reference && tx.user_id) {
      await supabase
        .from("referral_credits")
        .update({ status: "applied", applied_at: now, note: `Applied to payment ${reference}` })
        .eq("user_id", tx.user_id)
        .eq("status", "reserved")
        .like("note", `%${reference}%`);
    }

    // Attribute salesperson referral if captured
    if (tx.referral_code && tx.user_id) {
      try {
        const { data: sp } = await supabase
          .from("salespersons")
          .select("id")
          .eq("referral_code", tx.referral_code)
          .maybeSingle();
        if (sp?.id) {
          await supabase.from("referrals").upsert(
            {
              subscriber_user_id: tx.user_id,
              salesperson_id: sp.id,
              plan_name: tx.plan_name,
              status: "active",
            },
            { onConflict: "subscriber_user_id" },
          );
        }
      } catch {
        // non-fatal
      }
    }

    return ok();
  }

  if (event === "subscription.create" && subCode) {
    const email = String(data.customer?.email ?? "").toLowerCase();
    if (email) {
      await supabase
        .from("subscriptions")
        .update({ payfast_token: `paystack:${subCode}`, payfast_status: "running", updated_at: now })
        .eq("email", email);
    }
    return ok();
  }

  if ((event === "subscription.disable" || event === "subscription.not_renew") && subCode) {
    await supabase
      .from("subscriptions")
      .update({ status: "cancelled", payfast_status: "stopped", updated_at: now })
      .eq("payfast_token", `paystack:${subCode}`);
    return ok();
  }

  if (event === "invoice.payment_failed") {
    const token = typeof data.subscription?.subscription_code === "string"
      ? `paystack:${data.subscription.subscription_code}`
      : subCode
        ? `paystack:${subCode}`
        : null;
    if (token) {
      await supabase
        .from("subscriptions")
        .update({ payfast_status: "past_due", updated_at: now })
        .eq("payfast_token", token);
    }
    return ok();
  }

  return ok();
});
