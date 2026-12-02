/**
 * Log a past meeting (Calls & Meetings, Dec 2 2026): a conversation that
 * already happened, with when, how long, how (video, phone, in person), the
 * booked call it was when there was one (that call's own meeting is marked
 * done, never a second one), what it was about, and the coach's notes or a
 * transcript for Cleo to read. Then it opens in the meeting's command centre,
 * where Cleo's read, decisions and follow-ups land.
 */
import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Phone, Users, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useCleoAccess } from "@/hooks/use-cleo-access";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { cn } from "@/lib/utils";
import {
  analyseNotesFn,
  getSessionFn,
  importTranscriptFn,
  prepareSessionFn,
  updateSessionFn,
} from "@/lib/coaching-sessions/sessions.functions";
import { MEETING_PURPOSES, type MeetingPurpose } from "@/lib/coaching-sessions/meeting-forms";
import { ClientPicker, Field, chipClass, eventLine, newKey, useMeetingOptions, type StaffClient } from "./create-presentation-sheet";
import { meetingOptionsKey, meetingsKey, meetingsWorkspaceKey } from "./keys";

type Method = "meet" | "phone" | "in_person";
const METHODS: Array<{ key: Method; label: string; icon: typeof Video }> = [
  { key: "meet", label: "Video", icon: Video },
  { key: "phone", label: "Phone", icon: Phone },
  { key: "in_person", label: "In person", icon: Users },
];
const LENGTHS = [10, 15, 20, 30, 45, 60] as const;
const RETAIN = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "A year" },
] as const;

