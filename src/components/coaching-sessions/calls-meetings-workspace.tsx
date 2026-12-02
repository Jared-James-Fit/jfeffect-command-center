/**
 * Calls & Meetings (Dec 2 2026, docs/COACHING_SESSIONS.md): one workspace for
 * every conversation a coach has with their clients. Three things to start
 * (book a meeting, create a presentation, log one that already happened), and
 * four tabs: Suggested (Cleo's few, well-timed suggestions, each with why,
 * when, how long and a form that would help; review, book, send the form,
 * snooze or dismiss), Upcoming (booked meetings and calls), Presentations
 * (meetings with slides, or not booked yet) and History (what happened, and
 * what still needs logging). Nothing here books or sends by itself.
 */
import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  CalendarClock,
  CalendarPlus,
  ChevronDown,
  ChevronRight,
  History,
  MoreHorizontal,
  Phone,
  Presentation,
  Settings2,
  Users,
  Video,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { EmptyState, QueryState } from "@/components/loading";
import { CleoMark } from "@/components/summer/cleo-mark";
import { useCleoAccess } from "@/hooks/use-cleo-access";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { openSummer } from "@/lib/cleo-open";
import { cn } from "@/lib/utils";
import { canJoin, soonWords, STATE_WORDS, type AppointmentState } from "@/lib/coaching-sessions/lifecycle";
import { KIND_WORDS, LEVEL_LABEL, SNOOZE_DAYS, urgencyOf, type SuggestionKind } from "@/lib/coaching-sessions/suggestions";
import { decideSuggestionFn, getMeetingsHistoryFn, getMeetingsWorkspaceFn } from "@/lib/coaching-sessions/workspace.functions";
import { linkMeetingFormFn } from "@/lib/coaching-sessions/forms.functions";
import { BookMeetingSheet } from "./book-meeting-sheet";
import { MeetingSettingsSheet } from "./meeting-settings-sheet";
import { MeetingFormPicker } from "./meeting-form-picker";
import { CreatePresentationSheet } from "./create-presentation-sheet";
import { LogMeetingSheet } from "./log-meeting-sheet";
import { meetingOptionsKey, meetingsKey, meetingsWorkspaceKey, sessionKey } from "./keys";

type Workspace = Awaited<ReturnType<typeof getMeetingsWorkspaceFn>>;
export type SuggestedItem = Workspace["suggested"][number];
type UpcomingItem = Workspace["upcoming"][number];
type PresentationItem = Workspace["presentations"][number];
type HistoryItem = Workspace["needsLogging"][number];

export type WorkspaceTab = "suggested" | "upcoming" | "presentations" | "history";
export const WORKSPACE_TABS: WorkspaceTab[] = ["suggested", "upcoming", "presentations", "history"];
const TAB_WORDS: Record<WorkspaceTab, string> = { suggested: "Suggested", upcoming: "Upcoming", presentations: "Presentations", history: "History" };

const clockOf = (d: Date) => d.toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" });
const dayOf = (d: Date) => {
  const t = new Date();
  if (d.toDateString() === t.toDateString()) return "Today";
  const tm = new Date(t);
  tm.setDate(t.getDate() + 1);
  if (d.toDateString() === tm.toDateString()) return "Tomorrow";
  return d.toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" });
};
const shortDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { month: "short", day: "numeric" });
const pastWhen = (iso: string) => {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) });
};

const METHOD_WORDS = { meet: "Video", phone: "Phone", in_person: "In person", custom: "Video link" } as const;
const METHOD_ICON = { meet: Video, phone: Phone, in_person: Users, custom: Video } as const;

/** Every place a suggestion or meeting changes refreshes the lists that show it. */
function useRefreshMeetings() {
  const qc = useQueryClient();
  return (clientId?: string | null) => {
    void qc.invalidateQueries({ queryKey: meetingsWorkspaceKey });
    void qc.invalidateQueries({ queryKey: ["meetings-board"] });
    if (clientId) {
      void qc.invalidateQueries({ queryKey: meetingsKey(clientId) });
      void qc.invalidateQueries({ queryKey: meetingOptionsKey(clientId) });
      void qc.invalidateQueries({ queryKey: ["next-meeting", clientId] });
    }
  };
}

