/**
 * The meeting's presentation editor (Dec 2 2026): the slides the coach shows
 * the client, made from the meeting's plan and the client's forms (deck.ts
 * buildDeck), then the coach's to change. A slide rail (drag to reorder), the
 * slide itself big (click any words to change them), the inspector (layout,
 * shown or hidden, points, what's on the slide, an update from the plan, Cleo)
 * and the coach's speaker notes under it. Undo / Redo (⌘Z / ⇧⌘Z), autosaved
 * one edit at a time. Present opens the shared screen in its own window and
 * starts the meeting; Preview shows it here and changes nothing.
 *
 * Phones: the rail is a strip under the slide, the inspector a sheet, and a
 * tap on the slide's words opens them to edit.
 *
 * Private by design: the shared screen reads only what a slide shows
 * (athleteDeck), never this editor's deck, notes, hidden slides or drafts.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  ChevronLeft,
  Eye,
  EyeOff,
  LayoutTemplate,
  Monitor,
  MonitorPlay,
  MoreHorizontal,
  Plus,
  Redo2,
  RefreshCw,
  ScrollText,
  SlidersHorizontal,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ErrorState } from "@/components/loading";
import { usePageBack } from "@/components/app-shell";
import { useIsMobileNow } from "@/hooks/use-mobile";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { useCleoAccess } from "@/hooks/use-cleo-access";
import { cn } from "@/lib/utils";
import { getDeckFn, refreshDeckFn, regenerateSlideFn } from "@/lib/coaching-sessions/deck.functions";
import { getPresentationVisualsFn, updateSessionFn } from "@/lib/coaching-sessions/sessions.functions";
import { openScriptWindow } from "@/lib/coaching-sessions/script";
import {
  DECK_TEMPLATES,
  DECK_TEMPLATE_KEYS,
  LAYOUT_WORDS,
  SLIDE_LAYOUTS,
  deckUpdates,
  type DeckOp,
  type DeckSlide,
  type DeckTemplateKey,
  type MeetingFormSummary,
  type SlideLayout,
} from "@/lib/coaching-sessions/deck";
import type { PresentationVisuals } from "@/lib/coaching-sessions/visuals";
import { isAiConsentError, consentErrorWords } from "@/lib/ai-consent/consent";
import { SortableUnit, SortableUnits } from "@/components/program-editor/sortable-rows";
import { DeckInspector, newId } from "./deck-inspector";
import { deckKey, useDeckEditor, type DeckData } from "./deck-state";
import { useEnsureDeckStored, usePresentWindow } from "./deck-summary-card";
import { PresentationScreen, presentationKey, presentationVisualsKey } from "./presentation-screen";
import { SlideCanvas, SlideFrame, SlideThumb, canvasOf, type CanvasSlide, type TextTarget } from "./slide-canvas";
import { sessionKey } from "./keys";

export function DeckEditor({ sessionId }: { sessionId: string }) {
  const read = useServerFn(getDeckFn);
  const q = useQuery({ queryKey: deckKey(sessionId), queryFn: () => read({ data: { sessionId } }), staleTime: 30_000 });
  if (q.isLoading)
    return (
      <div className="mx-auto grid max-w-6xl gap-4 px-4 py-6 md:grid-cols-[200px_minmax(0,1fr)_300px]" data-deck-loading>
        <div className="hidden space-y-3 md:block">
          <Skeleton className="aspect-video" />
          <Skeleton className="aspect-video" />
          <Skeleton className="aspect-video" />
        </div>
        <Skeleton className="aspect-video" />
        <Skeleton className="hidden h-96 md:block" />
      </div>
    );
  if (q.error || !q.data)
    return (
      <div className="mx-auto max-w-3xl px-4 py-6">
        <ErrorState error={q.error} what="the presentation" onRetry={() => q.refetch()} retrying={q.isFetching} />
      </div>
    );
  return <Editor sessionId={sessionId} data={q.data} />;
}

/** Room for the inspector beside the slide (else it goes under the slide). */
function useWide() {
  const q = "(min-width: 1280px)";
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setWide(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
};

function Editor({ sessionId, data }: { sessionId: string; data: DeckData }) {
  const qc = useQueryClient();
  const phone = useIsMobileNow();
  const wide = useWide() && !phone;
  const cleoAccess = useCleoAccess();
  const ed = useDeckEditor(sessionId, data);
  const deck = ed.deck;
  const back = usePageBack(`/admin/meetings/${sessionId}`);
  const [selId, setSelId] = useState<string | null>(() => deck.slides[0]?.id ?? null);
  const selIndex = Math.max(0, deck.slides.findIndex((s) => s.id === selId));
  const sel = deck.slides[selIndex] ?? null;
  useEffect(() => {
    if (sel && sel.id !== selId) setSelId(sel.id);
  }, [sel, selId]);

  const readVisuals = useServerFn(getPresentationVisualsFn);
  const vq = useQuery({
    queryKey: presentationVisualsKey(sessionId),
    queryFn: () => readVisuals({ data: { sessionId } }) as Promise<PresentationVisuals>,
    staleTime: 10 * 60_000,
    retry: 1,
  });
  const visuals = vq.data ?? null;
  const forms = (data.forms ?? []) as MeetingFormSummary[];
  const ctx = useMemo(() => ({ forms, decisions: data.live.decisions, commitments: data.live.commitments }), [forms, data.live]);
  const event = data.seed.event;

  const onOps = (ops: DeckOp[], tag?: string) => ed.apply(ops, { tag: tag ?? null });

  // the slide's words, edited on the canvas (or, on a phone, in a sheet)
  const [textTarget, setTextTarget] = useState<TextTarget | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const edit = sel
    ? {
        onTitle: (t: string) => onOps([{ op: "put_slide", id: sel.id, title: t }]),
        onSubtitle: (t: string | null) => onOps([{ op: "put_slide", id: sel.id, subtitle: t }]),
        onBullet: (id: string, t: string) => onOps([{ op: "bullet_edit", slideId: sel.id, id, text: t }]),
        onAddBullet: (t: string) => onOps([{ op: "bullet_add", slideId: sel.id, id: newId("b"), text: t }]),
        onSelectBlock: phone ? () => setInspectorOpen(true) : undefined,
        onRequestText: phone ? (t: TextTarget) => setTextTarget(t) : undefined,
      }
    : undefined;

  // speaker notes: typed freely, saved a moment after the coach stops (one undo step per burst)
  const [notes, setNotes] = useState(sel?.notes ?? "");
  const notesFocus = useRef(false);
  const notesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!notesFocus.current) setNotes(sel?.notes ?? "");
  }, [sel?.id, sel?.notes]);
  const saveNotes = (slideId: string, text: string) => {
    if (notesTimer.current) clearTimeout(notesTimer.current);
    notesTimer.current = null;
    onOps([{ op: "notes", id: slideId, notes: text }], `notes:${slideId}`);
  };

  // Cleo, one slide at a time
  const regenerate = useServerFn(regenerateSlideFn);
  const cleo = useSingleFlight(async (instruction: string | null) => {
    if (!sel) return;
    await ed.flush();
    try {
      const r: any = await regenerate({ data: { sessionId, slideId: sel.id, instruction } });
      if (r?.deck) {
        ed.adopt(r.deck, sel.id);
        if (r.applied) toast.success("Cleo rewrote this slide", { action: { label: "Undo", onClick: () => ed.undo() } });
        else toast.success("Cleo's rewrite is ready to review");
      }
    } catch (e) {
      toast.error(isAiConsentError(e) ? consentErrorWords(e) : ((e as Error)?.message ?? "Cleo couldn't rewrite this slide"));
    }
  });

  // updates from the plan
  const updates = deckUpdates(deck);
  const [updatesOpen, setUpdatesOpen] = useState(false);
  const selUpdate = sel ? (deck.pending ?? []).find((u) => u.slideId === sel.id) ?? null : null;

  // present, preview, script: what's saved (a deck still made from the plan is stored first, so the screen shows these slides)
  const updateSession = useServerFn(updateSessionFn);
  const openPresent = usePresentWindow(sessionId);
  const ensureStored = useEnsureDeckStored(sessionId);
  const [previewing, setPreviewing] = useState(false);
  const present = useSingleFlight(async () => {
    if (!(await openPresent({ beforeStore: ed.flush }))) return;
    if (data.session.status === "ready" || data.session.status === "preparing") {
      try {
        await updateSession({ data: { sessionId, status: "live" } });
        void qc.invalidateQueries({ queryKey: sessionKey(sessionId) });
        void qc.invalidateQueries({ queryKey: deckKey(sessionId) });
        void qc.invalidateQueries({ queryKey: ["meetings-board"] });
        void qc.invalidateQueries({ queryKey: ["meetings-workspace"] });
      } catch (e) {
        toast.error((e as Error)?.message ?? "Couldn't start the meeting");
      }
    }
  });
  const preview = useSingleFlight(async () => {
    await ed.flush();
    if (!(await ensureStored())) return;
    await qc.invalidateQueries({ queryKey: presentationKey(sessionId) });
    setPreviewing(true);
  });
  const script = () => {
    if (!openScriptWindow(sessionId)) toast.error("Your browser blocked the script window. Allow pop-ups for jfeffect.com and try again.");
  };

  const refreshFn = useServerFn(refreshDeckFn);
  const refresh = useSingleFlight(async () => {
    await ed.flush();
    try {
      const r = await refreshFn({ data: { sessionId } });
      qc.setQueryData(deckKey(sessionId), r);
      const n = (r as any).changes?.length ?? 0;
      toast.success(n ? `Updated from your plan (${n} change${n === 1 ? "" : "s"})` : "Already up to date with your plan");
    } catch (e) {
      toast.error((e as Error)?.message ?? "Couldn't read the plan again");
    }
  });

  const [templateAsk, setTemplateAsk] = useState<DeckTemplateKey | null>(null);

  // keyboard: undo / redo, slide up / down, duplicate
  const keys = useRef({ ed, selIndex, deck, sel });
  keys.current = { ed, selIndex, deck, sel };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (previewing) return;
      const mod = e.metaKey || e.ctrlKey;
      const k = keys.current;
      if (mod && !typing(e.target) && (e.key === "z" || e.key === "Z")) {
        e.preventDefault();
        if (e.shiftKey) k.ed.redo();
        else k.ed.undo();
        return;
      }
      if (mod && !typing(e.target) && (e.key === "y" || e.key === "Y")) {
        e.preventDefault();
        k.ed.redo();
        return;
      }
      if (mod && !typing(e.target) && (e.key === "d" || e.key === "D") && k.sel) {
        e.preventDefault();
        const id = newId("c");
        k.ed.apply([{ op: "duplicate", id: k.sel.id, newId: id }]);
        setSelId(id);
        return;
      }
      if (typing(e.target) || mod || e.altKey) return;
      // a slide picked up with the keyboard moves with the arrows (dnd-kit), it doesn't change the selection
      if ((e.target as HTMLElement)?.getAttribute?.("aria-pressed") === "true") return;
      if ((e.key === "ArrowDown" || e.key === "ArrowRight") && (e.target as HTMLElement)?.closest?.("[data-deck-rail]")) {
        e.preventDefault();
        setSelId(k.deck.slides[Math.min(k.deck.slides.length - 1, k.selIndex + 1)]?.id ?? null);
      }
      if ((e.key === "ArrowUp" || e.key === "ArrowLeft") && (e.target as HTMLElement)?.closest?.("[data-deck-rail]")) {
        e.preventDefault();
        setSelId(k.deck.slides[Math.max(0, k.selIndex - 1)]?.id ?? null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [previewing]);

  const addSlide = (layout: SlideLayout) => {
    const id = newId("c");
    if (ed.apply([{ op: "add_slide", id, afterId: sel?.id ?? null, layout }])) setSelId(id);
  };
  const move = (dir: -1 | 1) => {
    if (!sel) return;
    const ids = deck.slides.map((s) => s.id);
    const j = selIndex + dir;
    if (j < 0 || j >= ids.length) return;
    [ids[selIndex], ids[j]] = [ids[j]!, ids[selIndex]!];
    onOps([{ op: "order", ids }]);
  };

  const status = ed.error ? "Couldn't save" : ed.saving ? "Saving…" : data.stored || ed.savedAt ? "Saved" : "Made from your plan";
  const canvas = sel ? canvasOf(sel, ctx) : null;
  const shownCount = deck.slides.filter((s) => !s.hidden).length;

  const inspector = sel ? (
    <DeckInspector
      slide={sel}
      index={selIndex}
      total={deck.slides.length}
      update={selUpdate}
      forms={forms}
      visuals={visuals}
      cleo={cleoAccess && !!data.cleo}
      cleoBusy={cleo.pending}
      onOps={onOps}
      onAskCleo={(i) => void cleo.run(i)}
      onSelect={(id) => id && setSelId(id)}
      onMove={move}
    />
  ) : null;

  return (
    <div className="flex flex-col md:h-[calc(100dvh-var(--app-top-chrome,0px))] md:overflow-hidden" data-deck-editor>
      {/* top bar */}
      <header className="sticky top-0 z-20 shrink-0 border-b border-border bg-background md:static">
        <div className="mx-auto flex max-w-[1500px] items-center gap-2 px-3 py-2 md:px-4">
          <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" onClick={back} aria-label="Back to the meeting">
            <ChevronLeft className="h-5 w-5" />
          </Button>
          <div className="min-w-0 flex-1">
            <DeckTitle title={deck.title} onRename={(t) => onOps([{ op: "meta", title: t }])} />
            <p className="truncate text-[12px] text-muted-foreground">
              <Link to="/admin/meetings/$sessionId" params={{ sessionId }} className="hover:underline">
                {data.client.firstName ? `Meeting with ${data.client.firstName}` : "The meeting"}
              </Link>
              {" · "}
              {DECK_TEMPLATES[deck.template].title}
              {" · "}
              <span className={cn(ed.error && "text-warning")} data-deck-save-status>
                {status}
              </span>
            </p>
          </div>
          <div className="hidden items-center gap-0.5 sm:flex">
            <Button variant="ghost" size="icon" className="h-10 w-10" onClick={ed.undo} disabled={!ed.canUndo} aria-label="Undo" title="Undo (⌘Z)">
              <Undo2 />
            </Button>
            <Button variant="ghost" size="icon" className="h-10 w-10" onClick={ed.redo} disabled={!ed.canRedo} aria-label="Redo" title="Redo (⇧⌘Z)">
              <Redo2 />
            </Button>
          </div>
          <Button variant="outline" className="hidden h-10 md:inline-flex" onClick={() => void preview.run()} loading={preview.pending}>
            <Eye /> Preview
          </Button>
          <Button className="h-10" onClick={() => void present.run()} loading={present.pending}>
            <MonitorPlay /> Present
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label="More">
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              <DropdownMenuItem className="sm:hidden" onSelect={() => ed.undo()} disabled={!ed.canUndo}>
                <Undo2 /> Undo
              </DropdownMenuItem>
              <DropdownMenuItem className="sm:hidden" onSelect={() => ed.redo()} disabled={!ed.canRedo}>
                <Redo2 /> Redo
              </DropdownMenuItem>
              <DropdownMenuItem className="md:hidden" onSelect={() => void preview.run()}>
                <Eye /> Preview
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={script}>
                <ScrollText /> Open your notes window
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void refresh.run()} disabled={refresh.pending}>
                <RefreshCw /> Update from your plan
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[12px] font-medium text-muted-foreground">Template</DropdownMenuLabel>
              {DECK_TEMPLATE_KEYS.map((k) => (
                <DropdownMenuItem key={k} onSelect={() => k !== deck.template && setTemplateAsk(k)} className={cn(k === deck.template && "font-semibold")}>
                  <LayoutTemplate /> <span className="min-w-0 flex-1 truncate">{DECK_TEMPLATES[k].title}</span>
                  {k === deck.template ? <span className="text-[11px] text-muted-foreground">In use</span> : null}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {updates.length ? (
        <div className="shrink-0 border-b border-border bg-warning/5" data-deck-updates>
          <div className="mx-auto flex max-w-[1500px] items-center gap-3 px-4 py-2">
            <RefreshCw className="h-4 w-4 shrink-0 text-warning" />
            <p className="min-w-0 flex-1 text-[13px]">
              <span className="font-semibold">
                {updates.length} update{updates.length === 1 ? "" : "s"} available
              </span>
              <span className="text-muted-foreground"> from your plan, on slides you edited</span>
            </p>
            <Button variant="outline" size="sm" className="h-9" onClick={() => setUpdatesOpen(true)}>
              Review
            </Button>
          </div>
        </div>
      ) : null}

      <div className="mx-auto flex w-full max-w-[1500px] md:min-h-0 md:flex-1">
        {/* the rail (a computer) */}
        {!phone ? (
          <aside className="w-[200px] shrink-0 overflow-y-auto border-r border-border" data-deck-rail>
            <div className="space-y-1 p-3">
              <SortableUnits
                ids={deck.slides.map((s) => s.id)}
                onMove={(from, to) => {
                  const ids = deck.slides.map((s) => s.id);
                  const [m] = ids.splice(from, 1);
                  ids.splice(to, 0, m!);
                  onOps([{ op: "order", ids }]);
                }}
              >
                {deck.slides.map((s, n) => (
                  <SortableUnit key={s.id} id={s.id} className="rounded-lg bg-transparent">
                    {(handle) => (
                      <RailItem
                        slide={s}
                        n={n}
                        selected={s.id === sel?.id}
                        pending={(deck.pending ?? []).some((u) => u.slideId === s.id)}
                        canvas={canvasOf(s, ctx)}
                        visuals={visuals}
                        event={event}
                        onSelect={() => setSelId(s.id)}
                        handle={handle}
                      />
                    )}
                  </SortableUnit>
                ))}
              </SortableUnits>
              <AddSlideButton onAdd={addSlide} />
              <p className="px-1 pt-2 text-[11px] leading-snug text-muted-foreground">
                {shownCount} of {deck.slides.length} shown. Drag to reorder.
              </p>
            </div>
          </aside>
        ) : null}

        {/* the slide */}
        <main className="min-w-0 flex-1 space-y-4 p-3 md:overflow-y-auto md:p-6">
          {sel && canvas ? (
            <>
              <div className="relative">
                <SlideFrame className={cn("overflow-hidden rounded-xl border border-border bg-background shadow-sm", sel.hidden && "opacity-60")}>
                  <SlideCanvas slide={canvas} mode="edit" visuals={visuals} event={event} edit={edit} />
                </SlideFrame>
                {sel.hidden ? (
                  <span className="absolute left-3 top-3 flex items-center gap-1.5 rounded-full bg-background/95 px-3 py-1 text-[12px] font-medium shadow-sm">
                    <EyeOff className="h-3.5 w-3.5" /> Hidden: not on the shared screen
                  </span>
                ) : null}
              </div>

              {phone ? (
                <div className="space-y-3">
                  <div className="-mx-3 flex gap-2 overflow-x-auto px-3 pb-1" data-deck-rail>
                    {deck.slides.map((s, n) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setSelId(s.id)}
                        aria-label={`Slide ${n + 1}: ${s.title}`}
                        aria-current={s.id === sel.id ? "true" : undefined}
                        className={cn("relative w-28 shrink-0 rounded-md p-0.5", s.id === sel.id ? "ring-2 ring-foreground" : "ring-1 ring-transparent", s.hidden && "opacity-50")}
                      >
                        <SlideThumb slide={canvasOf(s, ctx)} visuals={visuals} event={event} />
                        <span className="absolute left-1.5 top-1.5 rounded bg-background/90 px-1 text-[10px] tabular-nums">{n + 1}</span>
                        {(deck.pending ?? []).some((u) => u.slideId === s.id) ? <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-warning" /> : null}
                      </button>
                    ))}
                    <AddSlideButton onAdd={addSlide} compact />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <Button variant="outline" className="h-11" onClick={() => setInspectorOpen(true)}>
                      <SlidersHorizontal /> Edit slide
                    </Button>
                    <Button variant="outline" className="h-11" onClick={() => onOps([{ op: "hide", id: sel.id, hidden: !sel.hidden }])}>
                      {sel.hidden ? <Eye /> : <EyeOff />} {sel.hidden ? "Show slide" : "Hide slide"}
                    </Button>
                  </div>
                </div>
              ) : null}

              <section className="space-y-1.5">
                <label htmlFor="deck-notes" className="flex items-center justify-between text-[13px] font-semibold text-muted-foreground">
                  <span>Speaker notes · only you see these</span>
                </label>
                <Textarea
                  id="deck-notes"
                  value={notes}
                  rows={phone ? 5 : 6}
                  maxLength={4000}
                  placeholder="What you want to say on this slide"
                  onFocus={() => (notesFocus.current = true)}
                  onChange={(e) => {
                    const v = e.target.value;
                    setNotes(v);
                    const id = sel.id;
                    if (notesTimer.current) clearTimeout(notesTimer.current);
                    notesTimer.current = setTimeout(() => saveNotes(id, v), 800);
                  }}
                  onBlur={() => {
                    notesFocus.current = false;
                    if (notes !== (sel.notes ?? "")) saveNotes(sel.id, notes);
                  }}
                  className="text-[16px] leading-relaxed sm:text-[14px]"
                  data-deck-notes
                />
              </section>

              {!phone && !wide ? <div className="overflow-hidden rounded-xl border border-border">{inspector}</div> : null}
            </>
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-border py-16 text-center">
              <Monitor className="h-8 w-8 text-muted-foreground" />
              <p className="text-[15px] font-medium">No slides yet</p>
              <AddSlideButton onAdd={addSlide} />
            </div>
          )}
        </main>

        {/* the inspector (a wide screen) */}
        {wide ? <aside className="w-[320px] shrink-0 overflow-y-auto border-l border-border">{inspector}</aside> : null}
      </div>

      {phone ? (
        <Sheet open={inspectorOpen} onOpenChange={setInspectorOpen}>
          <SheetContent side="bottom" swipeToClose className="max-h-[88dvh] overflow-y-auto p-0">
            <SheetHeader className="sr-only">
              <SheetTitle>Edit slide</SheetTitle>
            </SheetHeader>
            {inspector}
          </SheetContent>
        </Sheet>
      ) : null}

      {phone && sel ? <TextSheet target={textTarget} slide={sel} onClose={() => setTextTarget(null)} onOps={onOps} /> : null}

      <UpdatesDialog
        open={updatesOpen}
        onOpenChange={setUpdatesOpen}
        updates={updates}
        onApply={(id) => onOps([{ op: "apply_update", id }])}
        onDismiss={(id) => onOps([{ op: "dismiss_update", id }])}
        onApplyAll={() => onOps(updates.map((u) => ({ op: "apply_update", id: u.slideId }) as DeckOp))}
        onShow={(id) => {
          setSelId(id);
          setUpdatesOpen(false);
        }}
      />

      <AlertDialog open={!!templateAsk} onOpenChange={(o) => !o && setTemplateAsk(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Switch to {templateAsk ? DECK_TEMPLATES[templateAsk].title : ""}?</AlertDialogTitle>
            <AlertDialogDescription>
              {templateAsk ? DECK_TEMPLATES[templateAsk].description : ""} Slides you made, edited or hid stay as they are. The others are made again from your plan. You can undo this.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (templateAsk) onOps([{ op: "template", key: templateAsk }]);
                setTemplateAsk(null);
              }}
            >
              Switch
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {previewing ? <PresentationScreen sessionId={sessionId} preview startAt={sel?.id ?? null} onClose={() => setPreviewing(false)} /> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Pieces                                                              */

function DeckTitle({ title, onRename }: { title: string; onRename: (t: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(title);
  useEffect(() => {
    if (!editing) setV(title);
  }, [title, editing]);
  if (editing)
    return (
      <input
        autoFocus
        value={v}
        maxLength={120}
        aria-label="Presentation name"
        onChange={(e) => setV(e.target.value)}
        onBlur={() => {
          setEditing(false);
          if (v.trim() && v.trim() !== title) onRename(v.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "Escape") {
            setV(title);
            setEditing(false);
          }
        }}
        className="w-full rounded-md bg-secondary px-1.5 text-[16px] font-semibold outline-none ring-2 ring-ring/40"
      />
    );
  return (
    <button type="button" onClick={() => setEditing(true)} className="block max-w-full truncate rounded-md px-1.5 -ml-1.5 text-left text-[16px] font-semibold hover:bg-secondary" title="Rename">
      {title || "Presentation"}
    </button>
  );
}

function RailItem({
  slide,
  n,
  selected,
  pending,
  canvas,
  visuals,
  event,
  onSelect,
  handle,
}: {
  slide: DeckSlide;
  n: number;
  selected: boolean;
  pending: boolean;
  canvas: CanvasSlide;
  visuals: PresentationVisuals | null;
  event: any;
  onSelect: () => void;
  handle: { ref: (el: HTMLElement | null) => void; listeners: Record<string, unknown> | undefined; attributes: Record<string, unknown>; isDragging: boolean };
}) {
  return (
    <div className="flex items-start gap-1.5 py-1">
      <span className="w-5 shrink-0 pt-1 text-right text-[11px] tabular-nums text-muted-foreground">{n + 1}</span>
      <div
        ref={handle.ref}
        {...handle.attributes}
        {...(handle.listeners ?? {})}
        role="button"
        tabIndex={0}
        aria-label={`Slide ${n + 1}: ${slide.title}${slide.hidden ? " (hidden)" : ""}. Drag to reorder`}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSelect();
            return;
          }
          // Space picks it up to move with the arrow keys (dnd-kit's keyboard drag)
          const pick = (handle.listeners as any)?.onKeyDown;
          if (e.key === " " && typeof pick === "function") pick(e);
        }}
        className={cn(
          "relative min-w-0 flex-1 cursor-pointer touch-manipulation rounded-md p-0.5 outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-ring/50",
          selected ? "ring-2 ring-foreground" : "ring-1 ring-transparent hover:ring-border",
          handle.isDragging && "cursor-grabbing",
        )}
        data-deck-rail-item={slide.id}
      >
        <div className={cn(slide.hidden && "opacity-45")}>
          <SlideThumb slide={canvas} visuals={visuals} event={event} />
        </div>
        <span className="absolute right-1.5 top-1.5 flex items-center gap-1">
          {pending ? <span className="h-2 w-2 rounded-full bg-warning" title="Update from your plan to review" /> : null}
          {slide.cleo ? <span className="h-2 w-2 rounded-full bg-foreground" title="Cleo's rewrite to review" /> : null}
          {slide.hidden ? (
            <span className="rounded bg-background/90 p-0.5" title="Hidden">
              <EyeOff className="h-3 w-3 text-muted-foreground" />
            </span>
          ) : null}
        </span>
      </div>
    </div>
  );
}

function AddSlideButton({ onAdd, compact }: { onAdd: (l: SlideLayout) => void; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {compact ? (
          <button type="button" className="flex aspect-video w-28 shrink-0 items-center justify-center rounded-md border border-dashed border-border text-muted-foreground" aria-label="Add a slide">
            <Plus className="h-5 w-5" />
          </button>
        ) : (
          <Button variant="outline" className="mt-1 h-10 w-full" data-deck-add-slide>
            <Plus /> Add slide
          </Button>
        )}
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-1.5">
        <p className="px-2 pb-1 pt-1 text-[12px] font-medium text-muted-foreground">A new slide after this one</p>
        {SLIDE_LAYOUTS.map((l) => (
          <button
            key={l}
            type="button"
            onClick={() => {
              onAdd(l);
              setOpen(false);
            }}
            className="flex min-h-10 w-full flex-col items-start justify-center rounded-md px-2 py-1 text-left hover:bg-secondary"
          >
            <span className="text-[14px] font-medium">{LAYOUT_WORDS[l].label}</span>
            <span className="text-[12px] text-muted-foreground">{LAYOUT_WORDS[l].hint}</span>
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

function UpdatesDialog({
  open,
  onOpenChange,
  updates,
  onApply,
  onDismiss,
  onApplyAll,
  onShow,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  updates: Array<{ slideId: string; title: string; reason: string }>;
  onApply: (id: string) => void;
  onDismiss: (id: string) => void;
  onApplyAll: () => void;
  onShow: (id: string) => void;
}) {
  useEffect(() => {
    if (open && !updates.length) onOpenChange(false);
  }, [open, updates.length, onOpenChange]);
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full max-w-md overflow-y-auto sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Updates from your plan</SheetTitle>
        </SheetHeader>
        <p className="mt-1 text-[13px] text-muted-foreground">Your plan changed on slides you edited. Nothing changes until you apply it, and your edits stay either way.</p>
        <ul className="mt-4 space-y-2">
          {updates.map((u) => (
            <li key={u.slideId} className="rounded-xl border border-border p-3">
              <button type="button" className="text-left text-[14px] font-semibold hover:underline" onClick={() => onShow(u.slideId)}>
                {u.title}
              </button>
              <p className="text-[13px] text-muted-foreground">{u.reason}</p>
              <div className="mt-2 flex gap-2">
                <Button size="sm" className="h-9" onClick={() => onApply(u.slideId)}>
                  Apply
                </Button>
                <Button size="sm" variant="ghost" className="h-9" onClick={() => onDismiss(u.slideId)}>
                  Keep mine
                </Button>
              </div>
            </li>
          ))}
        </ul>
        {updates.length > 1 ? (
          <Button variant="outline" className="mt-4 h-10 w-full" onClick={onApplyAll}>
            Apply all {updates.length}
          </Button>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

/** Phones: a slide's words edited in a sheet (the slide itself is too small to type on). */
function TextSheet({ target, slide, onClose, onOps }: { target: TextTarget | null; slide: DeckSlide; onClose: () => void; onOps: (ops: DeckOp[]) => void }) {
  const initial =
    !target || target.kind === "add"
      ? ""
      : target.kind === "title"
        ? slide.title
        : target.kind === "subtitle"
          ? (slide.subtitle ?? "")
          : (slide.bullets.find((b) => b.id === target.id)?.text ?? "");
  const [v, setV] = useState(initial);
  useEffect(() => setV(initial), [initial, target]);
  const label = !target ? "" : target.kind === "title" ? "Title" : target.kind === "subtitle" ? "Line under the title" : target.kind === "add" ? "New point" : "Point";
  const save = () => {
    if (!target) return;
    const t = v.replace(/\s+/g, " ").trim();
    if (target.kind === "title" && t) onOps([{ op: "put_slide", id: slide.id, title: t }]);
    if (target.kind === "subtitle") onOps([{ op: "put_slide", id: slide.id, subtitle: t || null }]);
    if (target.kind === "bullet" && t) onOps([{ op: "bullet_edit", slideId: slide.id, id: target.id, text: t }]);
    if (target.kind === "add" && t) onOps([{ op: "bullet_add", slideId: slide.id, id: newId("b"), text: t }]);
    onClose();
  };
  return (
    <Sheet open={!!target} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="bottom" className="space-y-3 p-4">
        <SheetHeader>
          <SheetTitle className="text-left text-[16px]">{label}</SheetTitle>
        </SheetHeader>
        <Textarea autoFocus value={v} onChange={(e) => setV(e.target.value)} rows={3} maxLength={target?.kind === "title" ? 140 : 400} className="text-[16px]" />
        <div className="flex justify-end gap-2">
          <Button variant="ghost" className="h-11" onClick={onClose}>
            Cancel
          </Button>
          <Button className="h-11" onClick={save} disabled={target?.kind !== "subtitle" && !v.trim()}>
            Save
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
