/**
 * A coach's way of meeting (Calls & Meetings, Dec 2 2026): how they usually
 * meet, the lengths they offer, their business phone and who dials, where
 * they meet in person, their own video link, the days and hours they take
 * calls (in their time zone, with a gap between calls), reminders, and how
 * their calls reach Google (the owner through the workspace; any other coach
 * through their own Google, connected here). Saved on the server
 * (saveMeetingSettingsFn, checked by methods.ts cleanSettings); the admin can
 * open any coach's.
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { AlertCircle, Check, Link2, MapPin, Phone, Users, Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ErrorState } from "@/components/loading";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { cn } from "@/lib/utils";
import { connectMeetingGoogleFn, getMeetingSettingsFn, saveMeetingSettingsFn } from "@/lib/coaching-sessions/booking.functions";
import { cleanSettings, METHOD_WORDS, type MeetingMethod, type MeetingSettings } from "@/lib/coaching-sessions/methods";
import { Field, chipClass } from "./create-presentation-sheet";

export const meetingSettingsKey = (coachId: string | null | undefined) => ["meeting-settings", coachId ?? "me"] as const;

const METHOD_ICON: Record<MeetingMethod, typeof Video> = { meet: Video, phone: Phone, in_person: Users, custom: Link2 };
const METHOD_ORDER: MeetingMethod[] = ["meet", "phone", "in_person", "custom"];
const LENGTH_CHOICES = [10, 15, 20, 30, 45, 60, 90];
const BUFFERS = [0, 5, 10, 15, 30];
const REMINDERS = [
  { m: 0, label: "Off" },
  { m: 10, label: "10 min" },
  { m: 15, label: "15 min" },
  { m: 30, label: "30 min" },
  { m: 60, label: "1 hour" },
];
const DAYS = [
  { d: 1, label: "Mon" },
  { d: 2, label: "Tue" },
  { d: 3, label: "Wed" },
  { d: 4, label: "Thu" },
  { d: 5, label: "Fri" },
  { d: 6, label: "Sat" },
  { d: 7, label: "Sun" },
];
const COMMON_ZONES = [
  "America/Winnipeg",
  "America/Regina",
  "America/Edmonton",
  "America/Vancouver",
  "America/Toronto",
  "America/Halifax",
  "America/St_Johns",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/New_York",
  "Europe/London",
  "Australia/Sydney",
];
const zoneLabel = (tz: string) => tz.replace(/^.*\//, "").replace(/_/g, " ");

export function MeetingSettingsSheet({ open, onOpenChange, coachId }: { open: boolean; onOpenChange: (open: boolean) => void; coachId?: string | null }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" swipeToClose className="max-h-[92svh] overflow-y-auto rounded-t-2xl sm:mx-auto sm:max-w-xl" data-meeting-settings>
        {open ? <SettingsBody initialCoachId={coachId ?? null} onDone={() => onOpenChange(false)} /> : null}
      </SheetContent>
    </Sheet>
  );
}

function SettingsBody({ initialCoachId, onDone }: { initialCoachId: string | null; onDone: () => void }) {
  const read = useServerFn(getMeetingSettingsFn);
  const save = useServerFn(saveMeetingSettingsFn);
  const connect = useServerFn(connectMeetingGoogleFn);
  const qc = useQueryClient();
  const [coachId, setCoachId] = useState<string | null>(initialCoachId);
  const q = useQuery({
    queryKey: meetingSettingsKey(coachId),
    staleTime: 30_000,
    queryFn: () => read({ data: { coachId } }),
  });
  const data = q.data;
  const [draft, setDraft] = useState<MeetingSettings | null>(null);
  const [draftFor, setDraftFor] = useState<string | null>(null);
  // the form starts from what's saved, again whenever another coach is opened (never under the coach's typing)
  useEffect(() => {
    if (data && draftFor !== data.coach.id) {
      setDraft({ ...data.settings, durations: [...data.settings.durations], workDays: [...data.settings.workDays] });
      setDraftFor(data.coach.id);
    }
  }, [data, draftFor]);

  const set = <K extends keyof MeetingSettings>(k: K, v: MeetingSettings[K]) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const checked = useMemo(() => (draft ? cleanSettings(draft) : null), [draft]);
  const dirty = !!draft && !!data && draftFor === data.coach.id && (!data.saved || JSON.stringify(draft) !== JSON.stringify(data.settings));
  const zones = useMemo(() => {
    const list = [...COMMON_ZONES];
    if (draft?.timezone && !list.includes(draft.timezone)) list.unshift(draft.timezone);
    return list;
  }, [draft?.timezone]);

  const submit = useSingleFlight(async () => {
    if (!draft || !data || !checked?.ok) return;
    try {
      await save({ data: { coachId: data.coach.id, settings: checked.settings } });
      void qc.invalidateQueries({ queryKey: ["meeting-settings"] });
      void qc.invalidateQueries({ queryKey: ["meeting-booking-options"] });
      toast.success("Saved");
      onDone();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save");
    }
  });

  const connectGoogle = useSingleFlight(async () => {
    try {
      const r = await connect({ data: { origin: window.location.origin } });
      window.location.assign(r.url);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't start the Google sign-in");
    }
  });

  return (
    <>
      <SheetHeader>
        <SheetTitle>Meeting settings</SheetTitle>
        <SheetDescription>
          {data && !data.coach.isYou ? `${data.coach.name}'s way of meeting.` : "How you meet, and when clients can be booked."}
        </SheetDescription>
      </SheetHeader>

      {q.isLoading ? (
        <div className="mt-4 space-y-3">
          <Skeleton className="h-11 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-24 rounded-xl" />
        </div>
      ) : q.error && !data ? (
        <div className="mt-4">
          <ErrorState error={q.error} what="the meeting settings" onRetry={() => q.refetch()} retrying={q.isFetching} />
        </div>
      ) : data && draft ? (
        <div className="mt-4 space-y-6 pb-4" data-settings-form>
          {data.isAdmin && data.coaches.length > 1 ? (
            <Field label="Coach">
              <div className="flex flex-wrap gap-2">
                {data.coaches.map((c) => (
                  <button key={c.id} type="button" className={chipClass(c.id === data.coach.id)} onClick={() => setCoachId(c.id)} aria-pressed={c.id === data.coach.id}>
                    {c.name}
                  </button>
                ))}
              </div>
            </Field>
          ) : null}

          <Field label="How you usually meet">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {METHOD_ORDER.map((m) => {
                const Icon = METHOD_ICON[m];
                const on = draft.preferredMethod === m;
                return (
                  <button
                    key={m}
                    type="button"
                    onClick={() => set("preferredMethod", m)}
                    aria-pressed={on}
                    className={cn(
                      "flex min-h-11 items-center justify-center gap-1.5 rounded-xl border px-2 text-[13.5px]",
                      on ? "border-foreground bg-foreground text-background" : "border-border hover:bg-muted",
                    )}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate">{METHOD_WORDS[m]}</span>
                  </button>
                );
              })}
            </div>
          </Field>

          <Field label="Lengths you offer" hint="Tap to add or take one away.">
            <div className="flex flex-wrap gap-2">
              {LENGTH_CHOICES.map((m) => {
                const on = draft.durations.includes(m);
                return (
                  <button
                    key={m}
                    type="button"
                    className={chipClass(on)}
                    aria-pressed={on}
                    onClick={() => {
                      const next = on ? draft.durations.filter((x) => x !== m) : [...draft.durations, m].sort((a, b) => a - b);
                      if (!next.length) return;
                      setDraft({ ...draft, durations: next.slice(0, 6), defaultMinutes: next.includes(draft.defaultMinutes) ? draft.defaultMinutes : next[0]! });
                    }}
                  >
                    {m} min
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] text-muted-foreground">Usually</span>
              {draft.durations.map((m) => (
                <button key={m} type="button" className={chipClass(draft.defaultMinutes === m)} onClick={() => set("defaultMinutes", m)} aria-pressed={draft.defaultMinutes === m}>
                  {m} min
                </button>
              ))}
            </div>
          </Field>

          <Field label="Phone calls" hint="Clients see your number only when you let them call or text you.">
            <div className="relative">
              <Phone className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={draft.businessPhone ?? ""}
                onChange={(e) => set("businessPhone", e.target.value.slice(0, 40) || null)}
                placeholder={data.coachPhone ? `${data.coachPhone} (from your profile)` : "Business phone"}
                inputMode="tel"
                className="h-11 pl-9 text-[16px]"
                aria-label="Business phone"
              />
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={chipClass(draft.phoneDirection === "coach_calls")} onClick={() => set("phoneDirection", "coach_calls")} aria-pressed={draft.phoneDirection === "coach_calls"}>
                {data.coach.isYou ? "I call them" : "The coach calls"}
              </button>
              <button type="button" className={chipClass(draft.phoneDirection === "client_calls")} onClick={() => set("phoneDirection", "client_calls")} aria-pressed={draft.phoneDirection === "client_calls"}>
                They call in
              </button>
            </div>
          </Field>

          <Field label="In person">
            <div className="relative">
              <MapPin className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={draft.inPersonLocation ?? ""} onChange={(e) => set("inPersonLocation", e.target.value.slice(0, 300) || null)} placeholder="Where you meet" className="h-11 pl-9 text-[16px]" aria-label="Where you meet in person" />
            </div>
          </Field>

          <Field label="Your own video link" hint="Zoom, Teams or any https link.">
            <Input value={draft.customUrl ?? ""} onChange={(e) => set("customUrl", e.target.value.trim() || null)} placeholder="https://" inputMode="url" className="h-11 text-[16px]" aria-label="Your own video link" />
          </Field>

          <Field label="When you take calls">
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map(({ d, label }) => {
                const on = draft.workDays.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    onClick={() => set("workDays", on ? draft.workDays.filter((x) => x !== d) : [...draft.workDays, d].sort((a, b) => a - b))}
                    className={cn(
                      "flex h-10 min-w-11 items-center justify-center rounded-full border px-3 text-[13px]",
                      on ? "border-foreground bg-foreground text-background" : "border-border hover:bg-muted",
                    )}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <label className="space-y-1">
                <span className="text-[12px] text-muted-foreground">From</span>
                <Input type="time" value={draft.dayStart} onChange={(e) => set("dayStart", e.target.value)} className="h-11 text-[16px]" />
              </label>
              <label className="space-y-1">
                <span className="text-[12px] text-muted-foreground">Until</span>
                <Input type="time" value={draft.dayEnd} onChange={(e) => set("dayEnd", e.target.value)} className="h-11 text-[16px]" />
              </label>
            </div>
            <div className="space-y-1">
              <span className="text-[12px] text-muted-foreground">Time zone</span>
              <Select value={draft.timezone ?? "America/Winnipeg"} onValueChange={(v) => set("timezone", v)}>
                <SelectTrigger className="h-11 text-[15px]" aria-label="Time zone">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {zones.map((z) => (
                    <SelectItem key={z} value={z}>
                      {zoneLabel(z)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] text-muted-foreground">Gap between calls</span>
              {BUFFERS.map((b) => (
                <button key={b} type="button" className={chipClass(draft.bufferMinutes === b)} onClick={() => set("bufferMinutes", b)} aria-pressed={draft.bufferMinutes === b}>
                  {b ? `${b} min` : "None"}
                </button>
              ))}
            </div>
          </Field>

          <Field label="Reminders">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[13px] text-muted-foreground">Before a call</span>
              {REMINDERS.map((r) => (
                <button key={r.m} type="button" className={chipClass(draft.reminderMinutes === r.m)} onClick={() => set("reminderMinutes", r.m)} aria-pressed={draft.reminderMinutes === r.m}>
                  {r.label}
                </button>
              ))}
            </div>
            <label className="flex min-h-11 items-center justify-between gap-3 rounded-xl border border-border px-3">
              <span className="text-[14px]">Remind clients about forms before a meeting</span>
              <Switch checked={draft.formReminders} onCheckedChange={(v) => set("formReminders", v)} />
            </label>
          </Field>

          <Field label="Google Calendar">
            <div className="space-y-2 rounded-xl border border-border px-3 py-3" data-settings-google={data.google.kind}>
              <div className="flex items-start gap-2">
                {data.google.kind === "workspace" || data.google.kind === "own" ? (
                  <Check className="mt-0.5 h-4 w-4 shrink-0 text-success" />
                ) : (
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
                )}
                <div className="min-w-0 flex-1">
                  <p className="text-[14px]">{data.google.label}</p>
                  <p className="text-[12.5px] text-muted-foreground">
                    {data.google.kind === "workspace"
                      ? `Calls and Meet links go to ${data.google.calendarName ?? "the workspace calendar"}.`
                      : data.google.kind === "own"
                        ? `Calls and Meet links go to ${data.coach.isYou ? "your" : "their"} own Google.`
                        : data.google.kind === "off"
                          ? "Calls stay in the app until Google Calendar is set up."
                          : `Meet isn't available for ${data.coach.isYou ? "your" : "their"} calls until ${data.coach.isYou ? "you connect your" : "they connect their"} own Google. Phone, in person and your own link work now.`}
                  </p>
                  {data.google.lastError ? <p className="mt-1 text-[12.5px] text-warning">Google said: {data.google.lastError}</p> : null}
                </div>
              </div>
              {data.coach.isYou && data.coach.isOwner && data.google.canConnect && !data.google.signedIn ? (
                <p className="text-[12.5px] text-muted-foreground">Sign in with the Google account your calendar is in, so the app reaches it directly.</p>
              ) : null}
              {data.coach.isYou && (data.google.kind === "none" || data.google.kind === "own" || data.coach.isOwner) ? (
                data.google.canConnect ? (
                  <Button variant="outline" className="h-10 w-full" loading={connectGoogle.pending} onClick={() => void connectGoogle.run()}>
                    {data.google.signedIn ? "Connect again" : "Connect Google"}
                  </Button>
                ) : (
                  <p className="text-[12.5px] text-muted-foreground">Google sign-in isn't set up for the app yet. Ask the admin.</p>
                )
              ) : null}
            </div>
          </Field>

          {checked && !checked.ok ? (
            <ul className="space-y-1" data-settings-problems>
              {checked.problems.map((p) => (
                <li key={p} className="flex items-start gap-1.5 text-[12.5px] text-warning">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  {p}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      <div className="sticky bottom-0 z-10 -mx-6 border-t border-border bg-background px-6 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 dark:bg-card">
        <Button className="h-11 w-full" disabled={!dirty || !checked?.ok} loading={submit.pending} onClick={() => void submit.run()} data-settings-save>
          {dirty ? "Save" : "No changes"}
        </Button>
      </div>
    </>
  );
}
