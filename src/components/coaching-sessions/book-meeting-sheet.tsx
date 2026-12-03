/**
 * Book a meeting (Calls & Meetings, Dec 2 2026): a call with a client on the
 * coach's calendar, with its meeting ready. Who (unless the screen already
 * knows), who hosts it (the admin only), what it's for, how (Google Meet by
 * default unless the host prefers another way; a phone call says who dials; a
 * custom link; in person), how long, when (the host's open times, one tap, or
 * any other time with a clash warning), a meeting already made for it (a
 * presentation), a form, and a note to the client. Booking is one server call
 * (bookMeetingFn: a double tap books once) and the sheet then shows what was
 * checked: on the calendar, the Meet link (copied in one tap), the meeting,
 * the form.
 */
import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { AlertCircle, CalendarClock, Check, Copy, ExternalLink, Link2, MapPin, Phone, Presentation, Users, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { ErrorState } from "@/components/loading";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { cn } from "@/lib/utils";
import { fmtWallClock, wallTimeToUtc } from "@/lib/schedule-time";
import { bookMeetingFn, getBookingOptionsFn } from "@/lib/coaching-sessions/booking.functions";
import { clearOfBusy, isHttpsUrl, METHOD_WORDS, type MeetingMethod, type PhoneDirection } from "@/lib/coaching-sessions/methods";
import { MEETING_PURPOSES } from "@/lib/coaching-sessions/meeting-forms";
import { ClientPicker, Field, chipClass, newKey, type StaffClient } from "./create-presentation-sheet";
import { MeetingFormPicker } from "./meeting-form-picker";
import { meetingOptionsKey, meetingsKey, meetingsWorkspaceKey, sessionKey } from "./keys";

export type BookMeetingDefaults = { minutes?: number; purpose?: string; formId?: string | null; method?: MeetingMethod };
export type BookMeetingResult = Awaited<ReturnType<typeof bookMeetingFn>>;
type Options = Awaited<ReturnType<typeof getBookingOptionsFn>>;

export const bookingOptionsKey = (clientId: string, hostId: string | null, minutes: number | null) =>
  ["meeting-booking-options", clientId, hostId, minutes] as const;

const METHOD_ICON: Record<MeetingMethod, typeof Video> = { meet: Video, phone: Phone, in_person: Users, custom: Link2 };
const METHOD_ORDER: MeetingMethod[] = ["meet", "phone", "in_person", "custom"];

const dateWords = (iso: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", month: "short", day: "numeric" }) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-CA", { ...opts, timeZone: "UTC" });
const zoneCity = (tz: string) => tz.split("/").pop()?.replace(/_/g, " ") ?? tz;
const deviceZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    return null;
  }
};
const atWords = (iso: string, tz: string) =>
  new Date(iso).toLocaleString("en-CA", { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz });

