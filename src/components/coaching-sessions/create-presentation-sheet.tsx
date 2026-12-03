import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Check, Search } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { cn } from "@/lib/utils";
import { createMeetingFn } from "@/lib/coaching-sessions/sessions.functions";
import { clientMeetingOptionsFn } from "@/lib/coaching-sessions/workspace.functions";
import { VoiceButton, VoiceStatus, useCoachVoice } from "@/components/program-ai/coach-voice";
import { MEETING_TOPICS } from "@/lib/coaching-sessions/meeting-draft";
import { MEETING_PURPOSES } from "@/lib/coaching-sessions/meeting-forms";
import type { SessionEvent } from "@/lib/coaching-sessions/events";
import { meetingOptionsKey, meetingsKey, meetingsWorkspaceKey } from "./keys";
import { CALLS_MEETINGS_RELEASED } from "@/lib/coaching-sessions/release";

/* ------------------------------------------------------------------ */
/* Shared bits                                                         */

export const chipClass = (on: boolean) =>
  cn(
    "inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border px-3.5 text-[13.5px] transition-colors",
    on ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground hover:bg-muted",
  );

export function newKey() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <div>
        <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
        {hint ? <p className="text-[12px] text-muted-foreground">{hint}</p> : null}
      </div>
      {children}
    </div>
  );
}

export type StaffClient = { id: string; name: string; tier: string | null };

/** The clients this staff member can meet with (RLS: an admin everyone, a coach their own), coaching first. */
export function useStaffClients(enabled = true) {
  return useQuery({
    queryKey: ["meeting-clients"],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<StaffClient[]> => {
      const { data, error } = await (supabase as any)
        .from("clients")
        .select("id, full_name, first_name, preferred_name, service_tier, status")
        .eq("archived", false)
        .order("full_name")
        .limit(2000);
      if (error) throw new Error(error.message);
      return ((data ?? []) as any[])
        .filter((c) => !["Deactivated", "Deleted", "Lead"].includes(String(c.status ?? "")))
        .map((c) => ({ id: c.id, name: (c.full_name || c.preferred_name || c.first_name || "Client").trim(), tier: c.service_tier ?? null }))
        .sort((a, b) => Number(b.tier === "coaching") - Number(a.tier === "coaching") || a.name.localeCompare(b.name));
    },
  });
}

/** Pick a client: search by name, coaching clients first. */
export function ClientPicker({ value, onChange }: { value: StaffClient | null; onChange: (c: StaffClient | null) => void }) {
  const clients = useStaffClients(!value);
  const [query, setQuery] = useState("");
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = clients.data ?? [];
    return (q ? all.filter((c) => c.name.toLowerCase().includes(q)) : all).slice(0, 8);
  }, [clients.data, query]);
  if (value)
    return (
      <div className="flex min-h-11 items-center gap-2 rounded-xl border border-border px-3" data-client-picked>
        <Check className="h-4 w-4 shrink-0 text-success" />
        <span className="min-w-0 flex-1 truncate text-[15px] font-medium">{value.name}</span>
        <Button type="button" size="sm" variant="ghost" className="h-9" onClick={() => onChange(null)}>
          Change
        </Button>
      </div>
    );
  return (
    <div className="space-y-2" data-client-picker>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search clients" className="h-11 pl-9 text-[16px]" />
      </div>
      {clients.isLoading ? (
        <div className="space-y-1.5">
          <Skeleton className="h-10 rounded-lg" />
          <Skeleton className="h-10 rounded-lg" />
        </div>
      ) : clients.error ? (
        <p className="text-[13px] text-destructive">Couldn't load your clients.</p>
      ) : list.length ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {list.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => onChange(c)} className="flex min-h-11 w-full items-center gap-2 px-3 text-left text-[15px] hover:bg-muted">
                <span className="min-w-0 flex-1 truncate">{c.name}</span>
                {c.tier && c.tier !== "coaching" ? <span className="shrink-0 text-[12px] text-muted-foreground">Member</span> : null}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted-foreground">No client matches “{query}”.</p>
      )}
    </div>
  );
}

/** One client's events and recent calls (shared by the create and log sheets). */
export function useMeetingOptions(clientId: string | null | undefined) {
  const read = useServerFn(clientMeetingOptionsFn);
  return useQuery({
    queryKey: meetingOptionsKey(clientId ?? ""),
    enabled: CALLS_MEETINGS_RELEASED && !!clientId,
    staleTime: 60_000,
    queryFn: () => read({ data: { clientId: clientId! } }),
  });
}

const dayWords = (iso: string | null) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-CA", { month: "short", day: "numeric", timeZone: "UTC" }) : "";

export function eventLine(e: SessionEvent) {
  return [dayWords(e.date), e.phase, e.daysOut != null ? (e.daysOut === 0 ? "today" : e.daysOut > 0 ? `in ${e.daysOut} days` : `${-e.daysOut} days ago`) : null]
    .filter(Boolean)
    .join(" · ");
}

