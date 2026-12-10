import { Suspense, useRef, useState } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { useServerFn } from "@tanstack/react-start";
import { FileDown, FileSpreadsheet, FileUp, MoreHorizontal, Eye, Share2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { gameplanActionFn, handlingLinkFn } from "@/lib/competition/handling.functions";
import { athleteGameplan, readGameplan, type GameplanDoc } from "@/lib/competition/gameplan";
import { gameplanExport } from "@/lib/competition/gameplan-export";
import { readRules } from "@/lib/competition/rules";
import type { PrepRead } from "@/lib/competition/prep.server";
import { GameplanEditor } from "./gameplan-editor";
import { GameplanView } from "./gameplan-view";

const AddInfoSheet = lazyWithRetry(() => import("@/components/athlete-intel/add-info-sheet").then(module => ({ default: module.AddInfoSheet })));

export function InlineGameplanSection({ prep, onChanged, onRefresh, onHistory }: {
  prep: PrepRead; onChanged: () => void | Promise<unknown>; onRefresh: () => Promise<PrepRead | null>; onHistory: () => void;
}) {
  const act = useServerFn(gameplanActionFn);
  const getLink = useServerFn(handlingLinkFn);
  const initial = prep.plans.draft ?? prep.plans.approved;
  const version = useRef(initial?.id ?? null);
  const [plan, setPlan] = useState(initial?.plan ?? prep.plan);
  const [preview, setPreview] = useState(false);
  const [files, setFiles] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const flush = useRef<(() => Promise<void>) | null>(null);
  const rules = readRules(prep.competition.rules, prep.competition.federation);
  async function save(next: GameplanDoc) {
    const result = await act({ data: { competitionId: prep.competition.id, action: "save_draft", plan: next, expectedVersionId: version.current } });
    if ("id" in result && result.id) version.current = result.id;
    return "savedPlan" in result ? readGameplan(result.savedPlan) : next;
  }
  async function action(fn: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    try { await flush.current?.(); await fn(); }
    catch (error) { toast.error(error instanceof Error ? error.message : "Couldn't complete this action"); }
    finally { busyRef.current = false; setBusy(false); }
  }
  async function download(format: "pdf" | "xlsx") {
    const latest = await onRefresh();
    if (!latest) throw new Error("Couldn't read the saved worksheet");
    const saved = latest.plans.draft ?? latest.plans.approved;
    // Downloads use the saved working plan, including any edits just flushed by action().
    const input = gameplanExport(latest, saved ? { ...saved, shared_at: null, briefing_snapshot: null } : null);
    if (format === "xlsx") {
      const { deliverGameplanSpreadsheet } = await import("@/lib/competition/gameplan-spreadsheet");
      await deliverGameplanSpreadsheet(input);
      return;
    }
    const { makeAndDeliverPdf } = await import("@/lib/pdf/deliver");
    const { buildGameplanPdf } = await import("@/lib/competition/gameplan-pdf");
    await makeAndDeliverPdf("Gameplan", () => buildGameplanPdf(input));
  }
  async function share() {
    if (!prep.handling) throw new Error("No secure handling link exists for this meet");
    const link = await getLink({ data: { handlingId: prep.handling.id, renew: false } });
    await navigator.clipboard.writeText(link.url);
    toast.success("Secure link copied");
  }
  return <div className="space-y-3" data-gameplan-section>
    <div className="flex flex-wrap gap-1.5" data-gameplan-toolbar>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => setFiles(true)}><FileUp />Add Coach File</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void action(async () => setPreview(true))}><Eye />Preview athlete view</Button>
      <Button variant="outline" size="sm" disabled={busy || !prep.handling} onClick={() => void action(share)}><Share2 />Share secure link</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void action(() => download("pdf"))} data-plan-pdf><FileDown />Download PDF</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void action(() => download("xlsx"))} data-plan-spreadsheet>
        <FileSpreadsheet />Download spreadsheet
      </Button>
      <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="Gameplan options"><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end"><DropdownMenuItem onSelect={onHistory}>Versions and suggestions</DropdownMenuItem></DropdownMenuContent>
      </DropdownMenu>
    </div>
    <GameplanEditor initial={initial?.plan ?? prep.plan} who="coach" rules={rules} inline onAutosave={save} flushRef={flush} onPlanChange={setPlan}
      onCancel={() => undefined} onSave={() => undefined} />
    <Dialog open={preview} onOpenChange={setPreview}><DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl"><DialogHeader><DialogTitle>{prep.client.first}'s gameplan</DialogTitle></DialogHeader>
      <GameplanView plan={athleteGameplan(plan)} incrementKg={rules.incrementKg} timeline={prep.timeline} />
    </DialogContent></Dialog>
    {files ? <Suspense fallback={<p role="status">Opening files…</p>}><AddInfoSheet open onOpenChange={setFiles} clientId={prep.competition.client_id} competitionId={prep.competition.id}
      athleteFirst={prep.client.first} coachName={prep.handling?.existingCoach?.name ?? null} coachContactOk={prep.handling?.shareWithCoach === "yes"}
      onSent={() => { setFiles(false); void onChanged(); }} /></Suspense> : null}
  </div>;
}
