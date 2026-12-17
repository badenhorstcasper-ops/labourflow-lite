import { useEffect, useState } from "react";
import { trackStep } from "@/lib/funnel";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Check } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { Button } from "@/components/ui/button";
import Seo from "@/components/Seo";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import InstallAppButton from "@/components/InstallAppButton";
import BackHomeBar from "@/components/BackHomeBar";
import PayfastPayOptions from "@/components/PayfastPayOptions";
import { rememberTrialPlan, startFreeTrial as startTrial } from "@/lib/trial";
import { annualPrice, offerFirstMonthPrice } from "@/lib/offers";
import { useTrialOffer, formatOfferEnd } from "@/hooks/useTrialOffer";

const rand = (n: number) => `R${n.toLocaleString("en-ZA").replace(/\s/g, ",")}`;

const TRIAL_DAYS = 7;

type PlanKind = "paid" | "contact";

type Plan = {
  name: string;
  amount: number;
  priceLabel: string;
  priceSuffix: string;
  tagline: string;
  description: string;
  features: string[];
  cta: string;
  kind: PlanKind;
  trial?: boolean;
  highlight?: boolean;
};

const PLANS: Plan[] = [
  {
    name: "Solo",
    amount: 259,
    priceLabel: "R259",
    priceSuffix: "per month · 1 user",
    tagline: "per month · 1 user",
    description: "For individuals getting started.",
    features: [
      "CARA AI adviser — 50 AI questions a month",
      "Built-in topic guides & checklists (unlimited)",
      "All documents",
      "CCMA deadline tracker with reminders",
      "1 user",
    ],
    cta: "Start 7-day free trial",
    kind: "paid",
    trial: true,
  },
  {
    name: "Business",
    amount: 599,
    priceLabel: "R599",
    priceSuffix: "per month · up to 5 users",
    tagline: "per month · up to 5 users",
    description: "For small teams.",
    features: [
      "Unlimited AI questions (fair use)",
      "Up to 5 registered users",
      "All documents",
      "CARA AI adviser",
      "Built-in topic guides & checklists",
      "CCMA deadline tracker with reminders",
    ],
    cta: "Start 7-day free trial",
    kind: "paid",
    trial: true,
    highlight: true,
  },
  {
    name: "Professional",
    amount: 1499,
    priceLabel: "R1,499",
    priceSuffix: "per month · up to 10 users",
    tagline: "per month · up to 10 users",
    description: "For growing companies.",
    features: [
      "Everything in Business",
      "Up to 10 registered users",
      "CARA as your dedicated AI adviser",
      "WhatsApp support",
    ],
    cta: "Start 7-day free trial",
    kind: "paid",
    trial: true,
  },
  {
    name: "Enterprise",
    amount: 3999,
    priceLabel: "R3,999",
    priceSuffix: "per month · up to 15 users",
    tagline: "per month · up to 15 users",
    description: "For large organisations.",
    features: [
      "Everything in Professional",
      "Up to 15 registered users",
      "CARA as always-on IR adviser",
      "Yearly option — save 20%",
      "WhatsApp support",
    ],
    cta: "Start 7-day free trial",
    kind: "paid",
    trial: true,
  },
];

function trialBillingDate(): string {
  const d = new Date();
  d.setDate(d.getDate() + TRIAL_DAYS);
  // PayFast expects YYYY-MM-DD
  return d.toISOString().slice(0, 10);
}

type CheckoutResponse = {
  actionUrl?: string;
  fields?: Record<string, string>;
  billingDate?: string;
  mPaymentId?: string;
};

async function functionErrorMessage(error: unknown) {
  if (error instanceof FunctionsHttpError) {
    const text = await error.context.text();
    try {
      const parsed = JSON.parse(text) as { error?: string; details?: string };
      if (parsed.error?.includes("13-character merchant key")) {
        return "Checkout is being finalised. Please try again in a minute — if it persists, WhatsApp 084 402 7029.";
      }
      return [parsed.error, parsed.details].filter(Boolean).join(" ") || text;
    } catch (_) {
      return text || error.message;
    }
  }
  return error instanceof Error ? error.message : "Checkout could not start. Please try again.";
}

function submitPreparedCheckout(actionUrl: string, fields: Record<string, string>) {
  const form = document.createElement("form");
  form.method = "POST";
  form.action = actionUrl;
  Object.entries(fields).forEach(([name, value]) => {
    if (!value) return;
    const input = document.createElement("input");
    input.type = "hidden";
    input.name = name;
    input.value = value;
    form.appendChild(input);
  });
  document.body.appendChild(form);
  form.submit();
}