export function CreateMeetingSheet({
  open, onOpenChange, clientId, clientName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId?: string | null;
  clientName?: string | null;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet open={open} onOpenChange={(next) => { if (!busy) onOpenChange(next); }}>
      <SheetContent side="bottom" swipeToClose={!busy} className="max-h-[92svh] overflow-y-auto rounded-t-2xl sm:mx-auto sm:max-w-xl">
        {open ? (
          <CreateBody
            fixedClient={clientId ? { id: clientId, name: clientName?.trim() || "This client", tier: null } : null}
            onPending={setBusy}
            onDone={() => onOpenChange(false)}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function CreateBody({ fixedClient, onPending, onDone }: {
  fixedClient: StaffClient | null;
  onPending: (busy: boolean) => void;
  onDone: () => void;
}) {
  const createMeeting = useServerFn(createMeetingFn);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [client, setClient] = useState<StaffClient | null>(fixedClient);
  const [customize, setCustomize] = useState(false);
  const [direction, setDirection] = useState("");
  const [topic, setTopic] = useState<(typeof MEETING_TOPICS)[number]>();
  const [eventKey, setEventKey] = useState<string>();
  const [minutes, setMinutes] = useState("");
  const [manual, setManual] = useState(false);
  const [error, setError] = useState("");
  const [requestId, setRequestId] = useState(newKey);
  const options = useMeetingOptions(customize ? client?.id : null);
  const voice = useCoachVoice(
    (text) => setDirection((prev) => [prev.trim(), text].filter(Boolean).join("\n").slice(0, 4000)),
    "meeting",
    client?.id,
  );
  const validMinutes = !minutes || (Number.isInteger(Number(minutes)) && Number(minutes) >= 5 && Number(minutes) <= 120);
  const ready = !!client && direction.trim().length >= 2 && validMinutes && !voice.recording && !voice.hearing;
  const create = useSingleFlight(async () => {
    if (!client || !ready) return;
    onPending(true);
    setError("");
    try {
      const r = await createMeeting({ data: {
        clientId: client.id, requestId, direction,
        overrides: {
          topic, eventKey: eventKey === "none" ? null : eventKey,
          minutes: minutes ? Number(minutes) : undefined, manual,
        },
      } });
      void qc.invalidateQueries({ queryKey: meetingsWorkspaceKey });
      void qc.invalidateQueries({ queryKey: meetingsKey(client.id) });
      void qc.invalidateQueries({ queryKey: ["meetings-board"] });
      toast.success("Meeting ready");
      void navigate({ to: "/admin/meetings/$sessionId", params: { sessionId: r.id } });
      onDone();
    } catch (e) {
      setError((e as Error)?.message || "Couldn't create the meeting. Try again.");
    } finally {
      onPending(false);
    }
  });
  return (
    <>
      <SheetHeader>
        <SheetTitle>Create meeting</SheetTitle>
        <SheetDescription className="sr-only">Prepare a meeting with Cleo</SheetDescription>
      </SheetHeader>
      <form className="mt-4 space-y-4 pb-4" onSubmit={(e) => { e.preventDefault(); void create.run(); }} data-create-meeting>
        <fieldset disabled={create.pending} className="space-y-4">
          {fixedClient ? null : (
            <Field label="Client">
              <ClientPicker value={client} onChange={(value) => {
                setClient(value);
                setEventKey(undefined);
                setRequestId(newKey());
                setError("");
              }} />
            </Field>
          )}
          <div className="space-y-2">
            <label htmlFor="meeting-direction" className="text-sm font-medium">What do you want to cover?</label>
            <div className="relative">
              <Textarea id="meeting-direction" value={direction} onChange={(e) => setDirection(e.target.value)}
                maxLength={4000} rows={4} className="resize-y pr-12 text-base" />
              {client && !manual ? (
                <VoiceButton voice={voice} className="absolute bottom-2 right-2" disabled={create.pending} />
              ) : null}
            </div>
            <VoiceStatus voice={voice} />
          </div>
          <details onToggle={(e) => setCustomize(e.currentTarget.open)} className="rounded-xl border border-border px-3 py-2.5">
            <summary className="cursor-pointer text-sm font-medium">Customize</summary>
            {customize ? (
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-sm">
                  <span>Purpose</span>
                  <select className="h-10 w-full rounded-md border bg-background px-2" value={topic ?? ""} onChange={(e) => {
                    setTopic(MEETING_TOPICS.find((key) => key === e.target.value));
                  }}>
                    <option value="">Auto</option>
                    {MEETING_PURPOSES.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-sm">
                  <span>Duration in minutes</span>
                  <Input type="number" min={5} max={120} value={minutes} placeholder="Auto" onChange={(e) => setMinutes(e.target.value)} />
                </label>
                {client ? (
                  <label className="space-y-1 text-sm sm:col-span-2">
                    <span>Event</span>
                    <select className="h-10 w-full rounded-md border bg-background px-2" value={eventKey ?? ""} onChange={(e) => setEventKey(e.target.value || undefined)}>
                      <option value="">{options.isLoading ? "Auto · loading events…" : "Auto"}</option>
                      <option value="none">No event</option>
                      {options.data?.events.map((event) => <option key={event.key} value={event.key}>
                        {[event.title, eventLine(event)].filter(Boolean).join(" · ")}
                      </option>)}
                    </select>
                  </label>
                ) : null}
                <label className="flex items-center gap-2 text-sm sm:col-span-2">
                  <input type="checkbox" checked={manual} onChange={(e) => setManual(e.target.checked)} disabled={voice.recording || voice.hearing} />
                  Create without Cleo
                </label>
              </div>
            ) : null}
          </details>
        </fieldset>
        {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
        <Button type="submit" className="h-12 w-full" disabled={!ready} loading={create.pending} data-create-meeting-go>
          {create.pending ? "Preparing meeting…" : "Create meeting"}
        </Button>
      </form>
    </>
  );
}