export function BookMeetingSheet({
  open,
  onOpenChange,
  clientId,
  clientName,
  sessionId,
  suggestionId,
  defaults,
  onBooked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** a client already chosen (their profile, a suggestion) */
  clientId?: string | null;
  clientName?: string | null;
  /** a meeting already made for it (a presentation) */
  sessionId?: string | null;
  suggestionId?: string | null;
  defaults?: BookMeetingDefaults;
  onBooked?: (r: BookMeetingResult) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" swipeToClose className="max-h-[92svh] overflow-y-auto rounded-t-2xl sm:mx-auto sm:max-w-xl" data-book-meeting>
        {open ? (
          <BookBody
            fixedClient={clientId ? { id: clientId, name: clientName?.trim() || "This client", tier: null } : null}
            sessionId={sessionId ?? null}
            suggestionId={suggestionId ?? null}
            defaults={defaults}
            onBooked={onBooked}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function BookBody({
  fixedClient,
  sessionId,
  suggestionId,
  defaults,
  onBooked,
  onClose,
}: {
  fixedClient: StaffClient | null;
  sessionId: string | null;
  suggestionId: string | null;
  defaults?: BookMeetingDefaults;
  onBooked?: (r: BookMeetingResult) => void;
  onClose: () => void;
}) {
  const readOptions = useServerFn(getBookingOptionsFn);
  const book = useServerFn(bookMeetingFn);
  const qc = useQueryClient();
  const [client, setClient] = useState<StaffClient | null>(fixedClient);
  const [hostId, setHostId] = useState<string | null>(null);
  const [minutes, setMinutes] = useState<number | null>(defaults?.minutes ?? null);
  const options = useQuery({
    queryKey: bookingOptionsKey(client?.id ?? "", hostId, minutes),
    enabled: !!client,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    queryFn: () => readOptions({ data: { clientId: client!.id, hostCoachId: hostId, minutes } }),
  });
  const data = options.data && (options.data.client.id === client?.id ? options.data : null);
  const host = data?.hosts.find((h) => h.id === (hostId ?? data.hostId)) ?? null;

  const [purpose, setPurpose] = useState(defaults?.purpose?.trim() ?? "");
  const [method, setMethod] = useState<MeetingMethod | null>(defaults?.method ?? null);
  const [direction, setDirection] = useState<PhoneDirection | null>(null);
  const [joinUrl, setJoinUrl] = useState<string | null>(null);
  const [place, setPlace] = useState<string | null>(null);
  const [picked, setPicked] = useState<{ date: string; time: string } | null>(null);
  const [other, setOther] = useState(false);
  const [otherDate, setOtherDate] = useState("");
  const [otherTime, setOtherTime] = useState("10:00");
  const [dayShown, setDayShown] = useState<string | null>(null);
  const [meetingId, setMeetingId] = useState<string | null>(sessionId);
  const [formId, setFormId] = useState<string | null>(defaults?.formId ?? null);
  const [note, setNote] = useState("");
  const [result, setResult] = useState<BookMeetingResult | null>(null);
  const key = useMemo(newKey, []);

  // the host's own way of meeting, once it's known (a choice the coach already made stays)
  const meetOk = host?.meet.ok ?? false;
  const preferred: MeetingMethod = host ? (host.settings.preferredMethod === "custom" && !host.settings.customUrl ? "meet" : host.settings.preferredMethod) : "meet";
  const effectiveMethod: MeetingMethod = method ?? (preferred === "meet" && !meetOk ? "phone" : preferred);
  const effectiveDirection: PhoneDirection = direction ?? host?.settings.phoneDirection ?? "coach_calls";
  const effectiveUrl = joinUrl ?? host?.settings.customUrl ?? "";
  const effectivePlace = place ?? host?.settings.inPersonLocation ?? "";
  const effectiveMinutes = minutes ?? data?.minutes ?? defaults?.minutes ?? 30;

  // a new host: their own times and way of meeting
  useEffect(() => {
    setPicked(null);
    setDayShown(null);
  }, [hostId, client?.id]);

  const slots = data?.slots ?? null;
  const tz = slots?.tz ?? "America/Winnipeg";
  const otherZone = deviceZone() && deviceZone() !== tz;
  const day = dayShown ?? slots?.days[0]?.date ?? null;
  const dayTimes = slots?.days.find((d) => d.date === day)?.times ?? [];
  const when = other ? (otherDate && /^\d{2}:\d{2}$/.test(otherTime) ? { date: otherDate, time: otherTime } : null) : picked;
  const whenAt = when ? wallTimeToUtc(when.date, when.time, tz) : null;
  const past = !!whenAt && whenAt.getTime() < Date.now() - 5 * 60_000;
  const clash =
    other && whenAt && slots && !past
      ? !clearOfBusy(whenAt.getTime(), effectiveMinutes, slots.busy, host?.settings.bufferMinutes ?? 0)
      : false;

  const methodProblem =
    effectiveMethod === "meet" && host && !host.meet.ok
      ? host.meet.reason
      : effectiveMethod === "custom" && !isHttpsUrl(effectiveUrl)
        ? "Add the call's link (it starts with https://)."
        : effectiveMethod === "phone" && effectiveDirection === "client_calls" && host && !host.businessPhone
          ? host.id === data?.youCoachId
            ? "Add your business phone in your meeting settings, or call them yourself."
            : `${host.name} has no business phone in their meeting settings.`
          : null;
  const ready = !!client && !!host && !!when && !past && !methodProblem && !result;

  const submit = useSingleFlight(async () => {
    if (!client || !host || !when || !ready) return;
    try {
      const r = await book({
        data: {
          clientId: client.id,
          hostCoachId: data?.isAdmin ? host.id : null,
          date: when.date,
          startTime: when.time,
          minutes: effectiveMinutes,
          method: effectiveMethod,
          joinUrl: effectiveMethod === "custom" ? effectiveUrl.trim() : null,
          location: effectiveMethod === "in_person" ? effectivePlace.trim() || null : null,
          phoneDirection: effectiveMethod === "phone" ? effectiveDirection : null,
          purpose: purpose.trim() || null,
          sessionId: meetingId,
          suggestionId,
          formId,
          note: note.trim() || null,
          key,
        },
      });
      setResult(r);
      void qc.invalidateQueries({ queryKey: meetingsWorkspaceKey });
      void qc.invalidateQueries({ queryKey: meetingsKey(client.id) });
      void qc.invalidateQueries({ queryKey: meetingOptionsKey(client.id) });
      void qc.invalidateQueries({ queryKey: ["meetings-board"] });
      void qc.invalidateQueries({ queryKey: ["meeting-booking-options", client.id] });
      void qc.invalidateQueries({ queryKey: ["pt-sessions"] });
      void qc.invalidateQueries({ queryKey: ["calendar-upcoming"] });
      if (r.sessionId) void qc.invalidateQueries({ queryKey: sessionKey(r.sessionId) });
      toast.success(r.existing ? "Already booked" : "Booked");
      onBooked?.(r);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't book it");
    }
  });

  if (result)
    return <BookedView result={result} clientName={client?.name ?? ""} formPicked={!!formId} onClose={onClose} />;

  return (
    <>
      <SheetHeader>
        <SheetTitle>Book meeting</SheetTitle>
        <SheetDescription>
          {fixedClient && data ? `With ${data.client.name}. ` : ""}A call on the calendar, with its plan ready before you talk.
        </SheetDescription>
      </SheetHeader>
      <div className="mt-4 space-y-5 pb-4" data-book-form>
        {fixedClient ? null : (
          <Field label="Client">
            <ClientPicker
              value={client}
              onChange={(c) => {
                setClient(c);
                setMeetingId(null);
                setFormId(defaults?.formId ?? null);
              }}
            />
          </Field>
        )}

        {!client ? null : options.isLoading && !data ? (
          <div className="space-y-3">
            <Skeleton className="h-11 rounded-xl" />
            <Skeleton className="h-11 rounded-xl" />
            <Skeleton className="h-24 rounded-xl" />
          </div>
        ) : options.error && !data ? (
          <ErrorState error={options.error} what="the booking options" onRetry={() => options.refetch()} retrying={options.isFetching} size="inline" />
        ) : data ? (
          <>
            {data.isAdmin && data.hosts.length > 1 ? (
              <Field label="Host">
                <div className="flex flex-wrap gap-2" data-book-hosts>
                  {data.hosts.map((h) => (
                    <button key={h.id} type="button" className={chipClass(h.id === host?.id)} onClick={() => setHostId(h.id)} aria-pressed={h.id === host?.id}>
                      {h.name}
                    </button>
                  ))}
                </div>
              </Field>
            ) : null}

            <Field label="What it's for">
              <div className="flex flex-wrap gap-2">
                {MEETING_PURPOSES.map((p) => (
                  <button key={p.key} type="button" className={chipClass(purpose === p.label)} onClick={() => setPurpose(purpose === p.label ? "" : p.label)} aria-pressed={purpose === p.label}>
                    {p.label}
                  </button>
                ))}
              </div>
              <Input value={purpose} onChange={(e) => setPurpose(e.target.value.slice(0, 200))} placeholder="Or say it in your words" className="h-11 text-[16px]" aria-label="What the meeting is for" />
            </Field>

            <Field label="How">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-book-methods>
                {METHOD_ORDER.map((m) => {
                  const Icon = METHOD_ICON[m];
                  const on = effectiveMethod === m;
                  const off = m === "meet" && !meetOk;
                  return (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMethod(m)}
                      aria-pressed={on}
                      data-method={m}
                      className={cn(
                        "flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-2 text-[13.5px] transition-colors",
                        on ? "border-foreground bg-foreground text-background" : "border-border bg-background hover:bg-muted",
                        off && !on && "text-muted-foreground",
                      )}
                    >
                      <Icon className="h-4 w-4 shrink-0" />
                      <span className="truncate">{METHOD_WORDS[m]}</span>
                    </button>
                  );
                })}
              </div>
              {effectiveMethod === "meet" && host?.meet.ok ? (
                <p className="text-[12.5px] text-muted-foreground">
                  {host.meet.via === "own" ? `Made in ${host.name}'s own Google.` : "A Meet link is made with the booking."}
                </p>
              ) : null}
              {effectiveMethod === "phone" ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={chipClass(effectiveDirection === "coach_calls")} onClick={() => setDirection("coach_calls")}>
                      {host && host.id !== data.youCoachId ? `${host.name} calls them` : "I call them"}
                    </button>
                    <button type="button" className={chipClass(effectiveDirection === "client_calls")} onClick={() => setDirection("client_calls")}>
                      {data.client.firstName} calls in
                    </button>
                  </div>
                  <p className="text-[12.5px] text-muted-foreground">
                    {effectiveDirection === "coach_calls"
                      ? data.client.hasPhone
                        ? `You'll call ${data.client.firstName} at the number on file.`
                        : `There's no phone number on file for ${data.client.firstName} yet.`
                      : host?.businessPhone
                        ? data.client.callAccess
                          ? `${data.client.firstName} sees ${host.businessPhone} to call.`
                          : `Calls and texts are off for ${data.client.firstName}, so they won't see your number.`
                        : null}
                  </p>
                </div>
              ) : null}
              {effectiveMethod === "custom" ? (
                <Input
                  value={effectiveUrl}
                  onChange={(e) => setJoinUrl(e.target.value)}
                  placeholder="https://zoom.us/j/…"
                  inputMode="url"
                  className="h-11 text-[16px]"
                  aria-label="The call's link"
                />
              ) : null}
              {effectiveMethod === "in_person" ? (
                <div className="relative">
                  <MapPin className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input value={effectivePlace} onChange={(e) => setPlace(e.target.value)} placeholder="Where" className="h-11 pl-9 text-[16px]" aria-label="Where you'll meet" />
                </div>
              ) : null}
              {methodProblem ? (
                <p className="flex items-start gap-1.5 text-[12.5px] text-warning" data-book-method-problem>
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{methodProblem}</span>
                </p>
              ) : null}
            </Field>

            <Field label="How long">
              <div className="flex flex-wrap gap-2" data-book-lengths>
                {data.lengths.map((m) => (
                  <button key={m} type="button" className={chipClass(effectiveMinutes === m)} onClick={() => setMinutes(m)} aria-pressed={effectiveMinutes === m}>
                    {m} min
                  </button>
                ))}
              </div>
            </Field>

            <Field label="When" hint={otherZone ? `Times are in ${zoneCity(tz)} time.` : undefined}>
              {options.isFetching && options.isPlaceholderData ? (
                <Skeleton className="h-24 rounded-xl" />
              ) : !slots ? (
                <p className="text-[13px] text-muted-foreground">Pick a host to see their open times.</p>
              ) : (
                <div className="space-y-3" data-book-when>
                  {slots.suggested.length && !other ? (
                    <div className="flex flex-wrap gap-2" data-book-suggested>
                      {slots.suggested.map((s) => {
                        const on = picked?.date === s.date && picked.time === s.time;
                        return (
                          <button
                            key={s.startsAt}
                            type="button"
                            className={chipClass(on)}
                            onClick={() => {
                              setPicked({ date: s.date, time: s.time });
                              setDayShown(s.date);
                            }}
                            aria-pressed={on}
                          >
                            {dateWords(s.date)} · {fmtWallClock(s.time)}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                  {!other && slots.days.length ? (
                    <>
                      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1" data-book-days>
                        {slots.days.map((d) => (
                          <button
                            key={d.date}
                            type="button"
                            onClick={() => setDayShown(d.date)}
                            className={cn(
                              "flex min-h-11 min-w-[4.25rem] shrink-0 flex-col items-center justify-center rounded-xl border px-2 text-[12px]",
                              d.date === day ? "border-foreground bg-foreground text-background" : "border-border hover:bg-muted",
                            )}
                            aria-pressed={d.date === day}
                          >
                            <span>{dateWords(d.date, { weekday: "short" })}</span>
                            <span className="text-[14px] font-medium">{dateWords(d.date, { day: "numeric" })}</span>
                          </button>
                        ))}
                      </div>
                      <div className="flex flex-wrap gap-2">
                        {dayTimes.map((t) => {
                          const on = picked?.date === day && picked.time === t.time;
                          return (
                            <button key={t.startsAt} type="button" className={chipClass(on)} onClick={() => setPicked({ date: day!, time: t.time })} aria-pressed={on}>
                              {fmtWallClock(t.time)}
                            </button>
                          );
                        })}
                      </div>
                    </>
                  ) : !other ? (
                    <p className="text-[13px] text-muted-foreground">No open times in the next two weeks. Pick another time.</p>
                  ) : null}
                  {other ? (
                    <div className="space-y-2">
                      <div className="grid grid-cols-[1fr_8rem] gap-2">
                        <DateField value={otherDate} onChange={setOtherDate} aria-label="Meeting date" />
                        <Input type="time" value={otherTime} onChange={(e) => setOtherTime(e.target.value)} className="h-11 text-[16px]" aria-label="Start time" />
                      </div>
                      {past ? <p className="text-[12.5px] text-destructive">That time has passed.</p> : null}
                      {clash ? <p className="text-[12.5px] text-warning">This overlaps something already on the calendar.</p> : null}
                    </div>
                  ) : null}
                  <Button type="button" variant="ghost" size="sm" className="h-10 px-2" onClick={() => setOther((v) => !v)}>
                    {other ? "Back to open times" : "Pick another time"}
                  </Button>
                  {slots.googleChecked ? null : (
                    <p className="text-[12px] text-muted-foreground">{slots.googleReason ? `${slots.googleReason}: open times only count the app's bookings.` : "Google wasn't checked."}</p>
                  )}
                </div>
              )}
            </Field>

            {data.openMeetings.length ? (
              <Field label="Meeting" hint="Use one you've already made, with its plan and slides.">
                <ul className="divide-y divide-border rounded-xl border border-border" data-book-attach>
                  <li>
                    <button type="button" onClick={() => setMeetingId(null)} className={cn("flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-[14.5px]", !meetingId && "bg-secondary")} aria-pressed={!meetingId}>
                      <span className="min-w-0 flex-1">Make a new one</span>
                      {!meetingId ? <Check className="h-4 w-4" /> : null}
                    </button>
                  </li>
                  {data.openMeetings.map((m) => (
                    <li key={m.id}>
                      <button type="button" onClick={() => setMeetingId(m.id)} className={cn("flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left", meetingId === m.id && "bg-secondary")} aria-pressed={meetingId === m.id}>
                        {m.hasDeck ? <Presentation className="h-4 w-4 shrink-0 text-muted-foreground" /> : <CalendarClock className="h-4 w-4 shrink-0 text-muted-foreground" />}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14.5px]">{m.title}</span>
                          <span className="block truncate text-[12.5px] text-muted-foreground">
                            {[m.hasDeck ? "Has slides" : null, m.fromSuggestion ? "Suggested" : null, m.minutes ? `${m.minutes} min` : null].filter(Boolean).join(" · ") || "Not booked yet"}
                          </span>
                        </span>
                        {meetingId === m.id ? <Check className="h-4 w-4" /> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              </Field>
            ) : null}

            <Field label="Form" hint="Optional. Sent in their chat when you book.">
              <MeetingFormPicker clientId={client.id} purpose={purpose || null} value={formId} onChange={setFormId} />
            </Field>

            <Field label={`Note to ${data.client.firstName}`} hint="Optional. They see it with the booking.">
              <Textarea value={note} onChange={(e) => setNote(e.target.value.slice(0, 1000))} rows={2} className="text-[16px]" placeholder="Anything to bring or think about" />
            </Field>
          </>
        ) : null}
      </div>

      <div className="sticky bottom-0 z-10 -mx-6 border-t border-border bg-background px-6 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 dark:bg-card">
        <Button className="h-11 w-full" disabled={!ready} loading={submit.pending} onClick={() => void submit.run()} data-book-submit>
          {when && whenAt ? `Book ${atWords(whenAt.toISOString(), tz)}` : "Book"}
        </Button>
        {!client ? <p className="mt-2 text-center text-[12.5px] text-muted-foreground">Pick a client first</p> : !when && data ? <p className="mt-2 text-center text-[12.5px] text-muted-foreground">Pick a time</p> : null}
      </div>
    </>
  );
}

/** What was checked after booking: on the calendar, its Meet link, its meeting, the form. */
function BookedView({ result, clientName, formPicked, onClose }: { result: BookMeetingResult; clientName: string; formPicked: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!result.meetLink) return;
    try {
      await navigator.clipboard.writeText(result.meetLink);
      setCopied(true);
      toast.success("Link copied");
    } catch {
      toast.error("Couldn't copy the link");
    }
  };
  const when = atWords(result.startsAt, result.timezone);
  return (
    <>
      <SheetHeader>
        <SheetTitle>{result.existing ? "Already booked" : "Booked"}</SheetTitle>
        <SheetDescription>
          {clientName ? `${clientName} · ` : ""}
          {when}
        </SheetDescription>
      </SheetHeader>
      <ul className="mt-4 space-y-2.5" data-booked>
        <Line ok={result.verified.booked} text={result.verified.booked ? `On the calendar · ${METHOD_WORDS[result.method]}` : "Not on the calendar yet"} />
        {result.method === "meet" ? (
          result.meet.status === "ready" && result.meetLink ? (
            <li className="flex items-center gap-2 rounded-xl border border-border px-3 py-2" data-booked-meet>
              <Check className="h-4 w-4 shrink-0 text-success" />
              <span className="min-w-0 flex-1 truncate text-[14px]">{result.meetLink.replace(/^https:\/\//, "")}</span>
              <Button size="sm" variant="outline" className="h-10" onClick={() => void copy()}>
                <Copy className="mr-1.5 h-3.5 w-3.5" />
                {copied ? "Copied" : "Copy"}
              </Button>
              <Button size="sm" variant="ghost" className="h-10 w-10 px-0" onClick={() => window.open(result.meetLink!, "_blank", "noopener")} aria-label="Open the Meet">
                <ExternalLink className="h-4 w-4" />
              </Button>
            </li>
          ) : (
            <Line ok={false} warn text={result.meet.reason ?? "Google is still creating the link."} />
          )
        ) : null}
        <Line ok={result.verified.meeting} text={result.verified.meeting ? "Meeting ready with its plan" : "The meeting isn't set up yet"} />
        {formPicked ? <Line ok={result.verified.form} warn={!result.verified.form} text={result.verified.form ? "Form sent in their chat" : "The form didn't go"} /> : null}
        {result.notes.map((n) => (
          <Line key={n} ok={false} warn text={n} />
        ))}
      </ul>
      <div className="mt-5 flex gap-2 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {result.sessionId ? (
          <Button
            className="h-11 flex-1"
            onClick={() => {
              onClose();
              navigate({ to: "/admin/meetings/$sessionId", params: { sessionId: result.sessionId! } });
            }}
          >
            Open meeting
          </Button>
        ) : null}
        <Button variant="outline" className="h-11 flex-1" onClick={onClose}>
          Done
        </Button>
      </div>
    </>
  );
}

function Line({ ok, warn = false, text }: { ok: boolean; warn?: boolean; text: string }) {
  return (
    <li className="flex items-start gap-2 text-[14px]">
      {ok ? (
        <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
      ) : (
        <AlertCircle className={cn("mt-0.5 h-4 w-4 shrink-0", warn ? "text-warning" : "text-muted-foreground")} />
      )}
      <span className={cn(!ok && warn && "text-foreground")}>{text}</span>
    </li>
  );
}