const REASON_MESSAGES: Record<string, string> = {
  trial_ended: "Your 7-day free trial has ended. Pick a plan to keep using iNRECO.",
  subscription_cancelled: "Your subscription is cancelled. Re-subscribe to keep using iNRECO.",
  no_subscription: "You need an active plan to use iNRECO. Start your 7-day free trial below.",
  payment_processing: "We're still waiting for PayFast to confirm your payment. This usually takes a few minutes — refresh this page shortly. If it has been more than a day, WhatsApp us on 084 402 7029 with your payment reference.",
};

const Pricing = () => {
  const navigate = useNavigate();
  const [userId, setUserId] = useState<string | null>(null);
  const [userEmail, setUserEmail] = useState<string>("");
  const [guestEmail, setGuestEmail] = useState<string>("");
  const [busyPlan, setBusyPlan] = useState<string | null>(null);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [searchParams] = useSearchParams();
  const reason = searchParams.get("reason");
  const reasonMessage = reason ? REASON_MESSAGES[reason] : null;
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [refInput, setRefInput] = useState("");
  const refInputInvalid = refInput !== "" && !/^INR-[A-Z0-9]{4,12}$/.test(refInput);
  // Optional partner code: never blocks the trial or checkout.
  const onRefInput = (raw: string) => {
    const value = raw.trim().toUpperCase();
    setRefInput(value);
    if (!value) {
      try { localStorage.removeItem("inreco.ref"); } catch (_) {}
      setReferralCode(null);
    } else if (/^INR-[A-Z0-9]{4,12}$/.test(value)) {
      try { localStorage.setItem("inreco.ref", value); } catch (_) {}
      setReferralCode(value);
    } else {
      setReferralCode(null);
    }
  };
  const [interval, setBillingInterval] = useState<"monthly" | "yearly">("monthly");
  const offer = useTrialOffer();
  const offerActive = offer.eligible && interval === "monthly";

  // Funnel: which lock screen people hit, and how often.
  useEffect(() => {
    void trackStep("/pricing", reason ? `paywall_${reason}` : "viewed");
  }, [reason]);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => {
      setUserId(data.user?.id ?? null);
      setUserEmail(data.user?.email ?? "");
    });
    // Capture ?ref= or use previously stored code
    const urlRef = searchParams.get("ref");
    if (urlRef && /^INR-[A-Z0-9]{4,12}$/i.test(urlRef)) {
      const up = urlRef.toUpperCase();
      try { localStorage.setItem("inreco.ref", up); } catch (_) {}
      setReferralCode(up);
      setRefInput(up);
    } else {
      try {
        const stored = localStorage.getItem("inreco.ref");
        if (stored) { setReferralCode(stored); setRefInput(stored); }
      } catch (_) {}
    }
  }, [searchParams]);

  const checkoutEmail = userEmail || guestEmail.trim().toLowerCase();
  const canSubmit = Boolean(checkoutEmail);
  const billingDate = trialBillingDate();

  async function startCheckout(plan: Plan, mode: "trial" | "now" = "trial") {
    if (!checkoutEmail) {
      setCheckoutError("Please enter your email address before continuing.");
      return;
    }

    setBusyPlan(`${plan.name}:${mode}`);
    setCheckoutError(null);
    void trackStep("/pricing", `checkout_started_${plan.name.toLowerCase()}_${mode}`);
    try {
      const { data, error } = await supabase.functions.invoke<CheckoutResponse>("payfast-checkout", {
        body: {
          planName: plan.name,
          email: checkoutEmail,
          mode,
          referralCode: referralCode || undefined,
          interval,
          applyOffer: offerActive,
        },
      });
      if (error) throw new Error(await functionErrorMessage(error));
      if (!data?.actionUrl || !data.fields) {
        throw new Error("Checkout could not start. Please try again.");
      }


      try {
        localStorage.setItem("inreco.pendingInstallPrompt", "1");
        localStorage.setItem("inreco.pendingEmail", checkoutEmail);
        localStorage.setItem("inreco.pendingPlan", plan.name);
        if (data.mPaymentId) localStorage.setItem("inreco.pendingPayment", data.mPaymentId);
      } catch (_) {
        // Checkout still works if storage is blocked.
      }

      submitPreparedCheckout(data.actionUrl, data.fields);
    } catch (error) {
      setCheckoutError(await functionErrorMessage(error));
      setBusyPlan(null);
    }
  }

  /** Card-free 7-day trial. Signed-in people start instantly; visitors sign up first. */
  async function startFreeTrial(plan: Plan) {
    rememberTrialPlan(plan.name);
    if (!userId) {
      navigate(`/auth?mode=signup&plan=${encodeURIComponent(plan.name)}`);
      return;
    }
    setBusyPlan(`${plan.name}:free`);
    setCheckoutError(null);
    const result = await startTrial(plan.name);
    setBusyPlan(null);
    if (!result) {
      setCheckoutError("We could not start your free trial. Please try again in a moment.");
      return;
    }
    void trackStep("/pricing", "trial_started");
    navigate("/app");
  }



  return (
    <>
      <Seo title="Pricing — iNRECO Solo & Business plans" description="Simple monthly pricing for iNRECO: the Solo plan for one manager and the Business plan for teams, both with a 7-day free trial." path="/pricing" />
      <div className="min-h-screen bg-background">
  
        <div className="container mx-auto max-w-7xl px-4 py-12">
          <BackHomeBar homeTo="/" />
  
  
          {reasonMessage && (
            <div className="mx-auto mb-6 max-w-2xl rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {reasonMessage}
            </div>
          )}
          <header className="mx-auto mb-10 block w-full max-w-2xl text-center">
            <h1 className="text-3xl font-bold leading-tight tracking-tight">Start Free</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              Every paid plan starts with a <strong>7-day free trial — no card needed</strong>.
              Create your account, use everything for a week, and only add payment details
              when you decide to stay.
            </p>

            <p className="mt-1 text-xs text-muted-foreground">
              Secure recurring billing via PayFast.
              By subscribing you agree to our{" "}
              <Link to="/terms" className="underline">Terms of Use</Link>,{" "}
              <Link to="/privacy" className="underline">Privacy Policy</Link> and{" "}
              <Link to="/disclaimer" className="underline">Disclaimer</Link>.
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Already have an account?{" "}
              <Link to="/auth" className="underline">
                Sign in
              </Link>
              .
            </p>
            <div className="mt-5 flex justify-center"><InstallAppButton /></div>
            {referralCode && (
              <p className="mt-3 text-xs text-primary">
                Referred by partner code <span className="font-mono">{referralCode}</span>
              </p>
            )}
  
          </header>
  
          <section aria-label="What is free and what is paid" className="mx-auto mb-8 grid max-w-3xl gap-3 text-sm sm:grid-cols-3">
            <div className="rounded-lg border bg-card p-4">
              <p className="font-semibold">Free, no account</p>
              <p className="mt-1 text-muted-foreground">Ask one question at <Link to="/get" className="underline">/get</Link> and see CARA's built-in answer.</p>
            </div>
            <div className="rounded-lg border bg-card p-4">
              <p className="font-semibold">Free for 7 days</p>
              <p className="mt-1 text-muted-foreground">Everything in your plan: the AI adviser, all documents and topic guides. No card. Nothing is charged when it ends — your account just pauses.</p>
            </div>
            <div className="rounded-lg border bg-card p-4">
              <p className="font-semibold">Paid monthly</p>
              <p className="mt-1 text-muted-foreground">From R259/month via PayFast, or pay yearly and save 20%. Cancel any time from your account.</p>
            </div>
          </section>

          {!userId && (
            <div className="mx-auto mb-8 max-w-md rounded-lg border bg-card p-4">
              <Label htmlFor="guest-email" className="text-sm">
                Your email (only needed if you want to pay right away)
              </Label>
              <Input
                id="guest-email"
                type="email"
                placeholder="you@company.co.za"
                value={guestEmail}
                onChange={(e) => setGuestEmail(e.target.value)}
                className="mt-2"
              />
              <p className="mt-2 text-xs text-muted-foreground">
                Starting the free trial doesn't need this — you'll create your account on the
                next screen.
              </p>
            </div>
          )}

          <div className="mx-auto mb-8 max-w-md rounded-lg border bg-card p-4">
            <Label htmlFor="partner-ref-code" className="text-sm">
              Have a partner referral code? (optional)
            </Label>
            <Input
              id="partner-ref-code"
              placeholder="e.g. INR-XXXXXX"
              value={refInput}
              onChange={(e) => onRefInput(e.target.value)}
              autoCapitalize="characters"
              autoComplete="off"
              spellCheck={false}
              className="mt-2 font-mono"
              aria-describedby="partner-ref-hint"
            />
            <p id="partner-ref-hint" className="mt-2 text-xs text-muted-foreground" aria-live="polite">
              {refInputInvalid
                ? "Partner codes start with INR- — leave blank if you don't have one"
                : referralCode
                  ? "Code added — your partner will be credited."
                  : "Leave blank if you don't have one."}
            </p>
          </div>

          {offer.eligible && (
            <div className="mx-auto mb-6 max-w-2xl rounded-lg border border-primary/40 bg-primary/10 px-4 py-4 text-center">
              <p className="text-base font-semibold text-foreground">
                {offer.kind === "win_back" ? "Welcome back — 20% off your first month" : "Trial offer: 20% off your first month"}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                Pay monthly and your first month is 20% cheaper, then normal price after. Offer ends {formatOfferEnd(offer.endsAt)}.
              </p>
            </div>
          )}

          <div className="mx-auto mb-8 flex max-w-xs rounded-full border bg-card p-1" role="group" aria-label="Billing period">
            {(["monthly", "yearly"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-pressed={interval === v}
                onClick={() => setBillingInterval(v)}
                className={`min-h-11 flex-1 rounded-full px-4 text-sm font-semibold transition ${
                  interval === v ? "bg-primary text-primary-foreground" : "text-muted-foreground"
                }`}
              >
                {v === "monthly" ? "Monthly" : "Yearly · save 20%"}
              </button>
            ))}
          </div>

          {checkoutError && (
            <div className="mx-auto mb-6 max-w-2xl rounded-md border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
              {checkoutError}
            </div>
          )}
  
          <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-4">
            {PLANS.map((plan) => {
              const yearly = annualPrice(plan.name) ?? plan.amount * 12;
              const offerPrice = offerFirstMonthPrice(plan.name) ?? plan.amount;
              const payLabel = interval === "yearly" ? rand(yearly) : offerActive ? rand(offerPrice) : plan.priceLabel;
              return (
                <Card
                  key={plan.name}
                  className={`relative flex flex-col ${
                    plan.highlight ? "border-primary shadow-lg ring-2 ring-primary" : ""
                  }`}
                >
                  {plan.highlight && (
                    <div className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-primary px-3 py-1 text-xs font-medium text-primary-foreground shadow">
                      Most Popular
                    </div>
                  )}
                  <CardHeader>
                    <h2 className="text-2xl font-semibold leading-none tracking-tight">{plan.name}</h2>
                    <CardDescription>{plan.description}</CardDescription>
                  </CardHeader>
                  <CardContent className="flex flex-1 flex-col justify-between gap-6">
                    <div>
                      {interval === "yearly" ? (
                        <>
                          <p className="text-3xl font-bold">{rand(yearly)}</p>
                          <p className="mt-1 text-sm text-muted-foreground">
                            per year · works out to {rand(Math.round(yearly / 12))}/month
                          </p>
                          <p className="mt-1 text-xs text-muted-foreground line-through">{rand(plan.amount * 12)} if paid monthly</p>
                        </>
                      ) : offerActive ? (
                        <>
                          <p className="text-3xl font-bold">
                            {rand(offerPrice)} <span className="text-base font-medium text-muted-foreground line-through">{plan.priceLabel}</span>
                          </p>
                          <p className="mt-1 text-sm text-muted-foreground">first month, then {plan.priceLabel}/month</p>
                        </>
                      ) : (
                        <>
                          <p className="text-3xl font-bold">{plan.priceLabel}</p>
                          <p className="mt-1 text-sm text-muted-foreground">{plan.priceSuffix}</p>
                        </>
                      )}
                      {plan.trial && (
                        <p className="mt-2 inline-block rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                          7-day free trial · cancel anytime
                        </p>
                      )}
                      <ul className="mt-4 space-y-2">
                        {plan.features.map((f) => (
                          <li key={f} className="flex items-start gap-2 text-sm">
                            <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                            <span>{f}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
  
                    {plan.kind === "contact" && (
                      <Button asChild className="w-full" variant="outline">
                        <Link to={`/contact?plan=${encodeURIComponent(plan.name)}`}>
                          {plan.cta}
                        </Link>
                      </Button>
                    )}
  
                    {plan.kind === "paid" && (
                      <div className="space-y-2">
                        <Button
                          type="button"
                          className="w-full"
                          variant={plan.highlight ? "default" : "outline"}
                          disabled={busyPlan !== null}
                          onClick={() => startFreeTrial(plan)}
                        >
                          {busyPlan === `${plan.name}:free`
                            ? "Starting your trial…"
                            : "Start free — no card needed"}
                        </Button>
                        <Button
                          type="button"
                          className="w-full"
                          variant="secondary"
                          disabled={busyPlan !== null}
                          onClick={() => startCheckout(plan, "now")}
                        >
                          {busyPlan === `${plan.name}:now`
                            ? "Opening PayFast…"
                            : `Join now & pay ${payLabel}`}
                        </Button>
                        <p className="text-center text-[11px] text-muted-foreground">
                          Free trial: 7 days of the full plan, no card and no charge. Join now:
                          {interval === "yearly"
                            ? ` billed ${payLabel} today, then yearly.`
                            : offerActive
                              ? ` billed ${payLabel} today, then ${plan.priceLabel} monthly.`
                              : ` billed ${plan.priceLabel} today, then monthly.`}
                        </p>
                        <PayfastPayOptions
                          planName={plan.name}
                          priceLabel={payLabel}
                          interval={interval}
                          applyOffer={offerActive}
                          email={checkoutEmail}
                          referralCode={referralCode}
                          disabled={!canSubmit || busyPlan !== null}
                          onError={setCheckoutError}
                        />
                      </div>

                    )}

  
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </div>
      </div>
    </>
  );
};

export default Pricing;