const pad = (n: number) => String(n).padStart(2, "0");
const localDate = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const callWhen = (iso: string) =>
  new Date(iso).toLocaleString("en-CA", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** What a log is saved as. */
export type LogRequest = {
  /** the booking it was opened on, while that call isn't known yet: nothing can be saved */
  waiting: boolean;
  /** the booking it was opened on, logged with no time of its own (its call isn't in the list) */
  bookingOnly: boolean;
  ptSessionId: string | null;
  scheduledAt: string | null;
  minutes: number | null;
  method: Method | null;
  /** when it happened, as far as the sheet knows (none for the booking alone: the server uses its time) */
  when: string | null;
};

/**
 * A booked call picked from the list goes at its own time and length. The booking the sheet was
 * opened on ("Log it" in the workspace) is still linked while that call isn't in the list (it's
 * loading, the list couldn't load, or it's older than the list's 15): nothing is sent until the list
 * has loaded, then it goes with no time, length or method of its own, so the server links that
 * booking (its own meeting marked done, never a second one) and takes the booking's time. Anything
 * else is the coach's own when, length and how.
 */
export function logRequest(x: {
  initialCall: string | null;
  callId: string | null;
  call: { id: string; startsAt: string; minutes: number | null } | null;
  loading: boolean;
  typedWhen: string | null;
  minutes: number;
  method: Method;
}): LogRequest {
  if (x.call)
    return {
      waiting: false,
      bookingOnly: false,
      ptSessionId: x.call.id,
      scheduledAt: x.call.startsAt,
      minutes: x.call.minutes ?? x.minutes,
      method: null,
      when: x.call.startsAt,
    };
  if (x.initialCall && x.callId === x.initialCall)
    return {
      waiting: x.loading,
      bookingOnly: true,
      ptSessionId: x.initialCall,
      scheduledAt: null,
      minutes: null,
      method: null,
      when: null,
    };
  return {
    waiting: false,
    bookingOnly: false,
    ptSessionId: null,
    scheduledAt: x.typedWhen,
    minutes: x.minutes,
    method: x.method,
    when: x.typedWhen,
  };
}

/** Whether Log meeting can be tapped: a client, the call known (or the booking alone), never in the future. */
export function logReady(x: {
  hasClient: boolean;
  req: LogRequest;
  alreadyLogged: boolean;
  transcriptOk: boolean;
  now?: number;
}) {
  const now = x.now ?? Date.now();
  const future = !!x.req.when && Date.parse(x.req.when) > now + 60 * 60_000;
  const timed = x.req.bookingOnly || (!!x.req.when && !future);
  return x.hasClient && !x.req.waiting && timed && !x.alreadyLogged && x.transcriptOk;
}

/** The coach's words go after what the meeting already holds, never over it, and never twice (a retry). */
export function joinNotes(before: string, said: string) {
  const b = before.trim();
  const s = said.trim();
  if (!s) return b.slice(0, 8000);
  if (!b) return s.slice(0, 8000);
  if (b === s || b.endsWith(`\n\n${s}`)) return b.slice(0, 8000);
  return `${b}\n\n${s}`.slice(0, 8000);
}

export function LogMeetingSheet({
  open,
  onOpenChange,
  clientId,
  clientName,
  ptSessionId,
  onLogged,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId?: string | null;
  clientName?: string | null;
  /** a past booked call to log (the workspace's "needs logging") */
  ptSessionId?: string | null;
  /** instead of opening the meeting */
  onLogged?: (sessionId: string) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" swipeToClose className="max-h-[92svh] overflow-y-auto rounded-t-2xl sm:mx-auto sm:max-w-xl">
        {open ? (
          <LogBody
            fixedClient={clientId ? { id: clientId, name: clientName?.trim() || "This client", tier: null } : null}
            initialCall={ptSessionId ?? null}
            onDone={(id) => {
              onOpenChange(false);
              onLogged?.(id);
            }}
            navigateAfter={!onLogged}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function LogBody({
  fixedClient,
  initialCall,
  onDone,
  navigateAfter,
}: {
  fixedClient: StaffClient | null;
  initialCall: string | null;
  onDone: (id: string) => void;
  navigateAfter: boolean;
}) {
  const prepare = useServerFn(prepareSessionFn);
  const update = useServerFn(updateSessionFn);
  const readSession = useServerFn(getSessionFn);
  const importTranscript = useServerFn(importTranscriptFn);
  const analyse = useServerFn(analyseNotesFn);
  const cleo = useCleoAccess();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [client, setClient] = useState<StaffClient | null>(fixedClient);
  const options = useMeetingOptions(client?.id);
  const pastCalls = (options.data?.pastCalls ?? []).filter((p) => p.past);
  const [callId, setCallId] = useState<string | null>(initialCall);
  const call = pastCalls.find((p) => p.id === callId) ?? null;
  const start = useMemo(() => {
    const d = new Date(Date.now() - 30 * 60_000);
    d.setMinutes(Math.floor(d.getMinutes() / 15) * 15, 0, 0);
    return d;
  }, []);
  const [date, setDate] = useState(localDate(start));
  const [time, setTime] = useState(localTime(start));
  const [minutes, setMinutes] = useState<number>(30);
  const [method, setMethod] = useState<Method>("meet");
  const [eventKey, setEventKey] = useState<string | null>(null);
  const [purpose, setPurpose] = useState<MeetingPurpose>("progress_review");
  const [notes, setNotes] = useState("");
  const [mode, setMode] = useState<"notes" | "transcript">("notes");
  const [transcript, setTranscript] = useState("");
  const [source, setSource] = useState<"otter" | "other">("otter");
  const [consent, setConsent] = useState(false);
  const [retain, setRetain] = useState<30 | 90 | 365>(90);
  const [readNotes, setReadNotes] = useState(true);
  const key = useMemo(newKey, []);

  const events = (options.data?.events ?? []).filter((e) => e.daysOut == null || e.daysOut >= -30);
  const event = events.find((e) => e.key === eventKey) ?? null;
  const purposeLabel = MEETING_PURPOSES.find((p) => p.key === purpose)?.label ?? "General";
  const typedWhen = (() => {
    const d = new Date(`${date}T${time || "12:00"}:00`);
    return Number.isFinite(d.getTime()) ? d.toISOString() : null;
  })();
  const req = logRequest({
    initialCall,
    callId,
    call,
    loading: options.isLoading,
    typedWhen,
    minutes,
    method,
  });
  const when = req.when;
  const future = !!when && Date.parse(when) > Date.now() + 60 * 60_000;
  const alreadyLogged = call?.meeting?.status === "done" ? call.meeting : null;
  const transcriptOk = mode !== "transcript" || (transcript.trim().length >= 40 && consent);
  const ready = logReady({
    hasClient: !!client,
    req,
    alreadyLogged: !!alreadyLogged,
    transcriptOk,
  });

  const pickCall = (id: string | null) => {
    setCallId(id);
    const p = pastCalls.find((x) => x.id === id);
    if (p?.minutes) setMinutes(LENGTHS.reduce((best, m) => (Math.abs(m - p.minutes!) < Math.abs(best - p.minutes!) ? m : best), 30));
  };

  const save = useSingleFlight(async () => {
    if (!client || !ready) return;
    try {
      const r = await prepare({
        data: {
          clientId: client.id,
          eventKey: event?.key ?? null,
          customTitle: event ? null : purposeLabel,
          format: "retrospective",
          minutes: req.minutes,
          coachNotes: null,
          priorities: [],
          ptSessionId: req.ptSessionId,
          scheduledAt: req.scheduledAt,
          purpose: purposeLabel,
          method: req.method,
          key,
        },
      });
      const said = notes.trim();
      if (said) {
        // the call's own meeting may already hold notes from the call: these go after them, never
        // over them (the booking alone: its meeting is read for them, since the list didn't have it)
        const before = !r.existing
          ? ""
          : call
            ? (call.meeting?.notes ?? "")
            : req.bookingOnly
              ? String((await readSession({ data: { sessionId: r.id } })).session?.live?.notes ?? "")
              : "";
        await update({ data: { sessionId: r.id, live: { notes: joinNotes(before, said) } } });
      }
      if (cleo && mode === "transcript" && transcript.trim().length >= 40) {
        await importTranscript({ data: { sessionId: r.id, text: transcript.trim(), source, consent, retainDays: retain } });
      } else if (cleo && readNotes && said.length >= 40) {
        await analyse({ data: { sessionId: r.id } }).catch(() => null);
      }
      void qc.invalidateQueries({ queryKey: meetingsWorkspaceKey });
      void qc.invalidateQueries({ queryKey: meetingsKey(client.id) });
      void qc.invalidateQueries({ queryKey: meetingOptionsKey(client.id) });
      void qc.invalidateQueries({ queryKey: ["meetings-board"] });
      toast.success(r.existing ? "Added to that call's meeting" : "Meeting logged");
      if (navigateAfter) void navigate({ to: "/admin/meetings/$sessionId", params: { sessionId: r.id } });
      onDone(r.id);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't log it");
    }
  });

  return (
    <>
      <SheetHeader>
        <SheetTitle>Log past meeting</SheetTitle>
        <SheetDescription>A conversation you've already had, so it's remembered with the rest.</SheetDescription>
      </SheetHeader>
      <div className="mt-4 space-y-5 pb-4" data-log-meeting>
        {fixedClient ? null : (
          <Field label="Client">
            <ClientPicker value={client} onChange={(c) => { setClient(c); setCallId(null); setEventKey(null); }} />
          </Field>
        )}
        {client ? (
          <>
            {options.isLoading ? (
              <Skeleton className="h-12 rounded-xl" />
            ) : pastCalls.length ? (
              <Field label="Was it a booked call?">
                <ul className="divide-y divide-border rounded-xl border border-border">
                  {pastCalls.slice(0, 6).map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        onClick={() => pickCall(callId === p.id ? null : p.id)}
                        className={cn("flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left", callId === p.id && "bg-secondary")}
                        aria-pressed={callId === p.id}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14.5px] font-medium">{p.title}</span>
                          <span className="block truncate text-[12.5px] text-muted-foreground">
                            {callWhen(p.startsAt)}
                            {p.minutes ? ` · ${p.minutes} min` : ""}
                            {p.meeting?.status === "done" ? " · logged" : ""}
                          </span>
                        </span>
                        {callId === p.id ? <span className="text-[12.5px] font-medium">Picked</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
                {call || req.bookingOnly ? null : <p className="text-[12.5px] text-muted-foreground">Leave these unpicked if it wasn't booked.</p>}
              </Field>
            ) : null}
            {req.bookingOnly && !req.waiting ? (
              <div
                className="flex items-center gap-3 rounded-xl border border-border px-3 py-2.5"
                data-log-booking
              >
                <p className="min-w-0 flex-1 text-[14px]">
                  The booked call you opened, logged at its own time.
                </p>
                <Button size="sm" variant="ghost" className="h-10" onClick={() => setCallId(null)}>
                  Not this call
                </Button>
              </div>
            ) : null}
            {alreadyLogged ? (
              <div className="flex items-center gap-3 rounded-xl border border-border px-3 py-2.5" data-log-already>
                <p className="min-w-0 flex-1 text-[14px]">This call is already logged.</p>
                <Button size="sm" variant="outline" className="h-10" onClick={() => navigate({ to: "/admin/meetings/$sessionId", params: { sessionId: alreadyLogged.id } })}>
                  Open it
                </Button>
              </div>
            ) : null}
            {call || req.bookingOnly ? null : (
              <>
                <Field label="When">
                  <div className="grid grid-cols-[1fr_8rem] gap-2">
                    <DateField value={date} onChange={setDate} max={localDate(new Date())} aria-label="Meeting date" />
                    <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} className="h-11 text-[16px]" aria-label="Start time" />
                  </div>
                  {future ? <p className="text-[12.5px] text-destructive">That's in the future: book it instead.</p> : null}
                </Field>
                <Field label="Length">
                  <div className="flex flex-wrap gap-2">
                    {LENGTHS.map((m) => (
                      <button key={m} type="button" className={cn(chipClass(minutes === m), "tabular-nums")} onClick={() => setMinutes(m)}>
                        {m} min
                      </button>
                    ))}
                  </div>
                </Field>
                <Field label="How">
                  <div className="flex flex-wrap gap-2">
                    {METHODS.map(({ key: k, label, icon: Icon }) => (
                      <button key={k} type="button" className={chipClass(method === k)} onClick={() => setMethod(k)}>
                        <Icon className="h-4 w-4" /> {label}
                      </button>
                    ))}
                  </div>
                </Field>
              </>
            )}
            {events.length ? (
              <Field label="About an event" hint="Optional">
                <div className="flex flex-wrap gap-2">
                  {events.map((e) => (
                    <button key={e.key} type="button" className={chipClass(eventKey === e.key)} onClick={() => setEventKey(eventKey === e.key ? null : e.key)} title={eventLine(e)}>
                      <span className="truncate">{e.title}</span>
                    </button>
                  ))}
                </div>
              </Field>
            ) : null}
            <Field label="What it was for">
              <div className="flex flex-wrap gap-2">
                {MEETING_PURPOSES.map((p) => (
                  <button key={p.key} type="button" className={chipClass(purpose === p.key)} onClick={() => setPurpose(p.key)}>
                    {p.label}
                  </button>
                ))}
              </div>
            </Field>
            {cleo ? (
              <div className="flex gap-2" role="tablist" aria-label="Notes or transcript">
                {(["notes", "transcript"] as const).map((m) => (
                  <button key={m} type="button" role="tab" aria-selected={mode === m} className={chipClass(mode === m)} onClick={() => setMode(m)}>
                    {m === "notes" ? "Your notes" : "Paste a transcript"}
                  </button>
                ))}
              </div>
            ) : null}
            {mode === "notes" || !cleo ? (
              <Field label="What you talked about" hint="Private to you and your team">
                <Textarea value={notes} onChange={(e) => setNotes(e.target.value.slice(0, 8000))} placeholder="What came up, what you agreed, what they'll do next" rows={5} />
                {cleo && notes.trim().length >= 40 ? (
                  <label className="flex min-h-10 items-center gap-2 text-[13.5px]">
                    <Checkbox checked={readNotes} onCheckedChange={(v) => setReadNotes(v === true)} />
                    Have Cleo read my notes for decisions and follow-ups
                  </label>
                ) : null}
              </Field>
            ) : (
              <Field label="Transcript" hint="Cleo reads it for what was agreed. It's kept privately for as long as you choose.">
                <Textarea value={transcript} onChange={(e) => setTranscript(e.target.value.slice(0, 200_000))} placeholder="Paste the transcript" rows={6} />
                <div className="flex flex-wrap gap-2">
                  {(["otter", "other"] as const).map((s) => (
                    <button key={s} type="button" className={chipClass(source === s)} onClick={() => setSource(s)}>
                      {s === "otter" ? "From Otter" : "Another recording"}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] text-muted-foreground">Keep it for</span>
                  {RETAIN.map((r) => (
                    <button key={r.days} type="button" className={chipClass(retain === r.days)} onClick={() => setRetain(r.days)}>
                      {r.label}
                    </button>
                  ))}
                </div>
                <label className="flex items-start gap-2 text-[13.5px]">
                  <Checkbox className="mt-0.5" checked={consent} onCheckedChange={(v) => setConsent(v === true)} />
                  They agreed to the call being recorded and used for their coaching
                </label>
                <Field label="Your notes" hint="Optional">
                  <Textarea value={notes} onChange={(e) => setNotes(e.target.value.slice(0, 8000))} rows={2} />
                </Field>
              </Field>
            )}
          </>
        ) : null}
        <Button className="h-12 w-full" disabled={!ready} loading={save.pending} onClick={() => void save.run()} data-log-meeting-go>
          Log meeting
        </Button>
        {!client ? <p className="text-center text-[12.5px] text-muted-foreground">Pick a client first</p> : null}
      </div>
    </>
  );
}
