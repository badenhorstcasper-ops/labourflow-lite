// Unified Owner Analytics dashboard for CARA — iNRECO Pocket Consultant.
// Shows live MRR/ARR, subscriber breakdown, PayFast payments, partners & referrals,
// AI usage, page views, and service health. Mobile-first + desktop-ready.

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Loader2, TrendingUp, Users, CreditCard, Handshake, Activity, FileText } from "lucide-react";
import BackHomeBar from "@/components/BackHomeBar";
import { useLiveData } from "@/hooks/useLiveData";
import LiveStatus from "@/components/LiveStatus";
import LiveHealthBanner from "@/components/LiveHealthBanner";
import { signInPath } from "@/lib/authRedirect";

const PLAN_MONTHLY_ZAR: Record<string, number> = {
  Solo: 259,
  Business: 599,
  Professional: 1499,
  Enterprise: 3999,
};

const TIER_ORDER = ["Solo", "Business", "Professional", "Enterprise"] as const;

function rand(n: number) {
  return `R${Math.round(n || 0).toLocaleString("en-ZA")}`;
}

type OverviewData = {
  tierCounts: Record<string, number>;
  directSubs: number;
  partnerSubs: number;
  totalPaid: number;
  signups?: { day: number; week: number; month: number };
  newSubs?: { day: number; week: number; month: number };
  attribution24h?: { direct: number; partner: number };
  attribution7d?: { direct: number; partner: number };
  attribution30d?: { direct: number; partner: number };
  recentSignups?: { email: string; created_at: string }[];
  recentSubs?: { email: string; plan_name: string; created_at: string }[];
};

type AdminStatsData = {
  totals: {
    signups: number;
    signupsDemo: number;
    signupsReal: number;
    documents: number;
    payments: number;
    paymentsRejected: number;
    bookings: number;
    contacts: number;
    activeSubscriptions: number;
  };
  pageViews: { day: number; week: number; month: number };
  topPaths: { path: string; count: number }[];
  funnel?: { key: string; label: string; count: number }[];
  recentErrors: { id: string; message: string | null; route: string | null; severity: string | null; created_at: string }[];
};

type HealthRow = {
  service_name: string;
  label: string;
  status: string;
  response_ms: number | null;
  checked_at: string;
};

type AnalyticsBundle = {
  overview: OverviewData | null;
  stats: AdminStatsData | null;
  partners: {
    total: number;
    active: number;
    pending: number;
    referralsCount: number;
    referralSignups: number;
    referralConverted: number;
    referralCreditsZar: number;
    commissionsPendingZar: number;
    commissionsPaidZar: number;
  };
  aiUsage: {
    total: number;
    last30d: number;
  };
  health: HealthRow[];
};

