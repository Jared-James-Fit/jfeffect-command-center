/**
 * The meeting command centre (coach only; Nov 25 2026): one page per meeting
 * in three stages, Prepare · Connect · Execute.
 *
 *  Prepare: the readiness strip (appointment, the client's prep, the coach's,
 *    what to clarify, how to join), answers that came in after the plan was
 *    made (Review), how they meet (Join · Call · Copy, Reschedule or cancel;
 *    Book this meeting when it isn't on the calendar yet), what changed since
 *    the coach last looked, the objective and the outcome, the presentation
 *    (Edit slides, Present, updates waiting), the forms linked to it (Calls &
 *    Meetings, Dec 2 2026), the plan the coach owns (talking points to edit,
 *    skip, reorder or add; each says what it rests on), Cleo's brief and the
 *    coach's private notes. One main action: Start meeting.
 *  Connect: Join or Call, Present and the script window (the presentation's
 *    own speaker notes when it has one), the timer, the recorder (with
 *    consent), the plan in meeting mode (mark addressed, what sounds
 *    covered), quick notes, decisions and commitments. One main action: End
 *    meeting.
 *  Execute: SessionAfter (what Cleo did, what still needs the coach, the
 *    outcome, recommendations with honest statuses, commitments, memories,
 *    the optional recap and the recording behind it).
 *
 * Everything autosaves; nothing reaches the client unless the coach sends it.
 */
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  CalendarClock,
  CalendarPlus,
  Check,
  ChevronDown,
  CircleDot,
  Copy,
  Link2,
  MapPin,
  MonitorPlay,
  Phone,
  Plus,
  RefreshCw,
  ScrollText,
  Send,
  Video,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PackageShareButton } from "@/components/sales/package-share-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState } from "@/components/loading";
import { CleoAvatar } from "@/components/summer/cleo-avatar";
import { GoalSummary } from "@/components/goals/goal-summary";
import { cn } from "@/lib/utils";
import { supabase } from "@/integrations/supabase/client";
import {
  commitmentFn,
  getSessionFn,
  queueBriefFn,
  sendSessionQuestionsFn,
  updateSessionFn,
} from "@/lib/coaching-sessions/sessions.functions";
import {
  applyAgendaOp,
  normalizeAgenda,
  type Agenda,
  type AgendaOp,
  type SectionKey,
} from "@/lib/coaching-sessions/prepare";
import { ANSWER_WORDS } from "@/lib/coaching-sessions/questionnaire";
import {
  buildPresenterScript,
  openScriptWindow,
  scriptInputFrom,
} from "@/lib/coaching-sessions/script";
import {
  canJoin,
  soonWords,
  STATE_WORDS,
  type AppointmentState,
  type ReadinessItem,
} from "@/lib/coaching-sessions/lifecycle";
import { coverageRead } from "@/lib/coaching-sessions/coverage";
import { assembleTranscript } from "@/lib/coaching-sessions/recording";
import { isCoachConsentMessage } from "@/lib/ai-consent/consent";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { getDeckFn, updateDeckFn } from "@/lib/coaching-sessions/deck.functions";
import { deckScript, type Deck } from "@/lib/coaching-sessions/deck";
import { markMeetingFormsSeenFn } from "@/lib/coaching-sessions/forms.functions";
import {
  newAnswersNotice,
  type MeetingAccess,
  type NewAnswers,
  type SessionForm,
} from "@/lib/coaching-sessions/connect";
import type { MeetingMethod } from "@/lib/coaching-sessions/methods";
import {
  SessionActionsSheet,
  type ActionSession,
} from "@/components/schedule/session-actions-sheet";
import { PlanEditor } from "./plan-editor";
import { PresenterScript } from "./presenter-script";
import { MeetingRecorder } from "./recorder";
import { SessionAfter } from "./session-after";
import { DeckSummaryCard, usePresentWindow } from "./deck-summary-card";
import { MeetingFormsCard, meetingFormsKey } from "./meeting-forms-card";
import { announceDeckChange, deckKey } from "./deck-state";
import { nextMeetingKey } from "./meeting-strip";
import { meetingsKey, meetingsWorkspaceKey, sessionKey } from "./keys";

// booking is a sheet of its own (its client picker, slots and form chooser): loaded when it opens
const BookMeetingSheet = lazyWithRetry(() =>
  import("./book-meeting-sheet").then((m) => ({ default: m.BookMeetingSheet })),
);

type Stage = "prepare" | "connect" | "execute";
const STAGE_WORDS: Record<Stage, string> = {
  prepare: "Prepare",
  connect: "Connect",
  execute: "Execute",
};

const TONE: Record<ReadinessItem["tone"], string> = {
  done: "text-success",
  waiting: "text-muted-foreground",
  attention: "text-warning",
  none: "text-muted-foreground",
};

const today = () => new Date().toLocaleDateString("en-CA");
const clockOf = (d: Date) => d.toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" });
const dayOf = (d: Date) => {
  const t = new Date();
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, t)) return "Today";
  const tm = new Date(t);
  tm.setDate(t.getDate() + 1);
  if (same(d, tm)) return "Tomorrow";
  return d.toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" });
};

export function MeetingCommandCentre({ sessionId }: { sessionId: string }) {
  const read = useServerFn(getSessionFn);
  // the plan is refreshed (and counted as reviewed) once on open; polls after that only pick up Cleo's work
  const first = useRef(true);
  const q = useQuery({
    queryKey: sessionKey(sessionId),
    queryFn: () => {
      const once = first.current;
      first.current = false;
      return read({ data: { sessionId, refresh: once, review: once } });
    },
    staleTime: 20_000,
    refetchInterval: (query) => {
      const d = query.state.data as any;
      const s = d?.session;
      if (!s) return false;
      const audio = ((d?.audio ?? []) as any[]).some(
        (p) => p.status === "uploaded" || p.status === "transcribing",
      );
      if (
        ["queued", "running"].includes(s.write_up_status) ||
        ["queued", "running"].includes(s.analysis_status) ||
        audio
      )
        return 5000;
      if (s.status === "live") return 15_000;
      if (s.questionnaire?.sent_at && !s.questionnaire?.submitted_at) return 30_000;
      // a form out with them: their answers show up (and the plan picks them up) without a reload
      const waiting = ((d?.forms ?? []) as SessionForm[]).some(
        (f) => f.kind === "sent" && (f.status === "not_started" || f.status === "partial"),
      );
      if (waiting && (s.status === "ready" || s.status === "preparing")) return 60_000;
      return false;
    },
  });
  if (q.isLoading)
    return (
      <div className="mx-auto max-w-3xl space-y-3 px-4 py-6">
        <Skeleton className="h-8 w-2/3" />
        <Skeleton className="h-16" />
        <Skeleton className="h-64" />
      </div>
    );
  if (q.error || !q.data)
    return (
      <div className="mx-auto max-w-3xl px-4 py-6">
        <ErrorState
          error={q.error}
          what="this meeting"
          onRetry={() => q.refetch()}
          retrying={q.isFetching}
        />
      </div>
    );
  return <CommandCentre data={q.data} />;
}