/* ------------------------------------------------------------------ */
/* The page                                                            */

export function CallsMeetingsWorkspace({
  tab: asked,
  coach,
  onTab,
  onCoach,
}: {
  /** the tab in the address; none = Suggested, or Upcoming when nothing's suggested */
  tab?: WorkspaceTab;
  coach: string | null;
  onTab: (t: WorkspaceTab) => void;
  onCoach: (userId: string | null) => void;
}) {
  const read = useServerFn(getMeetingsWorkspaceFn);
  const q = useQuery({
    queryKey: [...meetingsWorkspaceKey, coach ?? "mine"],
    queryFn: () => read({ data: { coachUserId: coach } }),
    staleTime: 30_000,
    refetchInterval: 120_000,
  });
  const [book, setBook] = useState<null | { clientId?: string; sessionId?: string; suggestion?: SuggestedItem }>(null);
  const [create, setCreate] = useState(false);
  const [log, setLog] = useState<null | { clientId?: string; clientName?: string; ptSessionId?: string }>(null);
  const [settings, setSettings] = useState(false);
  const [sendForm, setSendForm] = useState<SuggestedItem | null>(null);
  const refresh = useRefreshMeetings();
  const d = q.data;
  const tab: WorkspaceTab = asked ?? (d && !d.counts.suggested && d.counts.upcoming ? "upcoming" : "suggested");

  return (
    <div className="mx-auto w-full max-w-4xl space-y-4 px-4 pb-10 pt-3 md:px-6" data-calls-meetings>
      {/* Start something: book is the screen's one main action */}
      <div className="flex flex-wrap items-center gap-2">
        <Button className="h-10" onClick={() => setBook({})} data-ws-book>
          <CalendarPlus className="mr-1.5 h-4 w-4" /> Book meeting
        </Button>
        <Button variant="outline" className="h-10" onClick={() => setCreate(true)} data-ws-create>
          <Presentation className="mr-1.5 h-4 w-4" /> Create presentation
        </Button>
        <Button variant="outline" className="h-10" onClick={() => setLog({})} data-ws-log>
          <History className="mr-1.5 h-4 w-4" /> Log past meeting
        </Button>
        <div className="ml-auto flex items-center gap-2">
          {d?.isAdmin && d.coaches.length > 1 ? (
            <Select value={coach ?? "all"} onValueChange={(v) => onCoach(v === "all" ? null : v)}>
              <SelectTrigger className="h-10 w-auto min-w-36 rounded-full text-[13px]" aria-label="Whose meetings">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every coach</SelectItem>
                {d.coaches.map((c) => (
                  <SelectItem key={c.userId} value={c.userId}>
                    {c.userId === d.me.userId ? `${c.name} (you)` : c.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : null}
          <Button variant="ghost" size="icon" className="h-10 w-10" onClick={() => setSettings(true)} aria-label="How you meet" title="How you meet">
            <Settings2 className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Tabs, with what's in each */}
      <div role="tablist" aria-label="Meetings" className="-mx-1 flex gap-1 overflow-x-auto px-1 pb-0.5" data-ws-tabs>
        {WORKSPACE_TABS.map((t) => {
          const n = d ? (t === "suggested" ? d.counts.suggested : t === "upcoming" ? d.counts.upcoming : t === "presentations" ? d.counts.presentations : d.counts.needsLogging) : null;
          const on = tab === t;
          return (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => onTab(t)}
              className={cn(
                "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[14px] transition-colors",
                on ? "bg-secondary font-semibold text-foreground" : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
              data-ws-tab={t}
            >
              {TAB_WORDS[t]}
              {n ? (
                <span
                  className={cn(
                    "min-w-5 rounded-full px-1.5 text-center text-[12px] tabular-nums",
                    t === "history" ? "bg-warning/15 text-warning" : on ? "bg-background text-foreground" : "bg-muted text-muted-foreground",
                  )}
                  title={t === "history" ? "Need logging" : undefined}
                >
                  {n}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      <QueryState query={q} what="your meetings" skeleton={<RowsSkeleton />}>
        {(data) =>
          tab === "suggested" ? (
            <SuggestedTab
              items={data.suggested}
              snoozed={data.snoozed}
              onBook={(s) => setBook({ clientId: s.clientId, sessionId: s.sessionId ?? undefined, suggestion: s })}
              onSendForm={setSendForm}
            />
          ) : tab === "upcoming" ? (
            <UpcomingTab items={data.upcoming} onBook={() => setBook({})} />
          ) : tab === "presentations" ? (
            <PresentationsTab items={data.presentations} onCreate={() => setCreate(true)} onBook={(p) => setBook({ clientId: p.clientId, sessionId: p.sessionId })} />
          ) : (
            <HistoryTab
              coach={coach}
              needsLogging={data.needsLogging}
              first={data.history}
              onLog={(h) => setLog({ clientId: h.clientId, clientName: h.name, ptSessionId: h.ptSessionId ?? undefined })}
              onLogNew={() => setLog({})}
            />
          )
        }
      </QueryState>

      <BookMeetingSheet
        open={!!book}
        onOpenChange={(o: boolean) => (!o ? setBook(null) : null)}
        clientId={book?.clientId}
        sessionId={book?.sessionId}
        suggestionId={book?.suggestion?.id}
        defaults={
          book?.suggestion
            ? { minutes: book.suggestion.minutes ?? undefined, purpose: book.suggestion.purpose, formId: book.suggestion.formId }
            : undefined
        }
        onBooked={() => refresh(book?.clientId)}
      />
      <CreatePresentationSheet open={create} onOpenChange={setCreate} />
      <LogMeetingSheet
        open={!!log}
        onOpenChange={(o) => (!o ? setLog(null) : null)}
        clientId={log?.clientId}
        clientName={log?.clientName}
        ptSessionId={log?.ptSessionId}
      />
      <MeetingSettingsSheet open={settings} onOpenChange={setSettings} />
      <SendFormSheet suggestion={sendForm} onClose={() => setSendForm(null)} />
    </div>
  );
}

function RowsSkeleton() {
  return (
    <div className="space-y-2">
      {[0, 1, 2].map((i) => (
        <Skeleton key={i} className="h-[72px] rounded-2xl" />
      ))}
    </div>
  );
}

const listClass = "divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card";

/* ------------------------------------------------------------------ */
/* Suggested                                                           */

/** Snooze, dismiss (with Undo) and take on a suggestion. */
export function useDecideSuggestion() {
  const decide = useServerFn(decideSuggestionFn);
  const refresh = useRefreshMeetings();
  const navigate = useNavigate();
  const undo = async (s: SuggestedItem) => {
    try {
      await decide({ data: { id: s.id, action: "restore" } });
      refresh(s.clientId);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't bring it back");
    }
  };
  return {
    snooze: async (s: SuggestedItem, days: number) => {
      try {
        await decide({ data: { id: s.id, action: "snooze", days } });
        refresh(s.clientId);
        toast.success(days === 1 ? "Snoozed until tomorrow" : `Snoozed for ${days} days`, { action: { label: "Undo", onClick: () => void undo(s) } });
      } catch (e: any) {
        toast.error(e?.message ?? "Couldn't snooze it");
      }
    },
    dismiss: async (s: SuggestedItem) => {
      try {
        await decide({ data: { id: s.id, action: "dismiss" } });
        refresh(s.clientId);
        toast.success("Dismissed", { action: { label: "Undo", onClick: () => void undo(s) } });
      } catch (e: any) {
        toast.error(e?.message ?? "Couldn't dismiss it");
      }
    },
    restore: undo,
    /** its meeting (built ahead, or made now), opened in the command centre */
    review: async (s: SuggestedItem) => {
      try {
        const r = await decide({ data: { id: s.id, action: "prepare" } });
        refresh(s.clientId);
        if (r.sessionId) navigate({ to: "/admin/meetings/$sessionId", params: { sessionId: r.sessionId } });
      } catch (e: any) {
        toast.error(e?.message ?? "Couldn't open it");
      }
    },
    prepare: async (s: SuggestedItem) => {
      const r = await decide({ data: { id: s.id, action: "prepare" } });
      refresh(s.clientId);
      return r.sessionId;
    },
  };
}

function SuggestedTab({
  items,
  snoozed,
  onBook,
  onSendForm,
}: {
  items: SuggestedItem[];
  snoozed: SuggestedItem[];
  onBook: (s: SuggestedItem) => void;
  onSendForm: (s: SuggestedItem) => void;
}) {
  const cleo = useCleoAccess();
  const [showSnoozed, setShowSnoozed] = useState(false);
  const act = useDecideSuggestion();
  return (
    <div className="space-y-3" data-ws-suggested>
      {items.length ? (
        <ul className={listClass}>
          {items.map((s) => (
            <SuggestionRow key={s.id} s={s} cleo={cleo} act={act} onBook={onBook} onSendForm={onSendForm} showName />
          ))}
        </ul>
      ) : (
        <EmptyState
          icon={cleo ? <CleoMark size={20} className="text-muted-foreground" /> : undefined}
          title="Nothing suggested right now"
          detail={
            cleo
              ? "Cleo checks every hour for clients who'd gain from a call: a meet coming up, a block ending, a concern, or a long gap since you talked."
              : "Clients who'd gain from a call show up here: a meet coming up, a block ending, a concern, or a long gap since you talked."
          }
        />
      )}
      {snoozed.length ? (
        <div>
          <button type="button" className="flex min-h-10 items-center gap-1 text-[13px] text-muted-foreground" onClick={() => setShowSnoozed((v) => !v)} aria-expanded={showSnoozed}>
            <ChevronDown className={cn("h-4 w-4 transition-transform", !showSnoozed && "-rotate-90")} /> Snoozed ({snoozed.length})
          </button>
          {showSnoozed ? (
            <ul className={listClass}>
              {snoozed.map((s) => (
                <li key={s.id} className="flex items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[14.5px] font-medium">
                      {s.name}
                      <span className="font-normal text-muted-foreground"> · {s.purpose}</span>
                    </p>
                    <p className="text-[12.5px] text-muted-foreground">Back {s.snoozeUntil ? shortDay(`${s.snoozeUntil}T12:00:00`) : "soon"}</p>
                  </div>
                  <Button size="sm" variant="ghost" className="h-10 sm:h-9" onClick={() => void act.restore(s)}>
                    Bring back
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** One suggestion: who, what for, when and how long, why (folded), and what to do about it. */
export function SuggestionRow({
  s,
  cleo,
  act,
  onBook,
  onSendForm,
  showName = true,
}: {
  s: SuggestedItem;
  cleo: boolean;
  act: ReturnType<typeof useDecideSuggestion>;
  onBook: (s: SuggestedItem) => void;
  onSendForm: (s: SuggestedItem) => void;
  showName?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const review = useSingleFlight(() => act.review(s));
  const urgency = urgencyOf({ kind: s.kind as SuggestionKind, priority: s.priority });
  const line = [
    KIND_WORDS[s.kind as SuggestionKind] ?? "Suggested",
    s.timing,
    s.minutes ? `${s.minutes} min ${LEVEL_LABEL[s.level].toLowerCase()}` : LEVEL_LABEL[s.level],
    s.sessionId ? "plan ready" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const askCleo = () =>
    openSummer({
      clientId: s.clientId,
      prompt: `Help me get ready for a ${s.minutes ?? 20}-minute ${LEVEL_LABEL[s.level].toLowerCase()} with ${s.name}: ${s.purpose}. Why now: ${s.reasons.join("; ")}. What should we cover, and what should I check first?`,
    });
  return (
    <li className="px-4 py-3" data-suggestion={s.id} data-urgency={urgency}>
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className={cn("mt-2 h-2 w-2 shrink-0 rounded-full", urgency === "urgent" ? "bg-warning" : urgency === "soon" ? "bg-foreground/60" : "bg-border")}
        />
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <p className="truncate text-[15px] font-semibold">
            {showName ? (
              <>
                {s.name}
                <span className="font-normal text-muted-foreground"> · </span>
              </>
            ) : null}
            <span className={showName ? "font-normal" : undefined}>{s.purpose}</span>
          </p>
          <p className={cn("truncate text-[12.5px]", urgency === "urgent" ? "text-warning" : "text-muted-foreground")}>{line}</p>
          {!open && s.reasons[0] ? <p className="mt-0.5 line-clamp-1 text-[13px] text-muted-foreground">{s.reasons[0]}</p> : null}
        </button>
        <ChevronDown className={cn("mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform", !open && "-rotate-90")} />
      </div>
      {open ? (
        <div className="mt-2 space-y-2 pl-5" data-suggestion-detail>
          <ul className="space-y-1">
            {s.reasons.map((r) => (
              <li key={r} className="text-[13.5px] leading-snug">
                {r}
              </li>
            ))}
          </ul>
          {s.evidence.length ? (
            <div className="flex flex-wrap gap-1.5">
              {s.evidence.map((e) => (
                <span key={`${e.label}:${e.value}`} className="rounded-full bg-muted px-2.5 py-1 text-[12px] text-muted-foreground">
                  {e.label}: <span className="text-foreground">{e.value}</span>
                </span>
              ))}
            </div>
          ) : null}
          {s.formTitle ? (
            <p className="text-[12.5px] text-muted-foreground">
              Before it: <span className="text-foreground">{s.formTitle}</span>
              {s.formReason ? ` (${s.formReason.toLowerCase()})` : ""}
            </p>
          ) : null}
          {s.planNote ? <p className="text-[12.5px] text-muted-foreground">{s.planNote}</p> : null}
          {cleo ? (
            <p className="flex items-center gap-1 text-[11.5px] text-muted-foreground">
              <CleoMark size={12} /> Suggested by Cleo
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-1.5 pl-5">
        <Button size="sm" variant="outline" className="h-10 sm:h-9" loading={review.pending} onClick={() => void review.run()} data-suggestion-review>
          {s.sessionId ? "Review plan" : "Review"}
        </Button>
        <Button size="sm" variant="outline" className="h-10 sm:h-9" onClick={() => onBook(s)} data-suggestion-book>
          Book
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="ghost" className="h-10 w-10 px-0 sm:h-9 sm:w-9" aria-label="More for this suggestion">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-52">
            <DropdownMenuItem onSelect={() => onSendForm(s)}>Send a form</DropdownMenuItem>
            {cleo ? <DropdownMenuItem onSelect={askCleo}>Ask Cleo</DropdownMenuItem> : null}
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[12px] font-normal text-muted-foreground">Snooze</DropdownMenuLabel>
            {SNOOZE_DAYS.map((n) => (
              <DropdownMenuItem key={n} onSelect={() => void act.snooze(s, n)}>
                {n === 1 ? "Until tomorrow" : `For ${n} days`}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void act.dismiss(s)}>Dismiss</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

/**
 * Send a suggestion's form: its meeting made (or reused), the form linked and sent, then every list
 * that shows that meeting read again. Preparing it starts a refresh of its own, but the link is
 * written after that refresh began reading, so the lists are read again once it's there (also when
 * sending fails part way, since the link may already be on file).
 */
export async function sendSuggestionForm(
  deps: {
    prepare: (s: SuggestedItem) => Promise<string | null | undefined>;
    link: (a: { data: { sessionId: string; formId: string; send: true } }) => Promise<unknown>;
    refresh: (clientId: string, sessionId: string) => void;
  },
  suggestion: SuggestedItem,
  formId: string,
) {
  const sessionId = await deps.prepare(suggestion);
  if (!sessionId) throw new Error("Couldn't make its meeting");
  try {
    await deps.link({ data: { sessionId, formId, send: true } });
  } finally {
    deps.refresh(suggestion.clientId, sessionId);
  }
  return sessionId;
}

/** Send the suggested form (or another) for a suggestion: its meeting is made (or reused) to follow the answers. */
export function SendFormSheet({ suggestion, onClose }: { suggestion: SuggestedItem | null; onClose: () => void }) {
  const link = useServerFn(linkMeetingFormFn);
  const act = useDecideSuggestion();
  const refresh = useRefreshMeetings();
  const qc = useQueryClient();
  const [formId, setFormId] = useState<string | null>(null);
  useEffect(() => setFormId(suggestion?.formId ?? null), [suggestion?.id, suggestion?.formId]);
  const send = useSingleFlight(async () => {
    if (!suggestion || !formId) return;
    try {
      await sendSuggestionForm(
        {
          prepare: act.prepare,
          link,
          refresh: (clientId, sessionId) => {
            refresh(clientId);
            void qc.invalidateQueries({ queryKey: sessionKey(sessionId) });
          },
        },
        suggestion,
        formId,
      );
      toast.success("Form sent");
      onClose();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't send it");
    }
  });
  return (
    <Sheet open={!!suggestion} onOpenChange={(o) => (!o ? onClose() : null)}>
      <SheetContent side="bottom" swipeToClose className="max-h-[88svh] overflow-y-auto rounded-t-2xl sm:mx-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Send a form</SheetTitle>
          <SheetDescription>
            {suggestion ? `${suggestion.name} gets it in their chat, and their answers land in the meeting's plan.` : ""}
          </SheetDescription>
        </SheetHeader>
        {suggestion ? (
          <div className="mt-4 space-y-4 pb-4">
            <MeetingFormPicker clientId={suggestion.clientId} purpose={suggestion.purpose} value={formId} onChange={setFormId} />
            <Button className="h-12 w-full" disabled={!formId} loading={send.pending} onClick={() => void send.run()}>
              Send form
            </Button>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

/* ------------------------------------------------------------------ */
/* Upcoming                                                            */

function UpcomingTab({ items, onBook }: { items: UpcomingItem[]; onBook: () => void }) {
  const now = new Date();
  if (!items.length)
    return (
      <EmptyState
        icon={<CalendarClock className="h-5 w-5 text-muted-foreground" />}
        title="Nothing booked"
        detail="Booked calls and meetings show here, each with its plan ready before it starts."
        action={
          <Button variant="outline" className="mt-1 h-10" onClick={onBook}>
            Book meeting
          </Button>
        }
      />
    );
  return (
    <ul className={listClass} data-ws-upcoming>
      {items.map((m) => {
        const Icon = m.method ? METHOD_ICON[m.method] : CalendarClock;
        const ends = m.minutes ? new Date(Date.parse(m.at) + m.minutes * 60_000).toISOString() : null;
        const joinable = m.method !== "phone" && m.method !== "in_person" && canJoin(m.at, ends, now, m.joinUrl);
        const bits = [
          m.method ? (m.method === "phone" && m.phoneDirection ? `Phone · ${m.phoneDirection === "coach_calls" ? "you call" : "they call"}` : METHOD_WORDS[m.method]) : null,
          m.minutes ? `${m.minutes} min` : null,
          m.state ? STATE_WORDS[m.state as AppointmentState] : m.sessionId ? null : "Plan being made",
          m.forms.linked ? `${m.forms.answered} of ${m.forms.linked} form${m.forms.linked === 1 ? "" : "s"} answered` : null,
        ].filter(Boolean);
        const target = m.sessionId
          ? ({ to: "/admin/meetings/$sessionId", params: { sessionId: m.sessionId } } as const)
          : ({ to: "/admin/meetings/by-booking/$ptSessionId", params: { ptSessionId: m.ptSessionId! } } as const);
        return (
          <li key={m.key} className="flex items-center gap-3 px-4 py-3" data-ws-upcoming-row={m.key}>
            <Link {...(target as any)} className="flex min-w-0 flex-1 items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted">
                <Icon className="h-4 w-4 text-muted-foreground" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">
                  {m.name}
                  <span className="font-normal text-muted-foreground"> · {m.title}</span>
                </span>
                <span className="block truncate text-[12.5px] text-muted-foreground">
                  <span className={cn(m.status === "live" && "text-success")}>{m.status === "live" ? "Live now" : soonWords(m.at, now, { clock: clockOf, day: dayOf }, ends)}</span>
                  {bits.length ? ` · ${bits.join(" · ")}` : ""}
                  {m.forms.updates ? <span className="text-warning"> · new answers</span> : null}
                  {m.changes ? <span className="text-warning"> · {m.changes} new in the plan</span> : null}
                </span>
              </span>
            </Link>
            {joinable ? (
              <Button asChild size="sm" className="h-10 shrink-0 sm:h-9">
                <a href={m.joinUrl!} target="_blank" rel="noreferrer">
                  <Video className="mr-1 h-3.5 w-3.5" /> Join
                </a>
              </Button>
            ) : (
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
          </li>
        );
      })}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* Presentations                                                       */

function PresentationsTab({ items, onCreate, onBook }: { items: PresentationItem[]; onCreate: () => void; onBook: (p: PresentationItem) => void }) {
  if (!items.length)
    return (
      <EmptyState
        icon={<Presentation className="h-5 w-5 text-muted-foreground" />}
        title="No presentations yet"
        detail="Build the slides for a conversation before you book it, or open a booked meeting and edit its slides."
        action={
          <Button variant="outline" className="mt-1 h-10" onClick={onCreate}>
            Create presentation
          </Button>
        }
      />
    );
  return (
    <ul className={listClass} data-ws-presentations>
      {items.map((p) => (
        <li key={p.sessionId} className="px-4 py-3" data-ws-presentation={p.sessionId}>
          <div className="flex items-center gap-3">
            <Link to="/admin/meetings/$sessionId" params={{ sessionId: p.sessionId }} className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-semibold">
                {p.name}
                <span className="font-normal text-muted-foreground"> · {p.title}</span>
              </span>
              <span className="block truncate text-[12.5px] text-muted-foreground">
                {[
                  p.hasDeck && p.deckEditedAt ? `Slides edited ${shortDay(p.deckEditedAt)}` : "Plan ready",
                  p.at ? `Booked ${dayOf(new Date(p.at))}` : p.booked ? "Booked" : "Not booked",
                  p.forms.linked ? `${p.forms.answered} of ${p.forms.linked} answered` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
                {p.forms.updates ? <span className="text-warning"> · new answers</span> : null}
              </span>
            </Link>
            <div className="flex shrink-0 items-center gap-1.5">
              {!p.booked ? (
                <Button size="sm" variant="outline" className="h-10 sm:h-9" onClick={() => onBook(p)}>
                  Book
                </Button>
              ) : null}
              <Button asChild size="sm" variant="outline" className="h-10 sm:h-9">
                <Link to="/admin/meetings/$sessionId/deck" params={{ sessionId: p.sessionId }}>
                  Slides
                </Link>
              </Button>
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* History                                                             */

/**
 * What the older pages hang off: whose meetings, and the first page as it reads (its meetings and
 * where the next page starts). Only a change here starts the list over, never a background read
 * that comes back the same, so pages loaded with Show older meetings stay while the coach reads.
 */
export function historyResetKey(
  coach: string | null,
  first: { items: Array<{ key: string }>; nextCursor: string | null },
) {
  return [coach ?? "mine", first.nextCursor ?? "", first.items.map((i) => i.key).join(",")].join(
    "|",
  );
}

function HistoryTab({
  coach,
  needsLogging,
  first,
  onLog,
  onLogNew,
}: {
  coach: string | null;
  needsLogging: HistoryItem[];
  first: { items: HistoryItem[]; nextCursor: string | null };
  onLog: (h: HistoryItem) => void;
  onLogNew: () => void;
}) {
  const readMore = useServerFn(getMeetingsHistoryFn);
  const [more, setMore] = useState<HistoryItem[]>([]);
  const [cursor, setCursor] = useState<string | null>(first.nextCursor);
  const resetKey = historyResetKey(coach, first);
  // a first page that changed (or another coach's meetings) starts the list over
  useEffect(() => {
    setMore([]);
    setCursor(first.nextCursor);
  }, [resetKey, first.nextCursor]);
  const load = useSingleFlight(async () => {
    if (!cursor) return;
    try {
      const page = await readMore({ data: { coachUserId: coach, cursor } });
      setMore((m) => [...m, ...page.items.filter((x) => !m.some((y) => y.key === x.key))]);
      setCursor(page.nextCursor);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't load more");
    }
  });
  const items = useMemo(() => [...first.items, ...more], [first.items, more]);
  const navigate = useNavigate();
  return (
    <div className="space-y-4" data-ws-history>
      {needsLogging.length ? (
        <section className="space-y-2">
          <p className="text-[13px] font-medium text-warning">Needs logging</p>
          <ul className={listClass}>
            {needsLogging.map((h) => (
              <li key={h.key} className="flex items-center gap-3 px-4 py-2.5" data-ws-needs-log={h.key}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[15px] font-semibold">
                    {h.name}
                    <span className="font-normal text-muted-foreground"> · {h.title}</span>
                  </p>
                  <p className="text-[12.5px] text-muted-foreground">{pastWhen(h.at)} · nothing logged yet</p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-10 shrink-0 sm:h-9"
                  onClick={() => (h.ptSessionId || !h.sessionId ? onLog(h) : navigate({ to: "/admin/meetings/$sessionId", params: { sessionId: h.sessionId } }))}
                >
                  Log it
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {items.length ? (
        <section className="space-y-2">
          {needsLogging.length ? <p className="text-[13px] font-medium text-muted-foreground">Past meetings</p> : null}
          <ul className={listClass}>
            {items.map((h) => (
              <li key={h.key}>
                <Link to="/admin/meetings/$sessionId" params={{ sessionId: h.sessionId! }} className="flex items-center gap-3 px-4 py-2.5" data-ws-history-row={h.key}>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">
                      {h.name}
                      <span className="font-normal text-muted-foreground"> · {h.title}</span>
                    </span>
                    <span className="block truncate text-[12.5px] text-muted-foreground">
                      {[
                        pastWhen(h.at),
                        h.status === "cancelled" ? "Cancelled" : null,
                        h.analysis === "ready" ? "Read" : h.analysis === "queued" || h.analysis === "running" ? "Being read" : null,
                        h.hasTranscript ? "Transcript" : null,
                        h.recapSent ? "Recap sent" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
          {cursor ? (
            <Button variant="ghost" className="h-10 w-full" loading={load.pending} onClick={() => void load.run()}>
              Show older meetings
            </Button>
          ) : null}
        </section>
      ) : !needsLogging.length ? (
        <EmptyState
          icon={<History className="h-5 w-5 text-muted-foreground" />}
          title="No past meetings yet"
          detail="Finished meetings land here with what was decided. Log one you've already had so it's remembered."
          action={
            <Button variant="outline" className="mt-1 h-10" onClick={onLogNew}>
              Log past meeting
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
