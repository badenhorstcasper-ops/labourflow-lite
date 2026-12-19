import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  PLAN_NAMES,
  PLAN_PRICES,
  type PlanName,
  checkoutItemName,
  safeOrigin,
} from "../_shared/payfast.ts";
import {
  TRIAL_VERIFY_CENTS,
  initializePaystackTransaction,
  paystackPlanCode,
} from "../_shared/paystack.ts";

const SESSION_MINUTES = 30;

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) return json({ error: "Payment link is not ready." }, 500);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch (_) {
    return json({ error: "This payment link is not valid." }, 400);
  }

  const reference = typeof body.reference === "string" ? body.reference.trim() : "";
  if (!/^[0-9a-fA-F-]{36}$/.test(reference)) {
    return json({ error: "This payment link is not valid." }, 400);
  }

  const admin = createClient(supabaseUrl, serviceKey);
  const { data: tx } = await admin
    .from("payfast_transactions")
    .select("m_payment_id, email, plan_name, amount, billing_date, referral_code, status, created_at, pay_mode, billing_interval")
    .eq("m_payment_id", reference)
    .maybeSingle();

  if (!tx) return json({ error: "This payment link is not valid." }, 404);
  if (tx.status !== "pending") {
    return json({ error: "This payment has already been dealt with. Please start again." }, 409);
  }

  const ageMinutes = (Date.now() - new Date(tx.created_at as string).getTime()) / 60000;
  if (ageMinutes > SESSION_MINUTES) {
    return json({ error: "This payment code has expired. Please generate a new one." }, 410);
  }

  const planName = String(tx.plan_name || "");
  if (!PLAN_NAMES.has(planName as PlanName)) {
    return json({ error: "This payment link is not valid." }, 400);
  }

  const payNow = tx.pay_mode === "now";
  const interval: "monthly" | "yearly" = tx.billing_interval === "yearly" ? "yearly" : "monthly";
  const fullAmount = PLAN_PRICES[planName as PlanName];
  const trialDays = Math.max(
    1,
    Math.round(
      (new Date(`${tx.billing_date}T00:00:00Z`).getTime() - new Date(tx.created_at as string).getTime()) / 86400000,
    ),
  );
  const origin = safeOrigin(req);

  try {
    const amountCents = payNow ? Math.round((Number(tx.amount) || fullAmount) * 100) : TRIAL_VERIFY_CENTS;
    const planCode = payNow ? paystackPlanCode(planName, interval) : undefined;
    const initialized = await initializePaystackTransaction({
      email: String(tx.email || ""),
      amountCents,
      reference: String(tx.m_payment_id),
      callbackUrl: `${origin}/payment-success?plan=${encodeURIComponent(planName)}&m=${encodeURIComponent(String(tx.m_payment_id))}`,
      planCode,
      metadata: {
        app: "cara",
        plan_name: planName,
        pay_mode: payNow ? "now" : "trial",
        billing_interval: interval,
        billing_date: String(tx.billing_date),
        item_name: checkoutItemName(planName, payNow, trialDays),
      },
    });

    return json({
      authorizationUrl: initialized.authorizationUrl,
      actionUrl: initialized.authorizationUrl,
      fields: {},
      planName,
      amountToday: payNow ? Number(tx.amount) || fullAmount : 0,
      recurringAmount: fullAmount,
      billingDate: String(tx.billing_date),
    });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "Could not resume checkout." }, 502);
  }
});
