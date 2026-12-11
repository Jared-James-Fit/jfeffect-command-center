/**
 * The coach's Gameplan: the plan as the athlete will read it, what it is right
 * now (Cleo's draft, the coach's draft, approved and whether the athlete
 * confirmed), the athlete's suggested change waiting to be accepted, the
 * editor, the PDF, and every version a tap away (compare, restore as a draft).
 * Approving makes a new version; nothing here overwrites an approved one.
 */
import { Suspense, useEffect, useRef, useState } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { ChevronDown, FileDown, FileSpreadsheet, History, Pencil, RefreshCw, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { sendMeetReviewFn } from "@/lib/competition/workspace-forms.functions";
import type { ReviewSelection } from "@/lib/competition/workspace-forms.server";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { gameplanActionFn, saveGameplanPdfFn, shareWithCoachFn, draftCompetitionCuesFn } from "@/lib/competition/handling.functions";
import { checkGameplan, diffGameplans, gameplanRefreshChoices, readGameplan, type GameplanDoc } from "@/lib/competition/gameplan";
import { readRules } from "@/lib/competition/rules";
import { gameplanExport } from "@/lib/competition/gameplan-export";
import type { GameplanPdfInput } from "@/lib/competition/gameplan-pdf";
import { useAuth } from "@/lib/auth";
import { chatSearch } from "@/lib/submission-message";
import { competitionTargets, RECORD_LEVEL_LABEL, type CompetitionTarget } from "@/lib/competition/record-opportunities";
import { CompetitionPriorities } from "./competition-priorities";
import type { PrepRead } from "@/lib/competition/prep.server";
import { GameplanView } from "./gameplan-view";
import { GameplanEditor } from "./gameplan-editor";
import { InlineGameplanSection } from "./inline-gameplan-section";
import { dayWords } from "./prep-ui";

const SOURCE: Record<string, string> = { cleo: "Cleo", coach: "You", athlete: "The athlete" };
const ReviewComparison = lazyWithRetry(() => import("@/components/forms/attempt-confirmation").then(module => ({ default: module.AttemptConfirmation })));
const formatStamp = (value: string) => new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const STATUS: Record<string, string> = {
  draft: "Draft",
  approved: "Final",
  suggested: "Suggested",
  accepted: "Accepted",
  declined: "Declined",
  superseded: "Replaced",
};

export function GameplanSection(props: {
  prep: PrepRead; onChanged: () => void | Promise<unknown>; onRefresh: () => Promise<PrepRead | null>; openHistory?: boolean; readOnly?: boolean; previousMeets?: { id: string; name: string }[];
}) {
  const { viewOnly } = useAuth();
  const [secondary, setSecondary] = useState(props.openHistory ?? false);
  if (props.readOnly || viewOnly) return <LegacyGameplanSection {...props} readOnly />;
  return <>
    <InlineGameplanSection key={props.prep.competition.id} prep={props.prep} onChanged={props.onChanged} onRefresh={props.onRefresh} onHistory={() => setSecondary(true)} />
    <Dialog open={secondary} onOpenChange={setSecondary}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl"><DialogHeader><DialogTitle>Versions and suggestions</DialogTitle></DialogHeader>
      {secondary ? <LegacyGameplanSection {...props} /> : null}
    </DialogContent></Dialog>
  </>;
}

export function LegacyGameplanSection({ prep, onChanged, onRefresh, openHistory = false, readOnly = false, previousMeets = [] }: {
  prep: PrepRead; onChanged: () => void | Promise<unknown>; onRefresh: () => Promise<PrepRead | null>; openHistory?: boolean; readOnly?: boolean; previousMeets?: { id: string; name: string }[];
}) {
  const { user, viewOnly } = useAuth();
  const qc = useQueryClient();
  const sendReview = useServerFn(sendMeetReviewFn);
  const act = useServerFn(gameplanActionFn);
  const filePlan = useServerFn(saveGameplanPdfFn);
  const share = useServerFn(shareWithCoachFn);
  const draftCues = useServerFn(draftCompetitionCuesFn);
  const [editing, setEditing] = useState(false);
  const [showFinal, setShowFinal] = useState(false);
  const [history, setHistory] = useState(openHistory);
  const [reviewOpen, setReviewOpen] = useState(false);
  const comparison = useRef<HTMLDetailsElement>(null);
  const [reviewPreview, setReviewPreview] = useState<ReviewSelection | null>(null);
  const [reviewNote, setReviewNote] = useState("");
  const [messageOpen, setMessageOpen] = useState(false);
  const [messageIntro, setMessageIntro] = useState("");
  const editVersion = useRef<string | null>(null);
  const seedAttempted = useRef(false);
  const [proposal, setProposal] = useState<{ current: GameplanDoc; engine: GameplanDoc; versionId: string | null } | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [downloading, setDownloading] = useState(false);
  const [failedDelivery, setFailedDelivery] = useState<string | null>(null);
  const downloadingRef = useRef(false);
  const comp = prep.competition;
  const rules = readRules(comp.rules, comp.federation);
  const approved = prep.plans.approved;
  const draft = prep.plans.draft;
  const suggestion = prep.plans.suggestion;
  const active = readOnly ? approved ?? draft : draft ?? approved;
  const logical = prep.plans.versions.find(version => version.id === active?.history_cursor?.target) ?? active;
  const original = [...prep.plans.versions].reverse().find(version => version.source === "cleo" && !version.based_on)
    ?? [...prep.plans.versions].reverse().find(version => version.source !== "athlete");
  const plan: GameplanDoc = active?.plan ?? prep.plan;
  const shared = prep.plans.shared;
  const viewed = showFinal && approved ? approved : active;
  const targets: CompetitionTarget[] = viewed?.briefing_snapshot?.targets ?? prep.targets ?? competitionTargets(comp, rules);
  const opportunities = targets.filter(target => target.kind === "record").map(target => ({
    ...target, title: target.level ? `${target.title} · ${RECORD_LEVEL_LABEL[target.level]}` : target.title }));
  const recoveryKey = user?.id ? `gameplan-edit:${user.id}:${comp.id}:working` : undefined;
  const startEditing = () => {
    editVersion.current = active?.id ?? null;
    if (recoveryKey) try {
      const previous = sessionStorage.getItem(recoveryKey);
      const legacy = previous ? null : sessionStorage.getItem(recoveryKey.replace(/working$/, active?.id ?? "new"));
      if (legacy) sessionStorage.setItem(recoveryKey, JSON.stringify({ versionId: editVersion.current, plan: JSON.parse(legacy) }));
      if (previous) {
        const saved = JSON.parse(previous);
        if (saved.plan && (saved.versionId === null || typeof saved.versionId === "string")) editVersion.current = saved.versionId;
      }
    } catch { /* Storage may be unavailable. */ }
    setEditing(true);
  };
  const clearRecovery = () => {
    if (!recoveryKey) return;
    try { sessionStorage.removeItem(recoveryKey); } catch { /* best effort */ }
  };
  const reviewStatus = prep.athleteReview?.review;
  const unavailable = prep.athleteReview?.unavailable;
  const briefingAvailable = prep.plans.briefingAvailable !== false;
  const hasWorking = !!draft || !approved;
  const canPreviewReview = !readOnly && !viewOnly && hasWorking && (comp.sport ?? "powerlifting") === "powerlifting";
  const canStartReview = canPreviewReview && !!prep.athleteReview && !unavailable && !reviewStatus;
  const selection: ReviewSelection = active ? { versionId: active.id } : { versionId: null, workingPlan: plan };
  const send = useMutation({
    mutationFn: (snapshot: ReviewSelection) => sendReview({ data: { competitionId: comp.id, selection: snapshot, note: reviewNote.trim() || undefined } }),
    onSuccess: async (result) => {
      const { invalidateCompetitionForms } = await import("@/components/forms/attempt-confirmation");
      setReviewPreview(null);
      setReviewNote("");
      invalidateCompetitionForms(qc);
      void qc.invalidateQueries({ queryKey: ["messages", comp.client_id] });
      await onChanged();
      toast.success(result.sent ? "Meet Prep Review sent" : "Meet Prep Review already sent");
    },
  });
  const recoverReview = useMutation({
    mutationFn: async () => {
      await onRefresh();
      send.reset();
      setReviewPreview(null);
    },
    onError: (error) => toast.error(error.message),
  });
  const openComparison = () => {
    setShowFinal(false);
    const panel = comparison.current;
    if (!panel) return;
    panel.open = true;
    panel.querySelector("summary")?.focus({ preventScroll: true });
    panel.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const errors = checkGameplan(plan, rules).filter(p => p.severity === "error");
  const choices = proposal ? gameplanRefreshChoices(proposal.current, proposal.engine) : [];
  const refresh = useMutation({
    mutationFn: async () => {
      const latest = await onRefresh();
      if (!latest?.plans.engine) throw new Error("Cleo's latest recommendations couldn't be loaded");
      const current = latest.plans.draft ?? latest.plans.approved;
      return { current: current?.plan ?? plan, engine: latest.plans.engine, versionId: current?.id ?? null };
    },
    onSuccess: value => { setSelected([]); setProposal(value); },
    onError: (error: Error) => toast.error(error.message),
  });

  useEffect(() => {
    if (readOnly || seedAttempted.current || active || editing || !plan || !Object.values(plan.attempts).some(line => line?.opener != null)) return;
    seedAttempted.current = true;
    void act({ data: { competitionId: comp.id, action: "save_generated", plan, expectedVersionId: null, summary: "Cleo draft from available meet evidence" } })
      .then(onChanged).catch(() => undefined);
  }, [act, active, comp.id, editing, onChanged, plan, readOnly]);

  async function autosave(plan: GameplanDoc) {
    const saved = await act({ data: { competitionId: comp.id, action: "save_draft", plan, expectedVersionId: editVersion.current } });
    if ("id" in saved && saved.id) editVersion.current = saved.id;
    return "savedPlan" in saved && saved.savedPlan ? readGameplan(saved.savedPlan) : plan;
  }

  const run = useMutation({
    mutationFn: (d: { action: string; plan?: GameplanDoc; versionId?: string; fromCompetitionId?: string; share?: boolean; summary?: string | null; note?: string | null; expectedVersionId?: string | null }) =>
      act({ data: { competitionId: comp.id, expectedVersionId: active?.id ?? null, ...d } as any }),
    onSuccess: async (result, d) => {
      if (editing) clearRecovery();
      await onChanged();
      setEditing(false);
      setProposal(null);
      if (d.action === "restore") setHistory(false);
      if ("shareError" in result && typeof result.shareError === "string" && result.shareError) {
        if ("id" in result && typeof result.id === "string") setFailedDelivery(result.id);
        toast.error(result.shareError);
        return;
      }
      if ("pdfError" in result && result.pdfError) toast.error("Briefing available. The PDF couldn’t be filed. Retry from Gameplan.");
      if (["approve", "approve_draft", "accept_suggestion", "share_final"].includes(d.action)) {
        if (d.share !== false) setMessageIntro("");
        setFailedDelivery(null);
        setShowFinal(false);
        toast.success(d.share === false ? briefingAvailable ? "Gameplan approved privately" : "Gameplan finalized" :
          prep.client.hasLogin ? "Meet Day Briefing shared" : "Briefing ready for athlete access");
      } else {
        const words: Record<string, string> = { record_discussion: "Discussion recorded", decline_suggestion: "Final gameplan kept",
          restore: "Restored as a working strategy", undo: "Gameplan change undone", redo: "Gameplan change redone" };
        toast.success(words[d.action] ?? "Working strategy saved");
      }
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save it"),
  });
  const file = useMutation({
    mutationFn: (versionId: string) => filePlan({ data: { competitionId: comp.id, versionId } }),
    onSuccess: async () => { await onChanged(); toast.success("Briefing PDF saved to Files"); },
    onError: () => toast.error("Couldn’t save the PDF to Files. Try again."),
  });
  const shareRun = useMutation({
    mutationFn: (send: boolean) => share({ data: { competitionId: comp.id, send } }),
    onSuccess: async (r) => {
      if (r.sent) toast.success("Sent to their coach");
      else {
        try {
          await navigator.clipboard.writeText(r.text);
          toast.success("Copied: paste it to their coach");
        } catch {
          toast.error("Couldn't copy it");
        }
      }
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't share it"),
  });

  async function downloadInput(version = viewed, paperSize: GameplanPdfInput["paper"] = "letter") {
    const isCurrentDraft = !readOnly && !version?.approved_at && (!version || version.id === draft?.id);
    if (isCurrentDraft && navigator.onLine) {
      const latest = await onRefresh();
      if (!latest) throw new Error("The current draft could not be checked. Try the download again.");
      if (!latest.plans.draft && latest.plans.approved) throw new Error("The draft was approved. Open the current final gameplan.");
      return gameplanExport(latest, latest.plans.draft, paperSize);
    }
    return gameplanExport(prep, version, paperSize);
  }

  async function download(perform: () => Promise<unknown>) {
    if (downloadingRef.current) return;
    downloadingRef.current = true;
    setDownloading(true);
    try {
      await perform();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't download the gameplan.");
    } finally {
      downloadingRef.current = false;
      setDownloading(false);
    }
  }

  function pdf(version = viewed, paperSize: GameplanPdfInput["paper"] = "letter", warmupPounds = false) {
    return download(async () => {
      const { makeAndDeliverPdf } = await import("@/lib/pdf/deliver");
      await makeAndDeliverPdf("Gameplan", async () => {
        const { buildGameplanPdf } = await import("@/lib/competition/gameplan-pdf");
        return buildGameplanPdf({ ...await downloadInput(version, paperSize), warmupPounds });
      });
    });
  }

  function spreadsheet() {
    return download(async () => {
      const { deliverGameplanSpreadsheet } = await import("@/lib/competition/gameplan-spreadsheet");
      await deliverGameplanSpreadsheet(await downloadInput());
    });
  }

  if (editing)
    return (
      <GameplanEditor
        initial={plan}
        recoveryKey={recoveryKey}
        recoveryVersion={() => editVersion.current}
        rules={rules}
        who="coach"
        canShareWithAthlete={prep.client.hasLogin && briefingAvailable}
        approvalLabel={!briefingAvailable ? "Finalize strategy" : undefined}
        onDraftCues={()=>draftCues({data:{competitionId:comp.id}})}
        saving={run.isPending}
        onCancel={() => { setEditing(false); void onChanged(); }}
        onAutosave={autosave}
        onSave={(p, mode) => run.mutate({ action: mode === "approve" || mode === "finalize_private" ? "approve" : "save_draft", share: mode !== "finalize_private", expectedVersionId: editVersion.current, plan: p })}
      />
    );

  const canShare = prep.handling?.shareWithCoach === "yes" && !!approved;
  const state = draft ? `Working strategy v${draft.version}${approved ? ` · Final v${approved.version} still in use` : ""}`
    : approved ? `Final strategy v${approved.version}` : "Working strategy · Unsaved";
  const publicLink = shared ? `https://jfeffect.com/portal/competition?meet=${comp.id}&briefing=${shared.id}` : null;
  const delivery = prep.briefingDelivery;
  const sharePending = run.isPending && ["approve", "approve_draft", "accept_suggestion", "share_final"].includes(run.variables?.action ?? "")
    && run.variables?.share !== false;
  const finalize = (send: boolean) => run.mutate(draft
    ? { action: "approve_draft", versionId: draft.id, share: send, note: messageIntro.trim() || null }
    : { action: "approve", plan, share: send, note: messageIntro.trim() || null });

  return (
    <div className="space-y-3" data-gameplan-section>
      {suggestion && !readOnly ? (
        <section className="rounded-2xl border border-warning/40 bg-warning/5 p-4" data-gameplan-suggestion>
          <h3 className="text-[15px] font-semibold">{prep.client.first} suggested a change</h3>
          <p className="text-[12.5px] text-muted-foreground">
            Requested {dayWords(suggestion.created_at?.slice(0, 10))}
          </p>
          <ul className="mt-2 space-y-1 text-[14px]">
            {(suggestion.changes ?? []).map((c: any, i: number) => (
              <li key={i}>· {c.text}</li>
            ))}
          </ul>
          {suggestion.summary ? <p className="mt-1 text-[13px] text-muted-foreground">“{suggestion.summary}”</p> : null}
          <div className="mt-3 flex gap-2">
            <Button size="sm" loading={run.isPending} onClick={() => run.mutate({ action: "accept_suggestion", versionId: suggestion.id, share: prep.client.hasLogin })} data-accept-suggestion>
              {prep.client.hasLogin ? "Approve & share changes" : "Approve changes privately"}
            </Button>
            <Button size="sm" variant="outline" onClick={() => run.mutate({ action: "decline_suggestion", versionId: suggestion.id })}>
              Keep final strategy
            </Button>
          </div>
        </section>
      ) : null}

      <section className="space-y-1 border-b border-border pb-2">
        <p className="text-sm text-muted-foreground" data-gameplan-state>{state}</p>
        <p className="text-xs text-muted-foreground">
          {[draft?.created_at && `Draft saved ${formatStamp(draft.created_at)}`,
            approved?.approved_at && `Final v${approved.version} approved ${formatStamp(approved.approved_at)}`,
            approved?.discussed_at && "Discussed outside the app"].filter(Boolean).join(" · ")}
        </p>
        {approved ? <div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <p aria-live="polite">
            {sharePending ? "Sharing briefing…" : approved.id === failedDelivery ? "Briefing delivery failed. Retry sharing." :
              shared?.id === approved.id ? delivery ? `Briefing v${shared.version} sent ${formatStamp(delivery.created_at)}`
                : prep.client.hasLogin ? `Briefing v${shared.version} available in the athlete portal` : "Delivery pending athlete login"
              : shared ? `Final v${approved.version} is private · Athlete has v${shared.version}` : "Final strategy is private"}
            {shared && shared.id !== approved.id && shared.shared_at ? ` · Shared ${formatStamp(shared.shared_at)}` : ""}
            {delivery?.read_by_client_at ? ` · Message seen ${formatStamp(delivery.read_by_client_at)}` : ""}
            {prep.meetReview ? " · Athlete feedback to resolve" : shared?.athlete_confirmed_at ? " · Athlete reviewed strategy" : ""}
          </p>
          {shared?.briefing_message_id ? <Link to="/admin/messages" search={chatSearch(comp.client_id, shared.briefing_message_id) as any}
            className="inline-flex min-h-8 items-center text-primary underline-offset-2 hover:underline">View briefing in chat</Link> : null}
        </div> : null}
        {draft && approved ? <Button size="sm" variant="ghost" onClick={() => setShowFinal(!showFinal)}>{showFinal ? "View working strategy" : "View final strategy"}</Button> : null}
        <div className="flex flex-wrap gap-1.5" data-gameplan-toolbar>
          {!readOnly && !viewOnly && (hasWorking || reviewStatus?.status === "awaiting" || reviewStatus?.status === "feedback") ? <>
            {reviewStatus?.status === "feedback" ? <Button size="sm" onClick={openComparison} data-review-athlete-feedback>Review athlete feedback</Button>
              : reviewStatus?.status === "awaiting" ? reviewStatus.messageId ?
                <Button size="sm" variant="outline" asChild><Link to="/admin/messages" search={chatSearch(comp.client_id, reviewStatus.messageId) as any}>View review in chat</Link></Button>
                : <Button size="sm" variant="outline" onClick={openComparison}>View athlete review</Button>
              : !reviewStatus ? <Button size="sm" variant={canStartReview ? "default" : "outline"}
                disabled={!canStartReview || run.isPending} loading={send.isPending} onClick={() => send.mutate(selection)} data-send-athlete-review>
                Send athlete review
              </Button> : null}
            {canPreviewReview ? <Button size="sm" variant="ghost" disabled={run.isPending || send.isPending}
              onClick={() => setReviewPreview(selection)} data-preview-athlete-review>Preview athlete review</Button> : null}
          </> : null}
          {!readOnly ? <>
          <Button size="sm" variant="outline" onClick={startEditing} disabled={run.isPending} data-edit-plan>
            <Pencil className="h-4 w-4" /> Edit strategy
          </Button>
          <Button size="sm" variant="outline" loading={refresh.isPending} disabled={run.isPending} onClick={() => refresh.mutate()}>
            <RefreshCw className="h-4 w-4" /> Review Cleo updates
          </Button>
          </> : null}
          <div className="inline-flex">
            <Button size="sm" variant="ghost" disabled={downloading || run.isPending} onClick={() => void pdf(viewed)} data-plan-pdf>
              <FileDown className="h-4 w-4" /> {viewed?.shared_at ? "Shared PDF" : viewed?.approved_at ? "Approved PDF" : "Draft PDF"}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="ghost" aria-label="PDF download options" disabled={downloading || run.isPending} className="px-2">
                  <ChevronDown className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => void pdf(viewed, "a4")}>Download A4</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void pdf(viewed, "letter", true)}>Download Letter with warm-up lb</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void pdf(viewed, "a4", true)}>Download A4 with warm-up lb</DropdownMenuItem>
                {!readOnly && approved?.shared_at && !prep.approvedPdfId ? <DropdownMenuItem disabled={file.isPending} onSelect={() => file.mutate(approved.id)}>Save shared PDF to Files</DropdownMenuItem> : null}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <Button size="sm" variant="ghost" disabled={downloading || run.isPending} onClick={() => void spreadsheet()} data-plan-spreadsheet>
            <FileSpreadsheet className="h-4 w-4" /> Download spreadsheet
          </Button>
          {!readOnly && previousMeets.length ? <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="sm" variant="ghost" disabled={run.isPending}>Copy previous strategy <ChevronDown className="h-4 w-4" /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {previousMeets.map(meet => <DropdownMenuItem key={meet.id} onSelect={() =>
                run.mutate({ action: "copy_strategy", fromCompetitionId: meet.id })}>{meet.name}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu> : null}
          {prep.plans.versions.length ? (
            <Button size="sm" variant="ghost" onClick={() => setHistory(true)} data-plan-history><History className="h-4 w-4" /> Versions</Button>
          ) : null}
          {!readOnly && (draft || !approved) ? (
            <div className="inline-flex">
              <Button size="sm" variant={canStartReview || ["awaiting", "feedback"].includes(reviewStatus?.status ?? "") ? "outline" : "default"}
                loading={run.isPending} disabled={!!errors.length || send.isPending}
                onClick={() => finalize(prep.client.hasLogin && briefingAvailable)} data-approve-draft>
                {!briefingAvailable ? "Finalize strategy" : prep.client.hasLogin ? shared ? "Approve & share update" : "Approve & share" : "Approve privately"}
              </Button>
              {briefingAvailable ? <DropdownMenu>
                <DropdownMenuTrigger asChild><Button size="sm" variant="ghost" aria-label="Finalization options"><ChevronDown className="h-4 w-4" /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {prep.client.hasLogin ? <DropdownMenuItem disabled={!!errors.length || run.isPending} onSelect={() => finalize(false)}>Approve privately</DropdownMenuItem> : null}
                  {prep.client.hasLogin ? <DropdownMenuItem onSelect={() => setMessageOpen(true)}>Personalize athlete message</DropdownMenuItem> : null}
                  {viewed?.id && !viewed.discussed_at ? <DropdownMenuItem onSelect={() => run.mutate({ action: "record_discussion", versionId: viewed.id })}>Record outside discussion</DropdownMenuItem> : null}
                </DropdownMenuContent>
              </DropdownMenu> : null}
            </div>
          ) : null}
          {!readOnly && approved && !draft && briefingAvailable ? <DropdownMenu>
            {!approved.shared_at ? <Button size="sm" loading={sharePending} disabled={run.isPending} onClick={() => run.mutate({ action: "share_final", versionId: approved.id, note: messageIntro.trim() || null })}>
              {failedDelivery === approved.id ? "Retry briefing delivery" : !prep.client.hasLogin ? "Prepare briefing for athlete login" : shared ? "Share updated gameplan" : "Share gameplan with athlete"}
            </Button> : null}
            <DropdownMenuTrigger asChild><Button size="sm" variant="outline" disabled={run.isPending}>Briefing options <ChevronDown className="h-4 w-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {approved.shared_at ? <DropdownMenuItem onSelect={() => run.mutate({ action: "share_final", versionId: approved.id, note: messageIntro.trim() || null })}>
                {prep.client.hasLogin && !approved.briefing_message_id ? "Send briefing in Messenger" : "Share briefing updates"}
              </DropdownMenuItem> : null}
              {prep.client.hasLogin ? <DropdownMenuItem onSelect={() => setMessageOpen(true)}>Personalize athlete message</DropdownMenuItem> : null}
              {publicLink ? <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(publicLink).then(() => toast.success("Briefing link copied"))}>Copy briefing link</DropdownMenuItem> : null}
              {!approved.discussed_at ? <DropdownMenuItem onSelect={() => run.mutate({ action: "record_discussion", versionId: approved.id })}>Record outside discussion</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu> : null}
          {canShare && !readOnly ? (
            <Button size="sm" variant="ghost" onClick={() => shareRun.mutate(!!prep.handling?.existingCoach?.clientId)} aria-label="Share with their coach" data-share-coach>
              <Share2 className="h-4 w-4" />
            </Button>
          ) : null}
        </div>
        {!readOnly && hasWorking && (unavailable || send.error) ? <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground" data-meet-review-unavailable>
          <p role="status">{send.error?.message ?? unavailable?.reason}</p>
          {unavailable?.recovery === "account" ? <Button size="sm" variant="ghost" asChild>
            <Link to="/admin/clients/$id" params={{ id: comp.client_id }}>Open athlete profile</Link>
          </Button> : send.error || unavailable?.recovery === "retry" ? <Button size="sm" variant="ghost" loading={recoverReview.isPending}
            onClick={() => recoverReview.mutate()}>Check again</Button> : null}
        </div> : null}
        {!readOnly && reviewStatus && (reviewStatus.status !== "closed" || hasWorking) ? <p className="text-xs text-muted-foreground" role="status">
          {reviewStatus.status === "closed" ? "Previous athlete review closed" : reviewStatus.status === "awaiting" ? "Awaiting athlete" :
            reviewStatus.status === "feedback" ? "Athlete feedback to review" : "Athlete reviewed"} · Sent v{reviewStatus.version}
        </p> : null}
      </section>

      {reviewPreview ? <Dialog open onOpenChange={open => { if (!open && !send.isPending) setReviewPreview(null); }}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Preview athlete review</DialogTitle>
            <DialogDescription>Try the athlete’s controls. Sending uses the working strategy.</DialogDescription>
          </DialogHeader>
          <Suspense fallback={<p className="text-sm text-muted-foreground">Loading athlete review…</p>}>
            <ReviewComparison competitionId={comp.id} preview selection={reviewPreview} />
          </Suspense>
          {canStartReview ? <>
            <Textarea maxLength={600} aria-label="Message to athlete" placeholder="Optional note to the athlete" value={reviewNote}
              onChange={event => setReviewNote(event.target.value)} />
            <Button loading={send.isPending} onClick={() => send.mutate(reviewPreview)}>Send athlete review</Button>
          </> : <p className="text-sm text-muted-foreground">{unavailable?.reason ?? "The athlete already has a review for this meet."}</p>}
          {send.error ? <div className="space-y-1 text-sm" role="alert">
            <p>{send.error.message}</p>
            <Button size="sm" variant="outline" loading={recoverReview.isPending} onClick={() => recoverReview.mutate()}>Refresh Gameplan</Button>
          </div> : null}
        </DialogContent>
      </Dialog> : null}

      {messageOpen ? <div className="space-y-2 text-sm">
        <label className="block font-medium" htmlFor="briefing-message-intro">Optional message to {prep.client.first}</label>
        <Textarea id="briefing-message-intro" maxLength={600} value={messageIntro} onChange={event => setMessageIntro(event.target.value)}
          placeholder={`Hi ${prep.client.first}, here’s the plan for ${comp.name}.`} />
        <p className="text-xs text-muted-foreground">The approved schedule, openers, essentials and PDF link are added when you share.</p>
        <Button size="sm" variant="outline" onClick={() => setMessageOpen(false)}>Use this message</Button>
      </div> : null}

      {errors.length ? <ul className="space-y-1 text-sm text-destructive">
        {errors.map(p => <li key={p.text}>{p.text}</li>)}
      </ul> : null}

      {targets.length || (viewed?.plan ?? plan).priorities?.length ? <CompetitionPriorities
        values={(viewed?.plan ?? plan).priorities ?? []} targets={targets} /> : null}

      <GameplanView plan={viewed?.plan ?? plan} incrementKg={rules.incrementKg} feedback={showFinal ? [] : prep.meetReview?.items} opportunities={opportunities} />
      {!readOnly && (prep.meetReview || reviewStatus?.status === "awaiting" && !reviewStatus.messageId) ? <details
        ref={comparison} className="space-y-2 scroll-mt-20 text-sm" id="meet-review-comparison" onToggle={event => setReviewOpen(event.currentTarget.open)}>
        <summary className="cursor-pointer font-medium">{prep.meetReview ? "Review athlete changes" : "Athlete review"} · Sent v{prep.meetReview?.version ?? reviewStatus?.version}</summary>
        {reviewOpen ? <Suspense fallback={<p className="text-muted-foreground">Loading athlete feedback…</p>}>
          <ReviewComparison competitionId={comp.id} coach />
        </Suspense> : null}
      </details> : null}

      <Sheet open={!!proposal} onOpenChange={open => { if (!open) setProposal(null); }}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader>
            <SheetTitle>Cleo refresh</SheetTitle>
          <SheetDescription>Choose changes to save as a new working strategy.</SheetDescription>
          </SheetHeader>
            {prep.finalPrep?.responses?.length ? (
              <details className="my-2 rounded-md border border-border p-2 text-sm">
                <summary className="cursor-pointer font-medium">Athlete’s final preparation answers</summary>
                <dl className="mt-2 space-y-2">
                  {prep.finalPrep.responses.map(({ field, text }) => (
                    <div key={field}><dt className="capitalize text-muted-foreground">{field}</dt><dd className="whitespace-pre-wrap">{text}</dd></div>
                  ))}
                </dl>
              </details>
            ) : null}
          {choices.length ? (
            <div className="mt-4 space-y-3">
              {choices.map(choice => (
                <label key={choice.key} className="flex items-start gap-2 border-b border-border pb-2 text-sm">
                  <input className="mt-1 accent-primary" type="checkbox" checked={selected.includes(choice.key)} onChange={e => setSelected(previous => e.target.checked ? [...previous, choice.key] : previous.filter(key => key !== choice.key))} />
                  <span><strong>{choice.label}</strong><span className="block text-muted-foreground">{choice.changes.map(change => change.text).join(" · ")}</span></span>
                </label>
              ))}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setSelected(choices.map(choice => choice.key))}>Select all</Button>
                <Button size="sm" disabled={!selected.length} loading={run.isPending} onClick={() => {
                  if (!proposal) return;
                  const next = choices.filter(choice => selected.includes(choice.key)).reduce((plan, choice) => choice.apply(plan), proposal.current);
                  run.mutate({ action: "save_draft", expectedVersionId: proposal.versionId, plan: next, summary: "Cleo refresh reviewed by coach" });
                }}>Save selected changes</Button>
              </div>
            </div>
          ) : <p className="mt-4 text-sm text-muted-foreground">No changes supported by the latest information.</p>}
        </SheetContent>
      </Sheet>

      <Sheet open={history} onOpenChange={setHistory}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg" data-plan-versions>
          <SheetHeader className="text-left">
            <SheetTitle>Gameplan versions</SheetTitle>
            <SheetDescription>Every version is kept. Restoring one makes it a new draft to review.</SheetDescription>
          </SheetHeader>
          {!readOnly ? <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={!logical?.based_on || run.isPending} onClick={() => run.mutate({ action: "undo" })}>Undo</Button>
            <Button size="sm" variant="outline" disabled={!active?.history_cursor?.redo?.length || run.isPending} onClick={() => run.mutate({ action: "redo" })}>Redo</Button>
            {original && original.id !== active?.id ? <Button size="sm" variant="ghost" disabled={run.isPending} onClick={() => run.mutate({ action: "restore", versionId: original.id })}>Restore original recommendation</Button> : null}
          </div> : null}
          <Versions prep={prep} readOnly={readOnly} onRestore={(id) => run.mutate({ action: "restore", versionId: id })} onPdf={(v) => void pdf(v)} disabled={downloading || run.isPending} />
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Versions({ prep, onRestore, onPdf, disabled, readOnly }: { prep: any; readOnly: boolean; onRestore: (id: string) => void; onPdf: (v: any) => void; disabled: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const current = prep.plans.approved?.plan ? readGameplan(prep.plans.approved.plan) : null;
  return (
    <ul className="mt-4 divide-y divide-border">
      {(prep.plans.versions as any[]).map((v) => {
        const changes = current && v.plan ? diffGameplans(current, readGameplan(v.plan)) : [];
        return (
          <li key={v.id} className="py-3">
            <button type="button" className="flex w-full items-start justify-between gap-2 text-left" onClick={() => setOpen(open === v.id ? null : v.id)}>
              <span className="min-w-0">
                <span className="text-[14px] font-medium">
                  Version {v.version} · {STATUS[v.status] ?? v.status}
                </span>
                <span className="block text-[12.5px] text-muted-foreground">
                  {SOURCE[v.source] ?? v.source} · {dayWords(String(v.created_at).slice(0, 10))}
                  {v.athlete_confirmed_at ? " · confirmed by the athlete" : ""}
                </span>
                {v.summary ? <span className="block truncate text-[12.5px] text-muted-foreground">{v.summary}</span> : null}
              </span>
            </button>
            {open === v.id ? (
              <div className="mt-2 space-y-2">
                {current && v.status !== "approved" ? (
                  changes.length ? (
                    <ul className="text-[13px]">
                      <li className="text-muted-foreground">Changes from the final strategy</li>
                      {changes.map((c, i) => (
                        <li key={i}>· {c.text}</li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-[13px] text-muted-foreground">Matches the final strategy.</p>
                  )
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {!readOnly && v.status !== "suggested" ? (
                    <Button size="sm" variant="outline" disabled={disabled} onClick={() => onRestore(v.id)} data-restore-version>
                      Restore as a draft
                    </Button>
                  ) : null}
                  {v.plan ? (
                    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => onPdf(v)}>
                      <FileDown className="h-4 w-4" /> PDF
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
