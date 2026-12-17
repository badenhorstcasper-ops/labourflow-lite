import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { Loader2, Upload, Trash2, Copy, Check, Download, ExternalLink } from "lucide-react";
import BackHomeBar from "@/components/BackHomeBar";

type Asset = { name: string; size: number };

type Submission = {
  id: string;
  salesperson_id: string;
  title: string;
  description: string | null;
  proposed_copy: string | null;
  external_url: string | null;
  storage_path: string | null;
  mime_type: string | null;
  share_with_partners: boolean;
  status: "pending" | "approved" | "changes_requested" | "rejected";
  reject_reason: string | null;
  created_at: string;
};

export default function PartnerMarketing() {
  const nav = useNavigate();
  const [loading, setLoading] = useState(true);
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [salespersonId, setSalespersonId] = useState<string | null>(null);
  const [official, setOfficial] = useState<Asset[]>([]);
  const [mine, setMine] = useState<Submission[]>([]);
  const [community, setCommunity] = useState<Submission[]>([]);

  // upload dialog state
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [proposedCopy, setProposedCopy] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [externalUrl, setExternalUrl] = useState("");
  const [share, setShare] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [downloadingVideo, setDownloadingVideo] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) { nav("/auth?redirect=/partner/marketing"); return; }

      const uid = session.user.id;
      const { data: sp } = await supabase
        .from("salespersons")
        .select("id, referral_code, status")
        .or(`user_id.eq.${uid},email.eq.${session.user.email?.toLowerCase() ?? ""}`)
        .maybeSingle();

      if (!sp || (sp.status !== "active" && sp.status !== "notice")) {
        toast.error("Marketing kit is only available to approved partners.");
        nav("/partner");
        return;
      }
      setReferralCode(sp.referral_code);
      setSalespersonId(sp.id);

      await Promise.all([loadOfficial(), loadSubmissions(sp.id)]);
      setLoading(false);
    })();
  }, [nav]);

  async function loadOfficial() {
    const { data } = await supabase.storage.from("partner-marketing").list("official", {
      limit: 200, sortBy: { column: "name", order: "asc" },
    });
    setOfficial((data ?? [])
      .filter((f) => f.name && !f.name.startsWith(".") && !OFFICIAL_VIDEO_FILES.has(f.name))
      .map((f) => ({ name: f.name, size: f.metadata?.size ?? 0 })));
  }

  async function loadSubmissions(spId: string) {
    const { data: mineData } = await supabase
      .from("partner_marketing_submissions").select("*")
      .eq("salesperson_id", spId).order("created_at", { ascending: false });
    setMine((mineData ?? []) as Submission[]);

    const { data: commData } = await supabase
      .from("partner_marketing_submissions").select("*")
      .eq("status", "approved").eq("share_with_partners", true)
      .neq("salesperson_id", spId).order("created_at", { ascending: false });
    setCommunity((commData ?? []) as Submission[]);
  }

  async function download(path: string) {
    const { data, error } = await supabase.storage.from("partner-marketing").createSignedUrl(path, 60);
    if (error || !data?.signedUrl) { toast.error("Could not prepare download."); return; }
    window.open(data.signedUrl, "_blank");
  }

  async function downloadClientAd(file: string) {
    setDownloadingVideo(file);
    try {
      const { data, error } = await supabase.storage
        .from("partner-marketing")
        .createSignedUrl(`official/${file}`, 300, { download: file });
      if (error || !data?.signedUrl) throw error ?? new Error("No signed URL returned");

      const link = document.createElement("a");
      link.href = data.signedUrl;
      link.download = file;
      document.body.appendChild(link);
      link.click();
      link.remove();
      toast.success("Your download should start now.");
    } catch {
      toast.error("Could not prepare download.");
    } finally {
      setDownloadingVideo(null);
    }
  }

  async function submitUpload() {
    if (!salespersonId) return;
    if (!title.trim()) { toast.error("Please add a title"); return; }
    const copy = proposedCopy.trim();
    let url = externalUrl.trim();
    if (!copy && !file && !url) {
      toast.error("Add your ad copy, attach a file, or paste a link");
      return;
    }
    if (file && file.size > 25 * 1024 * 1024) { toast.error("File must be under 25 MB"); return; }
    if (url && !/^https?:\/\//i.test(url)) url = `https://${url}`;

    setUploading(true);
    try {
      let path: string | null = null;
      if (file) {
        path = `submissions/${salespersonId}/${Date.now()}-${file.name.replace(/[^a-zA-Z0-9._-]/g, "_")}`;
        const { error: upErr } = await supabase.storage.from("partner-marketing").upload(path, file, {
          contentType: file.type || "application/octet-stream", upsert: false,
        });
        if (upErr) throw upErr;
      }

      const { error: insErr } = await supabase.from("partner_marketing_submissions").insert({
        salesperson_id: salespersonId,
        title: title.trim(),
        proposed_copy: copy || null,
        external_url: url || null,
        storage_path: path,
        mime_type: file ? (file.type || "application/octet-stream") : null,
        size: file ? file.size : null,
        share_with_partners: share,
        status: "pending",
      });
      if (insErr) {
        if (path) await supabase.storage.from("partner-marketing").remove([path]);
        throw insErr;
      }

      toast.success("Submitted for approval");
      setOpen(false); setTitle(""); setProposedCopy(""); setFile(null); setExternalUrl(""); setShare(false);
      await loadSubmissions(salespersonId);
    } catch (e: any) {
      toast.error(e.message || "Could not submit");
    } finally {
      setUploading(false);
    }
  }

  async function deleteMine(sub: Submission) {
    if (sub.status !== "pending") return;
    if (!confirm("Delete this pending submission?")) return;
    if (sub.storage_path) await supabase.storage.from("partner-marketing").remove([sub.storage_path]);
    const { error } = await supabase.from("partner_marketing_submissions").delete().eq("id", sub.id);
    if (error) { toast.error(error.message); return; }
    if (salespersonId) await loadSubmissions(salespersonId);
  }

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center"><Loader2 className="animate-spin" /></div>;
  }

  const shareLink = referralCode ? `https://app.inreco.co.za/?ref=${referralCode}` : "https://app.inreco.co.za";

  const pitches = [
    {
      key: "existing",
      label: "For existing business clients",
      text: `Hi! Hope business is going well. Quick one, and it doesn't compete with anything I already do for you: I've started recommending iNRECO, a Pocket Labour Consultant app for SA employers. You get 24/7 South African labour-law guidance, plus disciplinary and HR documents (warnings, hearing notices, contracts) ready in minutes. There's a 7-day free trial with no card needed, and after that it's from R259/month. Have a look here: ${shareLink}`,
    },
    {
      key: "new",
      label: "For a new business owner",
      text: `Hi, if you employ staff in SA, this could save you a lot of stress. iNRECO gives you quick, compliant labour-law answers and ready-to-use HR templates, without paying high retainer fees. Try it free for 7 days (no card needed): ${shareLink}`,
    },
  ];

  const codeSuffix = referralCode ? ` Partner code: ${referralCode}.` : "";
  const ctas = [
    {
      key: "cta-video",
      label: "Video Caption CTA (WhatsApp / Facebook / TikTok)",
      text: `Need 24/7 South African labour-law answers and ready HR templates? Start your 7-day free trial — no card needed. Plans from R259/mo: ${shareLink}${codeSuffix}`,
    },
    {
      key: "cta-social",
      label: "Facebook / Social Post CTA (SME Owners)",
      text: `Tired of CCMA stress and high retainer fees? iNRECO helps SA business owners handle staff issues with practical labour-law guidance and ready HR documents. Start your 7-day free trial — no card needed: ${shareLink}${codeSuffix}`,
    },
    {
      key: "cta-sectors",
      label: "Retail, Hospitality & Trades CTA",
      text: `Running a shop, restaurant, pub or trade team? Get help with warnings, hearings and leave without the usual admin stress. Start your 7-day free trial — no card needed: ${shareLink}${codeSuffix}`,
    },
  ];

  async function copyPitch(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      toast.success("Copied — ready to paste");
      setTimeout(() => setCopiedKey((k) => (k === key ? null : k)), 2000);
    } catch {
      toast.error("Could not copy — press and hold the message to copy it.");
    }
  }

  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="border-b">
        <div className="container mx-auto max-w-4xl px-4 py-3 flex items-center justify-between">
          <Link to="/partner" className="font-bold">← Partner Portal</Link>
          <span className="text-xs text-muted-foreground font-mono">{referralCode}</span>
        </div>
      </header>

      <main className="container mx-auto max-w-4xl px-4 py-8 space-y-6">
        <BackHomeBar homeTo="/partner" />
        <div>
          <h1 className="text-3xl font-bold">Marketing kit</h1>
          <p className="text-muted-foreground mt-1">
            Every asset works with your unique referral link:
            <span className="font-mono block mt-1 text-sm">{shareLink}</span>
          </p>
        </div>

        <div className="rounded-md border-l-4 border-amber-500 bg-amber-500/10 p-4 text-sm">
          <p className="font-semibold text-amber-700 dark:text-amber-400">Rules for your own adverts</p>
          <p className="mt-1 text-foreground/90">
            You’re welcome to download the official CARA logo and create your own ads or CTAs using any AI or design tool.
            Every custom ad must be emailed to{" "}
            <a className="font-semibold underline" href="mailto:info@inreco.co.za?subject=CARA%20Partner%20Ad%20Approval">
              info@inreco.co.za
            </a>{" "}
            for approval before posting. Upload it below too — you’ll see it appear here as "Approved" once we’ve checked it.
            Running unapproved ads breaches the Partner Agreement.
          </p>
        </div>

        <Tabs defaultValue="official">
          <TabsList>
            <TabsTrigger value="official">Official kit</TabsTrigger>
            <TabsTrigger value="community">
              Community kit {community.length > 0 && <Badge variant="secondary" className="ml-2">{community.length}</Badge>}
            </TabsTrigger>
            <TabsTrigger value="mine">
              My submissions {mine.length > 0 && <Badge variant="secondary" className="ml-2">{mine.length}</Badge>}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="official" className="mt-4 space-y-4">
            <Card>
              <CardHeader><CardTitle>Ready-to-send WhatsApp messages & CTAs</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  Tap Copy, then paste into WhatsApp. Your referral link is already included.
                </p>
                {pitches.map((m) => (
                  <div key={m.key} className="rounded-lg border bg-muted/30 p-4">
                    <p className="text-sm font-semibold">{m.label}</p>
                    <p className="mt-2 whitespace-pre-wrap break-words text-sm text-foreground/90">{m.text}</p>
                    <Button
                      className="mt-3 w-full sm:w-auto"
                      variant={copiedKey === m.key ? "secondary" : "default"}
                      onClick={() => copyPitch(m.key, m.text)}
                    >
                      {copiedKey === m.key
                        ? <><Check className="h-4 w-4 mr-2" />Copied!</>
                        : <><Copy className="h-4 w-4 mr-2" />Copy</>}
                    </Button>
                  </div>
                ))}
                <div className="border-t pt-4">
                  <p className="mb-3 text-sm font-semibold">Calls to Action (CTAs)</p>
                  <div className="space-y-3">
                    {ctas.map((cta) => (
                      <div key={cta.key} className="rounded-lg border bg-muted/30 p-4">
                        <p className="text-sm font-semibold">{cta.label}</p>
                        <p className="mt-2 whitespace-pre-wrap break-words text-sm text-foreground/90">{cta.text}</p>
                        <Button
                          className="mt-3 w-full sm:w-auto"
                          variant={copiedKey === cta.key ? "secondary" : "default"}
                          onClick={() => copyPitch(cta.key, cta.text)}
                        >
                          {copiedKey === cta.key
                            ? <><Check className="h-4 w-4 mr-2" />Copied!</>
                            : <><Copy className="h-4 w-4 mr-2" />Copy</>}
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Client-Pitch Video</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <video
                  controls
                  playsInline
                  preload="metadata"
                  poster="/partner-assets/cara_partner_client_pitch_4x5_cover.jpg"
                  src="/partner-assets/cara_partner_client_pitch_4x5.mp4"
                  className="w-full max-w-sm mx-auto rounded-lg border bg-black aspect-[4/5] object-contain"
                />
                <p className="text-sm text-muted-foreground">
                  WhatsApp-ready 4:5 video (3.3 MB) — download and share directly with prospective
                  clients alongside your referral link.
                </p>
                <Button asChild className="w-full sm:w-auto">
                  <a href="/partner-assets/cara_partner_client_pitch_4x5.mp4" download="cara_partner_client_pitch_4x5.mp4">
                    <Download className="h-4 w-4 mr-2" />Download Video
                  </a>
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Approved CARA Client Ad Videos</CardTitle></CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm text-muted-foreground">
                  Choose a ready-made ad for your audience and share it with your referral link.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {CLIENT_AD_VIDEOS.map((video) => (
                    <div key={video.file} className="rounded-lg border bg-muted/30 p-4">
                      <p className="font-semibold">{video.title}</p>
                      <p className="mt-1 text-sm text-muted-foreground">{video.description}</p>
                      <Button
                        variant="outline"
                        className="mt-3 w-full"
                        disabled={downloadingVideo === video.file}
                        onClick={() => downloadClientAd(video.file)}
                        aria-label={`Download ${video.title}`}
                      >
                        {downloadingVideo === video.file
                          ? <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                          : <Download className="h-4 w-4 mr-2" />}
                        {downloadingVideo === video.file ? "Preparing…" : "Download"}
                      </Button>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Official Brand Assets</CardTitle></CardHeader>
              <CardContent>
                <p className="mb-4 rounded-md border bg-muted/30 p-3 text-sm text-muted-foreground">
                  Designing your own ad with the logo? Email every custom ad to{" "}
                  <a className="font-semibold text-primary underline" href="mailto:info@inreco.co.za?subject=CARA%20Partner%20Ad%20Approval">
                    info@inreco.co.za
                  </a>{" "}
                  for approval before posting.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  {BRAND_ASSETS.map((a) => (
                    <div key={a.file} className="flex flex-col rounded-lg border bg-muted/30 p-3">
                      <img
                        src={`/partner-assets/${a.file}`}
                        alt={a.title}
                        loading="lazy"
                        className="h-40 w-full rounded-md border bg-background object-contain"
                      />
                      <p className="mt-3 text-sm font-semibold">{a.title}</p>
                      <p className="text-xs text-muted-foreground">{a.subtitle}</p>
                      <Button asChild variant="outline" className="mt-3 w-full">
                        <a href={`/partner-assets/${a.file}`} download={a.file}>
                          <Download className="h-4 w-4 mr-2" />Download
                        </a>
                      </Button>
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle>Approved iNRECO assets</CardTitle></CardHeader>
              <CardContent>
                {official.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Additional flyers and social artwork will appear here once uploaded.
                  </p>
                ) : (
                  <ul className="divide-y">
                    {official.map((a) => (
                      <li key={a.name} className="py-3 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="font-medium truncate">{a.name}</div>
                          <div className="text-xs text-muted-foreground">{Math.max(1, Math.round(a.size / 1024))} KB</div>
                        </div>
                        <Button size="sm" variant="outline" onClick={() => download(`official/${a.name}`)}>Download</Button>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="community" className="mt-4">
            <Card>
              <CardHeader><CardTitle>Shared by other partners</CardTitle></CardHeader>
              <CardContent>
                {community.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No shared community assets yet.</p>
                ) : (
                  <ul className="divide-y">
                    {community.map((s) => (
                      <li key={s.id} className="py-3 space-y-2">
                        <div className="font-medium break-words">{s.title}</div>
                        <CopyBlock text={[s.proposed_copy, s.description].filter(Boolean).join("\n\n")} />
                        <SubmissionLinks sub={s} onDownload={download} />
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="mine" className="mt-4 space-y-3">
            <div className="flex justify-end">
              <Dialog open={open} onOpenChange={setOpen}>
                <DialogTrigger asChild>
                  <Button className="w-full sm:w-auto"><Upload className="h-4 w-4 mr-2" />Submit custom ad / creative</Button>
                </DialogTrigger>
                <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
                  <DialogHeader>
                    <DialogTitle>Submit custom ad / creative for approval</DialogTitle>
                  </DialogHeader>
                  <div className="space-y-3">
                    <div>
                      <Label htmlFor="sub-title">Title / Ad idea</Label>
                      <Input id="sub-title" value={title} onChange={(e) => setTitle(e.target.value)}
                        placeholder="e.g. Facebook post for SME owners" />
                    </div>
                    <div>
                      <Label htmlFor="sub-copy">Proposed CTA / ad copy</Label>
                      <Textarea id="sub-copy" rows={4} value={proposedCopy} onChange={(e) => setProposedCopy(e.target.value)}
                        placeholder="Write your proposed headline, post copy, WhatsApp message, or CTA..." />
                      <p className="mt-1 text-xs text-muted-foreground">Optional if you attach a file or add a link.</p>
                    </div>
                    <div>
                      <Label htmlFor="sub-file">Attach creative file (optional)</Label>
                      <Input id="sub-file" type="file" accept="image/*,video/*,application/pdf"
                        onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                      <p className="mt-1 text-xs text-muted-foreground">Image / video / PDF, up to 25 MB.</p>
                    </div>
                    <div>
                      <Label htmlFor="sub-url">External creative link (optional)</Label>
                      <Input id="sub-url" type="url" inputMode="url" value={externalUrl} onChange={(e) => setExternalUrl(e.target.value)}
                        placeholder="https://canva.com/... or Google Drive / Facebook draft link" />
                    </div>
                    <div className="flex items-start gap-2 pt-2">
                      <Checkbox id="share" checked={share} onCheckedChange={(v) => setShare(!!v)} />
                      <Label htmlFor="share" className="text-sm font-normal leading-snug">
                        Allow other approved partners to use this material once approved by iNRECO admin
                      </Label>
                    </div>
                  </div>
                  <DialogFooter>
                    <Button variant="outline" onClick={() => setOpen(false)} disabled={uploading}>Cancel</Button>
                    <Button onClick={submitUpload} disabled={uploading}>
                      {uploading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}Submit
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
            </div>

            {mine.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">
                You haven't submitted any material yet.
              </p>
            ) : mine.map((s) => (
              <Card key={s.id}>
                <CardContent className="pt-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold break-words">{s.title}</span>
                        <StatusBadge status={s.status} />
                        {s.share_with_partners && <Badge variant="outline">Shared</Badge>}
                      </div>
                      <div className="text-xs text-muted-foreground mt-1">
                        {new Date(s.created_at).toLocaleString()}
                      </div>
                    </div>
                    {s.status === "pending" && (
                      <Button size="sm" variant="ghost" aria-label="Delete submission" onClick={() => deleteMine(s)}>
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )}
                  </div>
                  <CopyBlock text={[s.proposed_copy, s.description].filter(Boolean).join("\n\n")} />
                  {s.reject_reason && (
                    <div className={`rounded-md border-l-4 p-3 text-sm ${
                      s.status === "rejected"
                        ? "border-destructive bg-destructive/10"
                        : "border-orange-500 bg-orange-500/10"
                    }`}>
                      <p className="font-semibold">Reviewer feedback:</p>
                      <p className="mt-1 whitespace-pre-wrap break-words">{s.reject_reason}</p>
                    </div>
                  )}
                  <SubmissionLinks sub={s} onDownload={download} />
                </CardContent>
              </Card>
            ))}
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}

const CLIENT_AD_VIDEOS = [
  { file: "cara_retail_en_4x5.mp4", title: "Retail Ad (4:5)", description: "For shops, supermarkets & retail employers" },
  { file: "cara_resto_en_4x5.mp4", title: "Hospitality / Restaurants & Pubs Ad (4:5)", description: "For restaurants, pubs, cafés & hospitality" },
  { file: "cara_trades_en_4x5.mp4", title: "Trades Ad (4:5)", description: "For plumbing, electrical, construction & trade teams" },
  { file: "cara_jingle_combined_4x5.mp4", title: "Jingle Ad (4:5)", description: "Catchy brand jingle video for social feeds" },
  { file: "v1_newlogo.mp4", title: "Phone-Screen Demo Ad v1", description: "Quick in-hand CARA app walkthrough" },
  { file: "v2_newlogo.mp4", title: "Phone-Screen Demo Ad v2", description: "Alternate CARA phone-screen ad" },
];

const OFFICIAL_VIDEO_FILES = new Set(CLIENT_AD_VIDEOS.map((video) => video.file));

const BRAND_ASSETS = [
  { file: "new_logo_inreco_cara.jpg", title: "Official CARA Logo", subtitle: "Official iNRECO CARA logo (JPG)" },
  { file: "cara_phone_inreco_fb_link_1200x628.png", title: "Facebook Link Image (1200×628)", subtitle: "1.91:1 Facebook link preview (PNG)" },
  { file: "cara_partner_client_pitch_4x5_cover.jpg", title: "Video Cover Image", subtitle: "4:5 video cover / social post (JPG)" },
  { file: "cara_phone_inreco_white.png", title: "CARA White-Background Image", subtitle: "Clean product graphic for custom ads (PNG)" },
];

function CopyBlock({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="rounded-md border bg-muted/30 p-3 text-sm whitespace-pre-wrap break-words">{text}</p>
  );
}

function SubmissionLinks({ sub, onDownload }: { sub: Submission; onDownload: (path: string) => void }) {
  if (!sub.external_url && !sub.storage_path) return null;
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      {sub.external_url && (
        <Button asChild variant="outline" className="w-full sm:w-auto">
          <a href={sub.external_url} target="_blank" rel="noopener noreferrer">
            <ExternalLink className="h-4 w-4 mr-2" />Open link
          </a>
        </Button>
      )}
      {sub.storage_path && (
        <Button variant="outline" className="w-full sm:w-auto" onClick={() => onDownload(sub.storage_path!)}>
          <Download className="h-4 w-4 mr-2" />Download file
        </Button>
      )}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const map: Record<string, { label: string; cls: string }> = {
    pending: { label: "Pending", cls: "bg-amber-500/15 text-amber-700 dark:text-amber-400" },
    approved: { label: "Approved", cls: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400" },
    changes_requested: { label: "Changes requested", cls: "bg-orange-500/15 text-orange-700 dark:text-orange-400" },
    rejected: { label: "Rejected", cls: "bg-destructive/15 text-destructive" },
  };
  const m = map[status] ?? { label: status, cls: "" };
  return <span className={`text-xs px-2 py-0.5 rounded-full whitespace-nowrap ${m.cls}`}>{m.label}</span>;
}