function CommandCentre({ data }: { data: any }) {
  const s = data.session;
  const clientId: string = s.client_id;
  const retro = s.format === "retrospective";
  const qc = useQueryClient();
  const update = useServerFn(updateSessionFn);
  const refresh = () => {
    qc.invalidateQueries({ queryKey: sessionKey(s.id) });
    qc.invalidateQueries({ queryKey: meetingsKey(clientId) });
    qc.invalidateQueries({ queryKey: ["meetings-board"] });
    qc.invalidateQueries({ queryKey: meetingsWorkspaceKey });
    qc.invalidateQueries({ queryKey: nextMeetingKey(clientId) });
    qc.invalidateQueries({ queryKey: deckKey(s.id) });
    qc.invalidateQueries({ queryKey: meetingFormsKey(s.id) });
  };
  const [stage, setStage] = useState<Stage>(() =>
    retro || s.status === "done" ? "execute" : s.status === "live" ? "connect" : "prepare",
  );
  const navigate = useNavigate();

  // the plan, edited optimistically and saved as ops (the server applies them to the plan on file)
  const [agenda, setAgenda] = useState<Agenda | null>(() => normalizeAgenda(s.agenda));
  const serverAgenda = useRef(s.agenda);
  // edits go to the server one at a time, in the order they were made; the
  // plan on screen isn't replaced by a refetch until every edit has landed
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [inFlight, setInFlight] = useState(0);
  useEffect(() => {
    if (inFlight > 0) return;
    if (s.agenda !== serverAgenda.current) {
      serverAgenda.current = s.agenda;
      setAgenda(normalizeAgenda(s.agenda));
    }
  }, [s.agenda, inFlight]);
  const pending = useRef(0);
  const saveOps = {
    isPending: inFlight > 0,
    mutate: (ops: AgendaOp[]) => {
      pending.current += 1;
      setInFlight(pending.current);
      queue.current = queue.current
        .then(() => update({ data: { sessionId: s.id, agendaOps: ops } }))
        .catch((e: any) => {
          toast.error(e?.message ?? "Couldn't save that");
          // what's on file wins: the next read puts it back on screen
          serverAgenda.current = null;
        })
        .finally(() => {
          pending.current -= 1;
          setInFlight(pending.current);
          if (pending.current === 0) qc.invalidateQueries({ queryKey: sessionKey(s.id) });
        });
    },
  };
  const onOps = (ops: AgendaOp[]) => {
    const now = new Date().toISOString();
    setAgenda((a) =>
      ops.reduce<Agenda | null>((acc, op) => (acc ? applyAgendaOp(acc, op, now) : acc), a),
    );
    saveOps.mutate(ops);
  };

  const setStatus = useMutation({
    mutationFn: (status: "ready" | "live" | "done") =>
      update({ data: { sessionId: s.id, status } }),
    onSuccess: (_r, status) => {
      refresh();
      setStage(status === "live" ? "connect" : status === "done" ? "execute" : "prepare");
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save that"),
  });

  const appt = data.appointment as null | {
    ptSessionId: string;
    title: string;
    startsAt: string | null;
    endsAt: string | null;
    location: string | null;
    meetLink: string | null;
    method: MeetingMethod | null;
    state: AppointmentState;
    status: string;
    pendingChange: {
      kind: "move" | "cancel";
      proposedDate: string | null;
      proposedStart: string | null;
      note: string | null;
    } | null;
  };
  const access = (data.access ?? null) as MeetingAccess | null;
  const when = appt?.startsAt
    ? soonWords(appt.startsAt, new Date(), { clock: clockOf, day: dayOf }, appt.endsAt)
    : null;
  const title =
    s.event?.title ||
    appt?.title ||
    (data.firstName ? `Meeting with ${data.firstName}` : "Meeting");

  // the shared screen in its own window, with the slides the coach prepared (stored first when they're
  // still the plan's); presenting starts the meeting and moves here to Connect, from any stage's Present
  const openPresent = usePresentWindow(s.id);
  const present = () =>
    openPresent({
      inTab: true,
      onOpen: () => {
        if (s.status === "ready" || s.status === "preparing") setStatus.mutate("live");
        else if (s.status === "live") setStage("connect");
      },
    });
  const script = () => {
    if (!openScriptWindow(s.id))
      toast.error(
        "Your browser blocked the script window. Allow pop-ups for jfeffect.com and try again.",
      );
  };

  return (
    <div
      className="mx-auto max-w-3xl space-y-4 px-4 pb-16 pt-3 md:px-6"
      data-meeting-command-centre
      data-stage={stage}
    >
      <header className="space-y-1">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h1 className="text-[20px] font-semibold leading-tight">{title}</h1>
            <p className="text-[13px] text-muted-foreground">
              {[
                <Link
                  key="c"
                  to="/admin/clients/$id"
                  params={{ id: clientId }}
                  search={{ tab: "meetings" } as any}
                  className="hover:underline"
                >
                  {data.clientName ?? data.firstName ?? "Client"}
                </Link>,
                when,
                retro ? "Added after" : s.format === "touch_base" ? "Touch-base" : null,
                agenda?.minutes ? `${agenda.minutes} min` : s.minutes ? `${s.minutes} min` : null,
              ]
                .filter(Boolean)
                .reduce<React.ReactNode[]>((acc, x, i) => (i ? [...acc, " · ", x] : [x]), [])}
            </p>
          </div>
          <PackageShareButton />
          {appt ? <StateChip state={appt.state} /> : null}
        </div>
        {appt?.pendingChange ? (
          <p
            className="rounded-lg bg-warning/10 px-3 py-2 text-[13px] text-warning"
            data-pending-change
          >
            {data.firstName ?? "They"} asked to{" "}
            {appt.pendingChange.kind === "cancel" ? "cancel" : "move it"}
            {appt.pendingChange.note ? `: “${appt.pendingChange.note}”` : "."} Answer it from Manage
            or their chat.
          </p>
        ) : null}
      </header>

      {!retro ? (
        <div
          className="grid grid-cols-3 rounded-lg bg-secondary p-1"
          role="tablist"
          aria-label="Meeting stage"
        >
          {(["prepare", "connect", "execute"] as const).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={stage === k}
              onClick={() => setStage(k)}
              className={cn(
                "h-9 rounded-md text-[14px]",
                stage === k ? "bg-background font-medium shadow-sm" : "text-muted-foreground",
              )}
              data-stage-tab={k}
            >
              {STAGE_WORDS[k]}
            </button>
          ))}
        </div>
      ) : null}

      {stage === "prepare" && !retro ? (
        <PrepareStage
          data={data}
          agenda={agenda}
          onOps={onOps}
          busy={saveOps.isPending}
          refresh={refresh}
          appt={appt}
          access={access}
          when={when}
          onStart={() => setStatus.mutate("live")}
          starting={setStatus.isPending}
          onScript={script}
          onPresent={present}
        />
      ) : null}
      {stage === "connect" && !retro ? (
        <ConnectStage
          data={data}
          agenda={agenda}
          onOps={onOps}
          busy={saveOps.isPending}
          refresh={refresh}
          appt={appt}
          access={access}
          onEnd={() => setStatus.mutate("done")}
          ending={setStatus.isPending}
          onPresent={present}
          onScript={script}
        />
      ) : null}
      {stage === "execute" || retro ? (
        <>
          {retro ? (
            <LiveNotes
              s={s}
              label="What was discussed"
              placeholder="Your notes or the meeting summary (or add the transcript below)"
            />
          ) : null}
          <SessionAfter
            data={data}
            clientId={clientId}
            today={today()}
            refresh={refresh}
            onOpenTab={(tab) =>
              navigate({
                to: "/admin/clients/$id",
                params: { id: clientId },
                search: { tab } as any,
              })
            }
          />
        </>
      ) : null}
    </div>
  );
}