export default function AdminAnalytics() {
  const nav = useNavigate();
  const [checking, setChecking] = useState(true);
  const [authorized, setAuthorized] = useState(false);

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) {
        nav(signInPath("/admin/analytics"));
        return;
      }
      const { data: isAdmin } = await supabase.rpc("has_role", {
        _user_id: session.user.id,
        _role: "admin",
      });
      if (!isAdmin) {
        nav("/");
        return;
      }
      setAuthorized(true);
      setChecking(false);
    })();
  }, [nav]);

  const { data, error, refreshing, updatedAt, refresh } = useLiveData<AnalyticsBundle>(
    async () => {
      const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

      const [
        ovRes,
        stRes,
        spRes,
        refCountRes,
        refSignupsRes,
        refCreditsRes,
        commRes,
        aiTotalRes,
        ai30dRes,
        healthRes,
      ] = await Promise.all([
        supabase.functions.invoke("owner-overview"),
        supabase.functions.invoke("admin-stats"),
        supabase.from("salespersons").select("id, status"),
        supabase.from("referrals").select("id", { count: "exact", head: true }),
        supabase.from("referral_signups").select("id, status"),
        supabase.from("referral_credits").select("amount_zar, status"),
        supabase.from("commission_calculations").select("gross_commission_zar, status"),
        supabase.from("ai_usage").select("id", { count: "exact", head: true }),
        supabase.from("ai_usage").select("id", { count: "exact", head: true }).gte("created_at", thirtyDaysAgo),
        supabase
          .from("service_health_checks")
          .select("service_name, label, status, response_ms, checked_at")
          .order("checked_at", { ascending: false })
          .limit(20),
      ]);

      const overview = (!ovRes.error && !(ovRes.data as { error?: string })?.error)
        ? (ovRes.data as OverviewData)
        : null;
      const stats = (!stRes.error && !(stRes.data as { error?: string })?.error)
        ? (stRes.data as AdminStatsData)
        : null;

      if (!overview && !stats) {
        throw new Error(ovRes.error?.message || stRes.error?.message || "Could not load analytics");
      }

      const spRows = (spRes.data ?? []) as { id: string; status: string }[];
      const refSignupRows = (refSignupsRes.data ?? []) as { id: string; status: string }[];
      const refCreditRows = (refCreditsRes.data ?? []) as { amount_zar: number; status: string }[];
      const commRows = (commRes.data ?? []) as { gross_commission_zar: number; status: string }[];

      // Keep the most recent health check per service
      const seenServices = new Set<string>();
      const latestHealth: HealthRow[] = [];
      for (const row of ((healthRes.data ?? []) as HealthRow[])) {
        if (!seenServices.has(row.service_name)) {
          seenServices.add(row.service_name);
          latestHealth.push(row);
        }
      }

      return {
        overview,
        stats,
        partners: {
          total: spRows.length,
          active: spRows.filter((s) => s.status === "active").length,
          pending: spRows.filter((s) => s.status === "pending_approval").length,
          referralsCount: refCountRes.count ?? 0,
          referralSignups: refSignupRows.length,
          referralConverted: refSignupRows.filter((r) => r.status === "converted").length,
          referralCreditsZar: refCreditRows
            .filter((c) => c.status !== "reversed")
            .reduce((sum, c) => sum + Number(c.amount_zar || 0), 0),
          commissionsPendingZar: commRows
            .filter((c) => c.status === "pending")
            .reduce((sum, c) => sum + Number(c.gross_commission_zar || 0), 0),
          commissionsPaidZar: commRows
            .filter((c) => c.status === "paid")
            .reduce((sum, c) => sum + Number(c.gross_commission_zar || 0), 0),
        },
        aiUsage: {
          total: aiTotalRes.count ?? 0,
          last30d: ai30dRes.count ?? 0,
        },
        health: latestHealth,
      };
    },
    30_000,
    authorized
  );

  if (checking || !authorized) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin" />
      </div>
    );
  }

  const tierCounts = data?.overview?.tierCounts ?? {};
  const mrr = TIER_ORDER.reduce(
    (sum, tier) => sum + (tierCounts[tier] ?? 0) * (PLAN_MONTHLY_ZAR[tier] ?? 0),
    0
  );
  const arr = mrr * 12;

  return (
    <div className="container mx-auto px-4 py-8 max-w-6xl space-y-6">
      <BackHomeBar homeTo="/app" />

      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0">
          <h1 className="text-3xl font-bold tracking-tight">Owner analytics</h1>
          <p className="text-sm text-muted-foreground">
            Live revenue, subscribers, PayFast payments, partners, referrals, and platform health.
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Link to="/admin"><Button variant="outline" size="sm">Full admin</Button></Link>
          <Link to="/admin/overview"><Button variant="outline" size="sm">Owner overview</Button></Link>
          <Link to="/admin/commissions"><Button variant="outline" size="sm">Commissions</Button></Link>
          <Link to="/admin/health"><Button variant="outline" size="sm">App health</Button></Link>
        </div>
      </div>

      <LiveHealthBanner />
      <LiveStatus updatedAt={updatedAt} refreshing={refreshing} onRefresh={refresh} />

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </div>
      )}

      {data && (
        <>
          {/* Headline Revenue & Subscriber KPIs */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Card>
              <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
                <CardDescription>Live MRR</CardDescription>
                <TrendingUp className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl sm:text-3xl font-bold">{rand(mrr)}</div>
                <p className="text-xs text-muted-foreground mt-1">
                  Active plans × monthly rate
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
                <CardDescription>Projected ARR</CardDescription>
                <TrendingUp className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl sm:text-3xl font-bold">{rand(arr)}</div>
                <p className="text-xs text-muted-foreground mt-1">
                  MRR × 12 months
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
                <CardDescription>Active subscribers</CardDescription>
                <Users className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl sm:text-3xl font-bold">
                  {data.overview?.totalPaid ?? data.stats?.totals.activeSubscriptions ?? 0}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {data.overview?.directSubs ?? 0} direct · {data.overview?.partnerSubs ?? 0} partner
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2 flex-row items-center justify-between space-y-0">
                <CardDescription>PayFast payments</CardDescription>
                <CreditCard className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent>
                <div className="text-2xl sm:text-3xl font-bold">
                  {data.stats?.totals.payments ?? 0}
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  {data.stats?.totals.paymentsRejected ?? 0} rejected webhooks
                </p>
              </CardContent>
            </Card>
          </div>

          {/* Plan Tier Breakdown */}
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Active plans &amp; revenue by tier</CardTitle>
              <CardDescription>
                Counts reflect active non-demo subscriptions currently live in CARA.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {TIER_ORDER.map((tier) => {
                  const count = tierCounts[tier] ?? 0;
                  const price = PLAN_MONTHLY_ZAR[tier] ?? 0;
                  return (
                    <div key={tier} className="rounded-lg border p-3">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                          {tier}
                        </span>
                        <span className="text-xs text-muted-foreground">{rand(price)}/mo</span>
                      </div>
                      <div className="text-2xl font-bold mt-1">{count}</div>
                      <div className="text-xs text-muted-foreground mt-0.5">
                        {rand(count * price)}/mo
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>

          {/* Partners, Referrals & Usage */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle className="text-base">Sales partners &amp; referrals</CardTitle>
                  <CardDescription>Partner programme &amp; Refer-and-Earn</CardDescription>
                </div>
                <Handshake className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-md bg-muted/50 p-2.5">
                    <div className="text-xl font-bold">{data.partners.active}</div>
                    <div className="text-xs text-muted-foreground">Active partners</div>
                  </div>
                  <div className="rounded-md bg-muted/50 p-2.5">
                    <div className="text-xl font-bold">{data.partners.pending}</div>
                    <div className="text-xs text-muted-foreground">Pending review</div>
                  </div>
                  <div className="rounded-md bg-muted/50 p-2.5">
                    <div className="text-xl font-bold">{data.partners.referralsCount}</div>
                    <div className="text-xs text-muted-foreground">Partner referrals</div>
                  </div>
                </div>
                <div className="divide-y">
                  <div className="flex justify-between py-1.5">
                    <span className="text-muted-foreground">Subscriber referral signups</span>
                    <span className="font-medium">
                      {data.partners.referralSignups} ({data.partners.referralConverted} converted)
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-muted-foreground">Referral credits issued</span>
                    <span className="font-mono">{rand(data.partners.referralCreditsZar)}</span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-muted-foreground">Partner commissions pending</span>
                    <span className="font-mono">{rand(data.partners.commissionsPendingZar)}</span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-muted-foreground">Partner commissions paid</span>
                    <span className="font-mono">{rand(data.partners.commissionsPaidZar)}</span>
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="flex-row items-center justify-between space-y-0">
                <div>
                  <CardTitle className="text-base">Platform usage &amp; engagement</CardTitle>
                  <CardDescription>Real signups, CARA AI, documents &amp; traffic</CardDescription>
                </div>
                <FileText className="h-4 w-4 text-muted-foreground" />
              </CardHeader>
              <CardContent className="space-y-3 text-sm">
                <div className="grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-md bg-muted/50 p-2.5">
                    <div className="text-xl font-bold">{data.stats?.totals.signupsReal ?? 0}</div>
                    <div className="text-xs text-muted-foreground">Real signups</div>
                  </div>
                  <div className="rounded-md bg-muted/50 p-2.5">
                    <div className="text-xl font-bold">{data.aiUsage.total}</div>
                    <div className="text-xs text-muted-foreground">CARA AI calls</div>
                  </div>
                  <div className="rounded-md bg-muted/50 p-2.5">
                    <div className="text-xl font-bold">{data.stats?.totals.documents ?? 0}</div>
                    <div className="text-xs text-muted-foreground">Docs generated</div>
                  </div>
                </div>
                <div className="divide-y">
                  <div className="flex justify-between py-1.5">
                    <span className="text-muted-foreground">Page views (24h / 7d / 30d)</span>
                    <span className="font-mono">
                      {data.stats?.pageViews.day ?? 0} / {data.stats?.pageViews.week ?? 0} / {data.stats?.pageViews.month ?? 0}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-muted-foreground">CARA AI calls (last 30 days)</span>
                    <span className="font-mono">{data.aiUsage.last30d}</span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-muted-foreground">Signups (24h / 7d / 30d)</span>
                    <span className="font-mono">
                      {data.overview?.signups?.day ?? 0} / {data.overview?.signups?.week ?? 0} / {data.overview?.signups?.month ?? 0}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5">
                    <span className="text-muted-foreground">Recent unresolved errors</span>
                    <span className="font-mono">{data.stats?.recentErrors.length ?? 0}</span>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Live Service Health */}
          <Card>
            <CardHeader className="flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle className="text-base">Live service health</CardTitle>
                <CardDescription>Most recent automated checks across CARA services</CardDescription>
              </div>
              <Activity className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              {data.health.length === 0 ? (
                <p className="text-sm text-muted-foreground">No health checks recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="text-left text-muted-foreground border-b">
                      <tr>
                        <th className="py-2 pr-3">Service</th>
                        <th className="py-2 pr-3">Status</th>
                        <th className="py-2 pr-3 text-right">Response</th>
                        <th className="py-2 text-right">Checked</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.health.map((h) => (
                        <tr key={h.service_name} className="border-b last:border-0">
                          <td className="py-2 pr-3 font-medium">{h.label || h.service_name}</td>
                          <td className="py-2 pr-3">
                            <Badge variant={h.status === "ok" || h.status === "healthy" ? "default" : "destructive"}>
                              {h.status}
                            </Badge>
                          </td>
                          <td className="py-2 pr-3 text-right font-mono text-xs">
                            {h.response_ms != null ? `${h.response_ms}ms` : "—"}
                          </td>
                          <td className="py-2 text-right text-xs text-muted-foreground whitespace-nowrap">
                            {new Date(h.checked_at).toLocaleString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
