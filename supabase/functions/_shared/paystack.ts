// Shared Paystack South Africa helpers for CARA Pocket Consultant (labourflow-lite).
// Uses Deno Web Crypto API for HMAC-SHA512 webhook signature verification.

const PAYSTACK_API = "https://api.paystack.co";

/** Minimum ZAR verification charge (R1.00 = 100 cents) used for card-backed 7/14-day trials (auto-refunded after card authorization). */
export const TRIAL_VERIFY_CENTS = 100;

export function paystackSecretKey(): string {
  const key = (Deno.env.get("PAYSTACK_SECRET_KEY") ?? "").trim();
  if (!key) throw new Error("Checkout is being finalised (PAYSTACK_SECRET_KEY missing).");
  return key;
}

/**
 * Resolve optional Paystack Plan Code from env for a given plan + billing interval.
 * E.g. ("Solo", "monthly") -> Deno.env.get("PAYSTACK_PLAN_SOLO_MONTHLY")
 *      ("Business", "yearly") -> Deno.env.get("PAYSTACK_PLAN_BUSINESS_YEARLY")
 */
export function paystackPlanCode(planName: string, interval: "monthly" | "yearly"): string | undefined {
  const envKey = `PAYSTACK_PLAN_${planName.toUpperCase()}_${interval.toUpperCase()}`;
  const val = (Deno.env.get(envKey) ?? "").trim();
  return val || undefined;
}

/** Timing-safe HMAC-SHA512 verification of x-paystack-signature. */
export async function verifyPaystackSignature(
  rawBody: string,
  signatureHeader: string | null,
): Promise<boolean> {
  const secret = (Deno.env.get("PAYSTACK_SECRET_KEY") ?? "").trim();
  const sig = (signatureHeader ?? "").trim().toLowerCase();
  if (!secret || !sig) return false;

  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, enc.encode(rawBody));
  const expected = Array.from(new Uint8Array(mac))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  }
  return diff === 0;
}

export interface PaystackInitializeParams {
  email: string;
  amountCents: number;
  reference: string;
  callbackUrl: string;
  planCode?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Initialize a Paystack transaction in ZAR (amount in cents/kobo).
 * Channels are omitted so Cards, Apple Pay, Google Pay, Capitec Pay,
 * Ozow Instant EFT and SnapScan are all automatically available.
 */
export async function initializePaystackTransaction(params: PaystackInitializeParams) {
  const secret = paystackSecretKey();
  const body: Record<string, unknown> = {
    email: params.email,
    amount: Math.round(params.amountCents),
    currency: "ZAR",
    reference: params.reference,
    callback_url: params.callbackUrl,
    metadata: params.metadata ?? {},
  };
  if (params.planCode) body.plan = params.planCode;

  const res = await fetch(`${PAYSTACK_API}/transaction/initialize`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.status || !json?.data?.authorization_url) {
    throw new Error(json?.message || `Paystack initialize failed (${res.status})`);
  }
  return {
    authorizationUrl: String(json.data.authorization_url),
    accessCode: String(json.data.access_code ?? ""),
    reference: String(json.data.reference ?? params.reference),
  };
}

/** Create a Paystack Subscription starting on a future startDate (used for 7-day / 14-day free trials). */
export async function createPaystackSubscription(params: {
  customer: string;
  plan: string;
  authorization?: string;
  startDateIso: string;
}): Promise<{ ok: boolean; subscriptionCode?: string; detail: string }> {
  const secret = paystackSecretKey();
  const body: Record<string, unknown> = {
    customer: params.customer,
    plan: params.plan,
    start_date: params.startDateIso,
  };
  if (params.authorization) body.authorization = params.authorization;

  const res = await fetch(`${PAYSTACK_API}/subscription`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.status) {
    return { ok: false, detail: json?.message || `HTTP ${res.status}` };
  }
  return {
    ok: true,
    subscriptionCode: json.data?.subscription_code ? String(json.data.subscription_code) : undefined,
    detail: "created",
  };
}

/** Best-effort refund of the R1.00 card verification charge after trial authorization. */
export async function refundPaystackTransaction(transactionId: string | number): Promise<void> {
  try {
    const secret = paystackSecretKey();
    await fetch(`${PAYSTACK_API}/refund`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ transaction: String(transactionId) }),
    });
  } catch (e) {
    console.error("Paystack trial verification refund failed (non-fatal)", e);
  }
}

export async function disablePaystackSubscription(subscriptionCode: string): Promise<{ ok: boolean; detail: string }> {
  const secret = paystackSecretKey();
  const getRes = await fetch(`${PAYSTACK_API}/subscription/${encodeURIComponent(subscriptionCode)}`, {
    method: "GET",
    headers: { Authorization: `Bearer ${secret}` },
  });
  const getJson = await getRes.json().catch(() => null);
  const emailToken = getJson?.data?.email_token;
  if (!emailToken) {
    if (getJson?.data?.status === "non-renewing" || getJson?.data?.status === "cancelled") {
      return { ok: true, detail: "already_non_renewing" };
    }
    return { ok: false, detail: "missing_email_token" };
  }

  const res = await fetch(`${PAYSTACK_API}/subscription/disable`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ code: subscriptionCode, token: emailToken }),
  });
  const text = (await res.text()).slice(0, 200);
  return { ok: res.ok, detail: text };
}
