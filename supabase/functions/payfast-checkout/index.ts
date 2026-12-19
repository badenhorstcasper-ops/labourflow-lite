import { corsHeaders } from "npm:@supabase/supabase-js@2/cors";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  ALLOWED_PAYMENT_METHODS,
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
import { annualPrice, decideTrialOffer, offerFirstMonthPrice } from "../_shared/offers.ts";

const TRIAL_DAYS = 7;
/** Someone who arrives through a friend's invite link gets double the trial. */
const REFERRED_TRIAL_DAYS = 14;
const MIN_CHARGE_ZAR = 5;

function json(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function cleanEmail(value: unknown) {
  if (typeof value !== "string") return "";
  return value.trim().toLowerCase();
}

function isValidEmail(email: string) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function trialBillingDate(days: number = TRIAL_DAYS) {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

async function userFromRequest(req: Request) {
  const authHeader = req.headers.get("Authorization");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY");
  if (!authHeader?.startsWith("Bearer ") || !supabaseUrl || !anonKey) {
    return { id: null as string | null, email: null as string | null };
  }
  const client = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const token = authHeader.replace("Bearer ", "");
  const { data, error } = await client.auth.getClaims(token);
  if (error || !data?.claims?.sub) return { id: null, email: null };
  const claimEmail = typeof data.claims.email === "string" ? data.claims.email : null;
  return { id: data.claims.sub, email: claimEmail };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return json({ error: "Checkout is not ready. Please try again shortly." }, 500);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch (_) {
    return json({ error: "Please enter a valid email address and choose a plan." }, 400);
  }

  const planName = typeof body.planName === "string" ? body.planName : "";
  if (!PLAN_NAMES.has(planName as PlanName)) {
    return json({ error: "Please choose Solo, Business, Professional or Enterprise." }, 400);
  }

  const authedUser = await userFromRequest(req);
  const requestedEmail = cleanEmail(body.email);
  const email = cleanEmail(authedUser.email || requestedEmail);
  if (!isValidEmail(email)) {
    return json({ error: "Please enter a valid email address before starting the trial." }, 400);
  }

  const rawMethod = typeof body.paymentMethod === "string" ? body.paymentMethod.trim().toLowerCase() : "";
  const paymentMethod = ALLOWED_PAYMENT_METHODS.has(rawMethod) ? rawMethod : null;

  let referralCode: string | null = null;
  const rawRef = typeof body.referralCode === "string" ? body.referralCode.trim().toUpperCase() : "";
  if (rawRef && /^INR-[A-Z0-9]{4,12}$/.test(rawRef)) {
    const probe = createClient(supabaseUrl, serviceKey);
    const { data: sp } = await probe
      .from("salespersons")
      .select("id")
      .eq("referral_code", rawRef)
      .eq("status", "active")
      .maybeSingle();
    if (sp?.id) referralCode = rawRef;
  }

  const origin = safeOrigin(req);
  const payNow = typeof body.mode === "string" && body.mode.toLowerCase() === "now";
  const interval: "monthly" | "yearly" = body.interval === "yearly" && payNow ? "yearly" : "monthly";
  const fullAmount = interval === "yearly"
    ? annualPrice(planName)!
    : PLAN_PRICES[planName as PlanName];
  const admin = createClient(supabaseUrl, serviceKey);

  // 20% off first month for users converting from a free trial
  let offerKind: string | null = null;
  let firstPaymentBase = fullAmount;
  if (authedUser.id && payNow && interval === "monthly" && body.applyOffer === true) {
    const [{ data: sub }, { data: paid }] = await Promise.all([
      admin.from("subscriptions").select("trial_ends_at").eq("user_id", authedUser.id)
        .order("updated_at", { ascending: false }).limit(1).maybeSingle(),
      admin.from("payfast_transactions").select("id").eq("user_id", authedUser.id)
        .eq("status", "complete").gt("amount", 0).limit(1),
    ]);
    const decision = decideTrialOffer({
      trialEndsAt: (sub?.trial_ends_at as string | null) ?? null,
      hasPaidBefore: (paid ?? []).length > 0,
    });
    if (decision.eligible) {
      offerKind = decision.kind;
      firstPaymentBase = offerFirstMonthPrice(planName)!;
    }
  }

  let trialDays = TRIAL_DAYS;
  if (authedUser.id) {
    const { data: invited } = await admin
      .from("referral_signups")
      .select("id")
      .eq("referred_user_id", authedUser.id)
      .neq("status", "blocked")
      .maybeSingle();
    if (invited?.id) trialDays = REFERRED_TRIAL_DAYS;
  }

  let creditApplied = 0;
  const creditIds: string[] = [];
  if (authedUser.id && payNow) {
    const { data: credits } = await admin
      .from("referral_credits")
      .select("id, amount_zar")
      .eq("user_id", authedUser.id)
      .eq("status", "granted")
      .order("created_at", { ascending: true });
    const maxUsable = Math.max(0, firstPaymentBase - MIN_CHARGE_ZAR);
    for (const c of credits ?? []) {
      if (creditApplied >= maxUsable) break;
      const value = Number(c.amount_zar) || 0;
      if (creditApplied + value > maxUsable) continue;
      creditApplied += value;
      creditIds.push(c.id as string);
    }
  }

  const amount = Math.max(0, firstPaymentBase - creditApplied);
  const billingDate = payNow ? new Date().toISOString().slice(0, 10) : trialBillingDate(trialDays);
  const mPaymentId = globalThis.crypto.randomUUID();

  const { error: txError } = await admin.from("payfast_transactions").insert({
    user_id: authedUser.id,
    email,
    m_payment_id: mPaymentId,
    plan_name: planName,
    amount: payNow ? amount : 1, // R1.00 card verification charge (auto-refunded on trial authorization)
    status: "pending",
    billing_date: billingDate,
    referral_code: referralCode,
    referral_credit_zar: creditApplied,
    pay_mode: payNow ? "now" : "trial",
    billing_interval: interval,
    recurring_amount: fullAmount,
    offer_kind: offerKind,
  });

  if (txError) {
    console.error("Could not create tracking record", txError);
    return json({ error: "Checkout could not start. Please try again." }, 500);
  }

  if (creditIds.length) {
    await admin
      .from("referral_credits")
      .update({ status: "reserved", note: `Reserved for checkout ${mPaymentId}` })
      .in("id", creditIds);
  }

  try {
    // For full-price immediate subscriptions, attach the Paystack Plan Code directly.
    // For trials (7 or 14 days), authorize R1.00 today (auto-refunded) and create the
    // Paystack Subscription with start_date = billingDate in paystack-webhook on charge.success.
    const isDiscountedFirstMonth = payNow && amount !== fullAmount;
    const planCode = payNow && !isDiscountedFirstMonth ? paystackPlanCode(planName, interval) : undefined;
    const amountCents = payNow ? Math.round(amount * 100) : TRIAL_VERIFY_CENTS;
    const itemName = checkoutItemName(planName, payNow, trialDays) + (interval === "yearly" ? " (annual)" : "");

    const initialized = await initializePaystackTransaction({
      email,
      amountCents,
      reference: mPaymentId,
      callbackUrl: `${origin}/payment-success?plan=${encodeURIComponent(planName)}&m=${encodeURIComponent(mPaymentId)}`,
      planCode,
      metadata: {
        app: "cara",
        plan_name: planName,
        pay_mode: payNow ? "now" : "trial",
        billing_interval: interval,
        billing_date: billingDate,
        trial_days: payNow ? 0 : trialDays,
        preferred_method: paymentMethod ?? "all",
        cancel_action: `${origin}/payment-cancelled?m=${encodeURIComponent(mPaymentId)}`,
        custom_fields: [
          { display_name: "Plan", variable_name: "plan", value: itemName },
          { display_name: "Merchant", variable_name: "merchant", value: "Casper Badenhorst t/a iNRECO Consulting" },
        ],
      },
    });

    return json({
      authorizationUrl: initialized.authorizationUrl,
      actionUrl: initialized.authorizationUrl,
      fields: {},
      billingDate,
      mPaymentId,
    });
  } catch (e) {
    console.error("Paystack initialize failed", e);
    return json({ error: e instanceof Error ? e.message : "Checkout could not start. Please try again." }, 502);
  }
});