function StateChip({ state }: { state: AppointmentState }) {
  const tone =
    state === "confirmed" || state === "completed"
      ? "bg-success/10 text-success"
      : state === "reschedule_requested" || state === "cancelled" || state === "no_show"
        ? "bg-warning/15 text-warning"
        : "bg-secondary text-foreground";
  return (
    <span
      className={cn("shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium", tone)}
      data-appointment-state={state}
    >
      {STATE_WORDS[state]}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* Prepare                                                             */

function PrepareStage({
  data,
  agenda,
  onOps,
  busy,
  refresh,
  appt,
  access,
  when,
  onStart,
  starting,
  onScript,
  onPresent,
}: {
  data: any;
  agenda: Agenda | null;
  onOps: (ops: AgendaOp[]) => void;
  busy: boolean;
  refresh: () => void;
  appt: any;
  access: MeetingAccess | null;
  when: string | null;
  onStart: () => void;
  starting: boolean;
  onScript: () => void;
  onPresent: () => Promise<unknown>;
}) {
  const s = data.session;
  const readiness = data.readiness as {
    ready: boolean;
    items: ReadinessItem[];
    headline: string;
  } | null;
  const [manage, setManage] = useState(false);
  const [booking, setBooking] = useState(false);
  const fresh = newAnswersNotice(data.forms as SessionForm[] | null, data.firstName, s.status);
  // what the coach opened stays on screen while they read it (reading clears the notice on the next fetch)
  const [reviewing, setReviewing] = useState<NewAnswers | null>(null);
  const notice = reviewing ?? fresh;
  const bookable = !appt && (s.status === "ready" || s.status === "preparing");
  useHashTarget({ book: bookable ? () => setBooking(true) : undefined });
  // the questions' preview comes with the first read only (a poll after it doesn't work it out again)
  const questions = useRef(data.questions);
  if (data.questions) questions.current = data.questions;
  return (
    <div className="space-y-4">
      {notice ? (
        <NewAnswersNotice
          notice={notice}
          sessionId={s.id}
          open={!!reviewing}
          onOpen={() => setReviewing(notice)}
          onDone={() => {
            setReviewing(null);
            refresh();
          }}
        />
      ) : null}

      {readiness ? (
        <section className="rounded-2xl border border-border px-3 py-2.5" data-readiness>
          <div className="flex items-center gap-2">
            <CircleDot
              className={cn("h-4 w-4", readiness.ready ? "text-success" : "text-muted-foreground")}
            />
            <p className="text-[14px] font-medium">{readiness.headline}</p>
          </div>
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 sm:grid-cols-3">
            {readiness.items.map((i) => (
              <div key={i.key} className="min-w-0" data-readiness-item={i.key}>
                <dt className="text-[11.5px] text-muted-foreground">{i.label}</dt>
                <dd className={cn("truncate text-[13px] font-medium", TONE[i.tone])}>{i.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button onClick={onStart} loading={starting} data-start-meeting>
          Start meeting
        </Button>
        {agenda ? (
          <Button variant="outline" onClick={onScript} data-open-script>
            <ScrollText className="mr-1.5 h-4 w-4" /> Script
          </Button>
        ) : null}
      </div>

      {appt && access ? (
        <MeetingAccessCard access={access} when={when} onManage={() => setManage(true)} />
      ) : bookable ? (
        <section
          className="flex flex-wrap items-center gap-3 rounded-2xl border border-border px-3 py-2.5"
          data-meeting-access="unbooked"
        >
          <CalendarPlus className="h-4 w-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <p className="text-[14px] font-medium">Not booked yet</p>
            <p className="text-[12.5px] text-muted-foreground">
              Book a time and the call keeps this plan, its slides and its forms.
            </p>
          </div>
          <Button variant="outline" className="h-10" onClick={() => setBooking(true)} data-book-this-meeting>
            Book this meeting
          </Button>
        </section>
      ) : null}

      <ChangesSinceReview changes={data.changesSinceReview ?? []} />

      {/* what they're working toward (the goal ledger): the targets this meeting can confirm or move */}
      <GoalSummary clientId={s.client_id} competitionId={s.competition_id ?? null} compact hideWhenEmpty />

      {agenda ? <Objective agenda={agenda} onOps={onOps} /> : null}
      {agenda ? <Clarify agenda={agenda} onOps={onOps} /> : null}

      {/* what goes on the shared screen: its slides, edited in their own editor */}
      <div id="slides" className="scroll-mt-20">
        <DeckSummaryCard sessionId={s.id} onPresent={onPresent} />
      </div>

      {/* what they're asked before the call: the meeting's own questions, then any form linked to it */}
      <div id="forms" className="scroll-mt-20 space-y-2">
        <PreMeetingQuestions data={{ ...data, questions: questions.current }} onChange={refresh} />
        <MeetingFormsCard sessionId={s.id} clientId={s.client_id} purpose={s.purpose ?? null} />
      </div>

      {agenda ? (
        <PlanEditor
          agenda={agenda}
          mode="prepare"
          reviewedBefore={data.reviewedBefore ?? null}
          onOps={onOps}
          busy={busy}
        />
      ) : (
        <p className="rounded-xl bg-muted px-3 py-3 text-[14px] text-muted-foreground">
          Preparing the plan…
        </p>
      )}

      {data.cleo ? <CleoBrief data={data} onChange={refresh} /> : null}
      <PrivateNotes s={s} />

      {appt ? (
        <ManageAppointment
          ptSessionId={appt.ptSessionId}
          clientName={data.clientName}
          open={manage}
          onOpenChange={(o) => {
            setManage(o);
            if (!o) refresh();
          }}
        />
      ) : null}
      {booking ? (
        <Suspense fallback={null}>
          <BookMeetingSheet
            open={booking}
            onOpenChange={setBooking}
            clientId={s.client_id}
            clientName={data.clientName ?? data.firstName ?? null}
            sessionId={s.id}
            suggestionId={s.suggestion_id ?? null}
            defaults={{
              minutes: agenda?.minutes ?? s.minutes ?? undefined,
              purpose: s.purpose ?? s.event?.title ?? undefined,
            }}
            onBooked={() => refresh()}
          />
        </Suspense>
      ) : null}
    </div>
  );
}

/**
 * Opens what a link to the meeting points at: #slides and #forms scroll to
 * their card (the client's Meetings tab and the meeting strip link to them),
 * #book opens booking when there's nothing booked yet.
 */
function useHashTarget(actions: { book?: () => void }) {
  const done = useRef(false);
  useEffect(() => {
    if (done.current || typeof window === "undefined") return;
    const target = window.location.hash.replace(/^#/, "");
    if (!target) return;
    done.current = true;
    if (target === "book") {
      actions.book?.();
      return;
    }
    if (target !== "slides" && target !== "forms") return;
    // after the cards have laid out (their data loads on its own)
    const t = setTimeout(
      () => document.getElementById(target)?.scrollIntoView({ behavior: "smooth", block: "start" }),
      250,
    );
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

/** Copy to the clipboard; resolves to whether it landed (an older browser gets the selection way). */
async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* falls through */
  }
  try {
    const box = document.createElement("textarea");
    box.value = text;
    box.setAttribute("readonly", "");
    box.style.position = "fixed";
    box.style.opacity = "0";
    document.body.appendChild(box);
    box.select();
    const ok = document.execCommand("copy");
    box.remove();
    return ok;
  } catch {
    return false;
  }
}

const METHOD_ICON: Record<MeetingMethod, typeof Video> = {
  meet: Video,
  custom: Link2,
  phone: Phone,
  in_person: MapPin,
};

/**
 * How they meet, one tap each: Join (a Meet or the coach's own link), Call
 * (when the coach dials), Copy (the link, the number, the place), and
 * Reschedule or cancel (the session sheet). Join is the main button only once
 * it's time (15 minutes before) and only where `primaryJoin` says so.
 */
function MeetingAccessCard({
  access,
  when,
  onManage,
  primaryJoin = false,
  compact = false,
}: {
  access: MeetingAccess;
  when?: string | null;
  onManage?: () => void;
  primaryJoin?: boolean;
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const Icon = access.method ? METHOD_ICON[access.method] : CalendarClock;
  const copy = useSingleFlight(async () => {
    if (!access.copy) return;
    const ok = await copyToClipboard(access.copy.value);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } else toast.error("Couldn't copy it. Select it and copy instead.");
  });
  const actions = (
    <div className="flex flex-wrap items-center gap-2">
      {access.joinUrl ? (
        <Button
          asChild
          variant={primaryJoin && access.joinable ? "default" : "outline"}
          className="h-10"
          data-join
        >
          <a href={access.joinUrl} target="_blank" rel="noreferrer">
            <Video className="mr-1.5 h-4 w-4" /> Join
          </a>
        </Button>
      ) : null}
      {access.telUrl ? (
        <Button asChild variant="outline" className="h-10" data-call>
          <a href={access.telUrl}>
            <Phone className="mr-1.5 h-4 w-4" /> Call
          </a>
        </Button>
      ) : null}
      {access.copy ? (
        <Button
          variant="ghost"
          className="h-10"
          onClick={() => void copy.run()}
          data-copy-access
          aria-label={access.copy.label}
        >
          {copied ? <Check className="mr-1.5 h-4 w-4 text-success" /> : <Copy className="mr-1.5 h-4 w-4" />}
          {copied ? "Copied" : access.copy.label}
        </Button>
      ) : null}
      {onManage ? (
        <Button variant="ghost" className="h-10" onClick={onManage} data-manage-appointment>
          <CalendarClock className="mr-1.5 h-4 w-4" /> Reschedule or cancel
        </Button>
      ) : null}
    </div>
  );
  if (compact)
    return (
      <div className="space-y-1.5" data-meeting-access={access.method ?? "unknown"}>
        {access.detail ? (
          <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
            <Icon className="h-4 w-4 shrink-0" />
            <span className="truncate">{access.detail}</span>
          </p>
        ) : null}
        {actions}
      </div>
    );
  return (
    <section
      className="space-y-2 rounded-2xl border border-border px-3 py-2.5"
      data-meeting-access={access.method ?? "unknown"}
    >
      <div className="flex items-center gap-2">
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-medium">{access.label}</p>
          {access.detail || when ? (
            <p className="truncate text-[12.5px] text-muted-foreground">
              {[when, access.detail].filter(Boolean).join(" · ")}
            </p>
          ) : null}
        </div>
      </div>
      {actions}
    </section>
  );
}

/**
 * Answers that came in after the plan was made, pinned at the top until the
 * coach reads them. Review opens them here (and counts them as read); the
 * plan and the slides pick them up on their own, the coach's edits kept.
 */
function NewAnswersNotice({
  notice,
  sessionId,
  open,
  onOpen,
  onDone,
}: {
  notice: NewAnswers;
  sessionId: string;
  open: boolean;
  onOpen: () => void;
  onDone: () => void;
}) {
  const seen = useServerFn(markMeetingFormsSeenFn);
  const review = useSingleFlight(async () => {
    onOpen();
    try {
      await seen({ data: { sessionId } });
    } catch {
      /* they stay marked new: the forms card shows them again next time */
    }
  });
  return (
    <section
      className="rounded-2xl border border-warning/40 bg-warning/5 px-3 py-2.5"
      data-new-answers-notice
    >
      <div className="flex items-start gap-2">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-warning" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-medium">{notice.headline}</p>
          <p className="text-[12.5px] text-muted-foreground">
            {notice.titles.join(", ")}
            {notice.latestAt ? ` · ${shortWhen(notice.latestAt)}` : ""}. Answered after your plan was
            made: the plan and slides pick them up, and your edits stay.
          </p>
        </div>
        {open ? (
          <Button variant="ghost" className="h-10 shrink-0" onClick={onDone}>
            Done
          </Button>
        ) : (
          <Button
            variant="outline"
            className="h-10 shrink-0"
            onClick={() => void review.run()}
            loading={review.pending}
            data-review-new-answers
          >
            Review
          </Button>
        )}
      </div>
      {open ? (
        <div className="mt-2 space-y-3 border-t border-warning/30 pt-2" data-new-answers>
          {notice.forms.map((f) => (
            <div key={f.linkId}>
              <p className="text-[13px] font-medium">{f.title}</p>
              {f.answers.length ? (
                <dl className="mt-1 space-y-1.5">
                  {f.answers.map((a) => (
                    <div key={a.id}>
                      <dt className="text-[12px] text-muted-foreground">{a.label}</dt>
                      <dd className="whitespace-pre-wrap break-words text-[14px] leading-snug">{a.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="text-[13px] text-muted-foreground">Sent with nothing filled in.</p>
              )}
            </div>
          ))}
          <p className="text-[12px] text-muted-foreground">
            Only you see these. Nothing goes on the shared screen unless you add it.
          </p>
        </div>
      ) : null}
    </section>
  );
}

const shortWhen = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${dayOf(d)} at ${clockOf(d)}`;
};

function ChangesSinceReview({ changes }: { changes: Array<{ at: string; text: string }> }) {
  const [open, setOpen] = useState(false);
  if (!changes.length) return null;
  return (
    <section className="rounded-xl border border-border" data-changes-since-review>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left"
        aria-expanded={open}
      >
        <span className="h-2 w-2 rounded-full bg-warning" />
        <span className="text-[14px] font-medium">{changes.length} new since you last looked</span>
        <ChevronDown
          className={cn(
            "ml-auto h-4 w-4 text-muted-foreground transition-transform",
            !open && "-rotate-90",
          )}
        />
      </button>
      {open ? (
        <ul className="space-y-1 border-t border-border px-3 py-2">
          {changes.map((c, i) => (
            <li key={i} className="text-[13.5px]">
              {c.text}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function Objective({ agenda, onOps }: { agenda: Agenda; onOps: (ops: AgendaOp[]) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(agenda.objective);
  useEffect(() => setText(agenda.objective), [agenda.objective]);
  return (
    <section className="space-y-1" data-objective>
      <div className="flex items-baseline gap-2">
        <p className="text-[12px] font-medium text-muted-foreground">
          Objective{agenda.objectivePrivate ? " · private" : ""}
        </p>
        {!editing ? (
          <button
            type="button"
            className="text-[12px] text-muted-foreground hover:underline"
            onClick={() => setEditing(true)}
          >
            Edit
          </button>
        ) : null}
      </div>
      {editing ? (
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim().length >= 3) onOps([{ op: "objective", text: text.trim() }]);
            setEditing(false);
          }}
        >
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="h-10 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-[16px] sm:text-[15px]"
          />
          <Button type="submit" size="sm" className="h-10">
            Save
          </Button>
        </form>
      ) : (
        <p className="text-[16px] font-medium leading-snug">{agenda.objective}</p>
      )}
      {agenda.outcome ? (
        <p className="text-[13.5px] text-muted-foreground">Outcome: {agenda.outcome}</p>
      ) : null}
    </section>
  );
}

function Clarify({ agenda, onOps }: { agenda: Agenda; onOps: (ops: AgendaOp[]) => void }) {
  const open = (agenda.clarify ?? []).filter((c) => (c.status ?? "open") === "open");
  if (!open.length) return null;
  return (
    <section className="rounded-xl border border-warning/40 bg-warning/5 px-3 py-2.5" data-clarify>
      <p className="text-[13px] font-medium text-warning">To clarify before you build on it</p>
      <ul className="mt-1.5 space-y-1.5">
        {open.map((c) => (
          <li key={c.id} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-[14px] leading-snug">{c.text}</p>
              {c.say ? <p className="text-[12.5px] text-muted-foreground">Ask: {c.say}</p> : null}
            </div>
            <button
              type="button"
              className="h-7 shrink-0 rounded-md border border-border px-2 text-[12px]"
              onClick={() => onOps([{ op: "status", id: c.id, status: "addressed" }])}
            >
              Settled
            </button>
            <button
              type="button"
              aria-label="Not needed"
              className="h-7 shrink-0 px-1 text-muted-foreground"
              onClick={() => onOps([{ op: "status", id: c.id, status: "skipped" }])}
            >
              <X className="h-4 w-4" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function useAutosave(save: (v: string) => Promise<unknown>) {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<string | null>(null);
  const flush = async () => {
    if (pending.current == null) return;
    const v = pending.current;
    pending.current = null;
    try {
      await save(v);
      setState("saved");
    } catch {
      setState("error");
    }
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      void flush();
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  return {
    state,
    change: (v: string) => {
      pending.current = v;
      setState("saving");
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 700);
    },
  };
}

function SaveState({ state }: { state: "idle" | "saving" | "saved" | "error" }) {
  return (
    <span
      className={cn(
        "text-[12px]",
        state === "error" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {state === "saving"
        ? "Saving…"
        : state === "saved"
          ? "Saved"
          : state === "error"
            ? "Not saved, keep typing to retry"
            : "Private"}
    </span>
  );
}

function PrivateNotes({ s }: { s: any }) {
  const update = useServerFn(updateSessionFn);
  const [notes, setNotes] = useState<string>(s.coach_notes ?? "");
  const auto = useAutosave((v) => update({ data: { sessionId: s.id, coachNotes: v || null } }));
  return (
    <section className="space-y-1.5" data-private-notes>
      <div className="flex items-baseline justify-between">
        <h3 className="text-[15px] font-semibold">Your notes</h3>
        <SaveState state={auto.state} />
      </div>
      <Textarea
        rows={3}
        value={notes}
        onChange={(e) => {
          setNotes(e.target.value);
          auto.change(e.target.value);
        }}
        placeholder="Only you see these. Cleo takes them into account."
      />
    </section>
  );
}

function LiveNotes({ s, label, placeholder }: { s: any; label: string; placeholder: string }) {
  const update = useServerFn(updateSessionFn);
  const [notes, setNotes] = useState<string>(s.live?.notes ?? "");
  const auto = useAutosave((v) => update({ data: { sessionId: s.id, live: { notes: v } } }));
  return (
    <section className="space-y-1.5" data-live-notes>
      <div className="flex items-baseline justify-between">
        <h3 className="text-[15px] font-semibold">{label}</h3>
        <SaveState state={auto.state} />
      </div>
      <Textarea
        rows={5}
        value={notes}
        onChange={(e) => {
          setNotes(e.target.value);
          auto.change(e.target.value);
        }}
        placeholder={placeholder}
      />
    </section>
  );
}

/**
 * The meeting's own questions before they're sent: what they'd ask (only
 * what this meeting is missing) and Send now. Once sent they're one of the
 * meeting's forms (the forms card under this, with their answers), and with
 * nothing worth asking there's nothing here (the readiness strip says so).
 */
function PreMeetingQuestions({ data, onChange }: { data: any; onChange: () => void }) {
  const s = data.session;
  const send = useServerFn(sendSessionQuestionsFn);
  const go = useMutation({
    mutationFn: () => send({ data: { sessionId: s.id } }),
    onSuccess: (r) => {
      toast.success(r.already ? "Already sent" : "Sent in their chat");
      onChange();
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't send them"),
  });
  const q = s.questionnaire;
  const preview = data.questions as null | {
    keys: string[];
    minutes: number;
    reasons: string[];
    labels?: Record<string, string>;
    useful?: boolean;
  };
  const [open, setOpen] = useState(false);
  if (q?.sent_at || !preview?.useful || !preview.keys.length) return null;
  const label = (k: string) =>
    preview.labels?.[k] ?? ANSWER_WORDS[k as keyof typeof ANSWER_WORDS] ?? k;
  return (
    <section className="rounded-xl border border-border" data-precall>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex min-h-10 w-full items-center gap-2 px-3 py-2.5 text-left"
        aria-expanded={open}
      >
        <span className="text-[14px] font-medium">Questions before the call</span>
        <span className="truncate text-[13px] text-muted-foreground">
          {preview.keys.length} could help · not sent
        </span>
        <ChevronDown
          className={cn(
            "ml-auto h-4 w-4 shrink-0 text-muted-foreground transition-transform",
            !open && "-rotate-90",
          )}
        />
      </button>
      {open ? (
        <div className="space-y-2 border-t border-border px-3 py-2.5">
          <ul className="space-y-1 text-[14px]">
            {preview.keys.map((k) => (
              <li key={k}>{label(k)}</li>
            ))}
          </ul>
          {preview.reasons.length ? (
            <p className="text-[12.5px] text-muted-foreground">{preview.reasons.join(". ")}.</p>
          ) : null}
          <p className="text-[12.5px] text-muted-foreground">
            About {preview.minutes} min for them. They go by themselves with the confirmation a day
            before when they'd help; send them now if you'd rather.
          </p>
          {data.hasApp ? (
            <Button
              size="sm"
              variant="outline"
              className="h-10"
              onClick={() => go.mutate()}
              loading={go.isPending}
              data-send-questions
            >
              <Send className="mr-1.5 h-4 w-4" /> Send now
            </Button>
          ) : (
            <p className="text-[13px] text-muted-foreground">
              They don't have the app yet, so ask on the call if you need to.
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}

function CleoBrief({ data, onChange }: { data: any; onChange: () => void }) {
  const s = data.session;
  const again = useServerFn(queueBriefFn);
  const go = useMutation({
    mutationFn: () => again({ data: { sessionId: s.id } }),
    onSuccess: onChange,
    onError: (e: any) => toast.error(e?.message ?? "Couldn't start it"),
  });
  const b = s.write_up;
  const working = s.write_up_status === "queued" || s.write_up_status === "running";
  const [open, setOpen] = useState(false);
  return (
    <section className="rounded-xl border border-border" data-cleo-brief>
      <div className="flex items-center gap-2 px-3 py-2.5">
        <CleoAvatar className="h-6 w-6 shrink-0" />
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="min-w-0 flex-1 text-left"
          aria-expanded={open}
        >
          <span className="text-[14px] font-medium">Cleo's brief</span>{" "}
          <span className="text-[13px] text-muted-foreground">
            {working
              ? "· refining the plan…"
              : s.write_up_status === "failed"
                ? "· couldn't write it"
                : b?.summary
                  ? ""
                  : "· not written yet"}
          </span>
        </button>
        {!working ? (
          <button
            type="button"
            onClick={() => go.mutate()}
            className="flex items-center gap-1 text-[12px] text-muted-foreground"
            aria-label="Write the brief again"
          >
            <RefreshCw className="h-3 w-3" /> {b ? "Again" : "Write"}
          </button>
        ) : null}
      </div>
      {b?.summary && !open ? (
        <p className="line-clamp-2 px-3 pb-2.5 text-[13.5px] text-muted-foreground">{b.summary}</p>
      ) : null}
      {open ? (
        <div className="space-y-2 border-t border-border px-3 py-2.5">
          {s.write_up_status === "failed" ? (
            <p
              className={cn(
                "text-[13.5px]",
                isCoachConsentMessage(b?.error) ? "text-muted-foreground" : "text-destructive",
              )}
            >
              {b?.error ?? "Cleo couldn't write it this time."}
            </p>
          ) : null}
          {b?.summary ? <p className="text-[14.5px] leading-relaxed">{b.summary}</p> : null}
          {b?.focus?.length ? (
            <ol className="list-decimal space-y-1 pl-5 text-[14px]">
              {b.focus.map((f: any) => (
                <li key={f.text}>{f.text}</li>
              ))}
            </ol>
          ) : null}
          {b?.questions?.length ? (
            <div>
              <p className="text-[12.5px] font-medium text-muted-foreground">
                Only if it's still unclear
              </p>
              <ul className="mt-1 space-y-1">
                {b.questions.map((q: any) => (
                  <li key={q.text} className="text-[14px]">
                    {q.text}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {b?.listenFor?.length ? (
            <p className="text-[13px] text-muted-foreground">
              Listen for: {b.listenFor.join(" · ")}
            </p>
          ) : null}
          {b?.avoid?.length ? (
            <p className="text-[13px] text-muted-foreground">Skip: {b.avoid.join(" · ")}</p>
          ) : null}
          <p className="text-[11.5px] text-muted-foreground">
            Organized from what's on file; it adds nothing new. Its phrasing is in the plan's
            script.
          </p>
        </div>
      ) : null}
    </section>
  );
}

type PtRow = ActionSession;
function ManageAppointment({
  ptSessionId,
  clientName,
  open,
  onOpenChange,
}: {
  ptSessionId: string;
  clientName: string | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const q = useQuery({
    queryKey: ["meeting-pt-session", ptSessionId],
    enabled: open,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("pt_sessions")
        .select(
          "id, client_id, title, session_type, session_date, start_time, end_time, timezone, location, status, uses_credit, google_event_id",
        )
        .eq("id", ptSessionId)
        .maybeSingle();
      if (error) throw error;
      return (data as PtRow | null) ?? null;
    },
  });
  return (
    <SessionActionsSheet
      session={open ? (q.data ?? null) : null}
      clientName={clientName}
      open={open && !!q.data}
      onOpenChange={onOpenChange}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Connect                                                             */

function ConnectStage({
  data,
  agenda,
  onOps,
  busy,
  refresh,
  appt,
  access,
  onEnd,
  ending,
  onPresent,
  onScript,
}: {
  data: any;
  agenda: Agenda | null;
  onOps: (ops: AgendaOp[]) => void;
  busy: boolean;
  refresh: () => void;
  appt: any;
  access: MeetingAccess | null;
  onEnd: () => void;
  ending: boolean;
  onPresent: () => void;
  onScript: () => void;
}) {
  const s = data.session;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const startedAt = useMemo(
    () => Date.parse(s.live?.started_at ?? s.updated_at ?? "") || null,
    [s.live?.started_at, s.updated_at],
  );
  const elapsed = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  const joinable =
    !!appt && canJoin(appt.startsAt, appt.endsAt, new Date(now), access?.joinUrl ?? appt.meetLink);

  // the presentation's own script when it has one (its speaker notes, the same in every window), else the plan's
  const qc = useQueryClient();
  const readDeck = useServerFn(getDeckFn);
  const dq = useQuery({
    queryKey: deckKey(s.id),
    queryFn: () => readDeck({ data: { sessionId: s.id } }),
    staleTime: 60_000,
  });
  const stored = !!dq.data?.stored && !!dq.data?.deck;
  const slides = useMemo(
    () =>
      stored
        ? deckScript(dq.data!.deck as Deck)
        : buildPresenterScript(scriptInputFrom({ ...data, session: { ...s, agenda } })),
    [stored, dq.data, data, s, agenda],
  );
  // speaker notes are saved one at a time, in order (the script window and the editor write the same deck)
  const saveDeck = useServerFn(updateDeckFn);
  const notesQueue = useRef<Promise<unknown>>(Promise.resolve());
  const onNotes = (slideId: string, notes: string) => {
    qc.setQueryData(deckKey(s.id), (d: any) =>
      d?.deck
        ? {
            ...d,
            deck: {
              ...d.deck,
              slides: d.deck.slides.map((x: any) =>
                x.id === slideId
                  ? { ...x, notes, edited: [...new Set([...(x.edited ?? []), "notes"])] }
                  : x,
              ),
            },
          }
        : d,
    );
    notesQueue.current = notesQueue.current
      .then(() => saveDeck({ data: { sessionId: s.id, ops: [{ op: "notes", id: slideId, notes }] } }))
      // the script window reads the deck again (only that a change happened crosses the channel)
      .then(() => announceDeckChange(s.id))
      .catch((e: any) => {
        toast.error(e?.message ?? "Couldn't save your notes");
        void qc.invalidateQueries({ queryKey: deckKey(s.id) });
      });
  };
  const [slide, setSlide] = useState(0);
  const current = (
    slides[slide]?.key && slides[slide]!.key !== "title" ? slides[slide]!.key : null
  ) as SectionKey | null;

  // what sounds covered so far, from the transcribed parts of a consented recording
  const parts = useMemo(() => (data.audio ?? []) as any[], [data.audio]);
  const transcript = useMemo(
    () =>
      assembleTranscript(
        parts.filter((p) => p.status === "done"),
        s.recording?.speakers ?? {},
        s.recording?.participants ?? [],
      ),
    [parts, s.recording],
  );
  const cover = useMemo(
    () => coverageRead(agenda, transcript, elapsed / 60),
    [agenda, transcript, elapsed],
  );
  const covered = useMemo(() => new Set(cover.covered), [cover.covered]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" className="h-10" onClick={onPresent} data-present>
          <MonitorPlay className="mr-1.5 h-4 w-4" /> Present
        </Button>
        {agenda || stored ? (
          <Button variant="outline" className="h-10" onClick={onScript} data-open-script>
            <ScrollText className="mr-1.5 h-4 w-4" /> Script
          </Button>
        ) : null}
        <Button asChild variant="ghost" className="h-10">
          <Link to="/admin/meetings/$sessionId/deck" params={{ sessionId: s.id }} data-edit-slides>
            Slides
          </Link>
        </Button>
        <span className="ml-auto tabular-nums text-[14px] text-muted-foreground" data-meeting-timer>
          {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")}
          {agenda?.minutes ? ` / ${agenda.minutes} min` : ""}
        </span>
      </div>
      {access ? (
        <MeetingAccessCard access={{ ...access, joinable }} primaryJoin compact />
      ) : null}

      <MeetingRecorder data={data} onChange={refresh} />

      {cover.overlooked.length ? (
        <section className="rounded-xl border border-border px-3 py-2" data-overlooked>
          <p className="text-[12.5px] text-muted-foreground">Not heard yet</p>
          <ul className="mt-1 space-y-1">
            {cover.overlooked.map((o) => (
              <li key={o.id} className="flex items-start gap-2 text-[13.5px]">
                <span className="min-w-0 flex-1">{o.text}</span>
                <button
                  type="button"
                  className="text-[12px] text-muted-foreground hover:underline"
                  onClick={() => onOps([{ op: "status", id: o.id, status: "addressed" }])}
                >
                  Covered
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {slides.length && !dq.isLoading ? (
        <PresenterScript
          sessionId={s.id}
          slides={slides}
          onSlide={setSlide}
          onNotes={stored ? onNotes : undefined}
        />
      ) : null}

      {agenda ? (
        <PlanEditor
          agenda={agenda}
          mode="meeting"
          reviewedBefore={data.reviewedBefore ?? null}
          onOps={onOps}
          busy={busy}
          current={current}
          covered={covered}
        />
      ) : null}

      <LiveNotes s={s} label="Notes" placeholder="Quick notes as you talk" />
      <Decisions s={s} onChange={refresh} />
      <QuickCommitments
        sessionId={s.id}
        items={(data.commitments as any[]).filter(
          (c) => c.session_id === s.id && c.confirmed !== false,
        )}
        onChange={refresh}
      />

      <Button
        variant="outline"
        className="w-full"
        onClick={onEnd}
        loading={ending}
        data-end-meeting
      >
        <Check className="mr-1.5 h-4 w-4" /> End meeting
      </Button>
    </div>
  );
}

function Decisions({ s, onChange }: { s: any; onChange: () => void }) {
  const update = useServerFn(updateSessionFn);
  const [list, setList] = useState<string[]>(s.live?.decisions ?? []);
  const [text, setText] = useState("");
  const save = useMutation({
    mutationFn: (next: string[]) =>
      update({ data: { sessionId: s.id, live: { decisions: next } } }),
    onSuccess: onChange,
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save"),
  });
  const set = (next: string[]) => {
    setList(next);
    save.mutate(next);
  };
  return (
    <section className="space-y-1.5" data-session-decisions>
      <h3 className="text-[15px] font-semibold">Decided</h3>
      {list.length ? (
        <ul className="space-y-1">
          {list.map((d, i) => (
            <li key={`${d}-${i}`} className="flex items-start gap-2 text-[14px]">
              <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
              <span className="flex-1">{d}</span>
              <button
                type="button"
                aria-label="Remove"
                className="text-muted-foreground"
                onClick={() => set(list.filter((_, n) => n !== i))}
              >
                <X className="h-4 w-4" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          set([...list, text.trim()]);
          setText("");
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add a decision"
          className="h-10 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-[16px] sm:text-[14px]"
        />
        <Button type="submit" variant="outline" size="sm" className="h-10" aria-label="Add">
          <Plus className="h-4 w-4" />
        </Button>
      </form>
    </section>
  );
}

function QuickCommitments({
  sessionId,
  items,
  onChange,
}: {
  sessionId: string;
  items: any[];
  onChange: () => void;
}) {
  const save = useServerFn(commitmentFn);
  const [owner, setOwner] = useState<"athlete" | "coach">("athlete");
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: () => save({ data: { sessionId, owner, text: text.trim() } }),
    onSuccess: () => {
      setText("");
      onChange();
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't add it"),
  });
  return (
    <section className="space-y-1.5" data-session-commitments>
      <h3 className="text-[15px] font-semibold">Who does what</h3>
      {items.length ? (
        <ul className="space-y-1">
          {items.map((c) => (
            <li key={c.id} className="text-[14px]">
              <span className="text-muted-foreground">
                {c.owner === "athlete" ? "Them: " : "You: "}
              </span>
              {c.text}
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim().length >= 2) add.mutate();
        }}
      >
        <button
          type="button"
          onClick={() => setOwner(owner === "athlete" ? "coach" : "athlete")}
          className="h-10 shrink-0 rounded-lg border border-border px-3 text-[14px]"
        >
          {owner === "athlete" ? "Them" : "You"}
        </button>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add a commitment"
          className="h-10 min-w-0 flex-1 rounded-lg border border-input bg-background px-3 text-[16px] sm:text-[14px]"
        />
        <Button
          type="submit"
          variant="outline"
          size="sm"
          className="h-10"
          loading={add.isPending}
          aria-label="Add"
        >
          <Plus className="h-4 w-4" />
        </Button>
      </form>
    </section>
  );
}
