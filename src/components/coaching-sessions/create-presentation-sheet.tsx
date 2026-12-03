/**
 * Create a presentation (Calls & Meetings, Dec 2 2026): a meeting made ahead
 * of booking it, with its plan and its slides, for one client. Who, what it's
 * for (one of their events, a purpose, or the coach's words), which slides it
 * starts from, how long, and the coach's private notes; then it opens in the
 * deck editor. Nothing is booked or sent: Book it later from the workspace.
 * The client picker is shared with Log past meeting.
 */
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
import { prepareSessionFn } from "@/lib/coaching-sessions/sessions.functions";
import { clientMeetingOptionsFn } from "@/lib/coaching-sessions/workspace.functions";
import { updateDeckFn } from "@/lib/coaching-sessions/deck.functions";
import { DECK_TEMPLATES, DECK_TEMPLATE_KEYS, templateForPurpose, type DeckTemplateKey } from "@/lib/coaching-sessions/deck";
import { MEETING_PURPOSES, type MeetingPurpose } from "@/lib/coaching-sessions/meeting-forms";
import type { SessionEvent } from "@/lib/coaching-sessions/events";
import { meetingOptionsKey, meetingsKey, meetingsWorkspaceKey } from "./keys";

/* ------------------------------------------------------------------ */
/* Shared bits                                                         */

export const chipClass = (on: boolean) =>
  cn(
    "inline-flex min-h-10 max-w-full items-center gap-1.5 rounded-full border px-3.5 text-[13.5px] transition-colors",
    on ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground hover:bg-muted",
  );

export const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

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
    enabled: !!clientId,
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

const LENGTHS = [10, 15, 20, 30, 45, 60] as const;

/** The longest title a meeting takes (prepareSession's customTitle); "Something else" is held to it. */
export const CUSTOM_PURPOSE_MAX = 160;

/** The title a presentation is made with: its event's (none here), else what it's for, always one the server takes. */
export function presentationTitle(purposeLabel: string, hasEvent: boolean): string | null {
  if (hasEvent) return null;
  return purposeLabel.trim().slice(0, CUSTOM_PURPOSE_MAX).trim() || "General meeting";
}

/* ------------------------------------------------------------------ */

export function CreatePresentationSheet({
  open,
  onOpenChange,
  clientId,
  clientName,
  defaults,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** a client already chosen (their Meetings tab) */
  clientId?: string | null;
  clientName?: string | null;
  defaults?: { purpose?: MeetingPurpose | null; minutes?: number | null; eventKey?: string | null };
  /** instead of opening the deck editor */
  onCreated?: (sessionId: string) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" swipeToClose className="max-h-[92svh] overflow-y-auto rounded-t-2xl sm:mx-auto sm:max-w-xl">
        {open ? (
          <CreateBody
            fixedClient={clientId ? { id: clientId, name: clientName?.trim() || "This client", tier: null } : null}
            defaults={defaults}
            onDone={(id) => {
              onOpenChange(false);
              onCreated?.(id);
            }}
            navigateAfter={!onCreated}
          />
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function CreateBody({
  fixedClient,
  defaults,
  onDone,
  navigateAfter,
}: {
  fixedClient: StaffClient | null;
  defaults?: { purpose?: MeetingPurpose | null; minutes?: number | null; eventKey?: string | null };
  onDone: (id: string) => void;
  navigateAfter: boolean;
}) {
  const prepare = useServerFn(prepareSessionFn);
  const updateDeck = useServerFn(updateDeckFn);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [client, setClient] = useState<StaffClient | null>(fixedClient);
  const options = useMeetingOptions(client?.id);
  const ahead = (options.data?.events ?? []).filter((e) => e.daysOut == null || e.daysOut >= 0);
  const [eventKey, setEventKey] = useState<string | null>(defaults?.eventKey ?? null);
  const event = ahead.find((e) => e.key === eventKey) ?? null;
  const [purpose, setPurpose] = useState<MeetingPurpose | "custom">(defaults?.purpose ?? "progress_review");
  const [custom, setCustom] = useState("");
  const [template, setTemplate] = useState<DeckTemplateKey | null>(null);
  const [minutes, setMinutes] = useState<number>(defaults?.minutes ?? 20);
  const [notes, setNotes] = useState("");
  const key = useMemo(newKey, []);

  const purposeLabel = purpose === "custom" ? custom.trim() : MEETING_PURPOSES.find((p) => p.key === purpose)?.label ?? "General";
  const autoTemplate = templateForPurpose(purpose === "custom" ? custom : purpose, event?.kind ?? null);
  const chosenTemplate = template ?? autoTemplate;
  const ready = !!client && (purpose !== "custom" || custom.trim().length >= 2);

  const create = useSingleFlight(async () => {
    if (!client || !ready) return;
    try {
      const r = await prepare({
        data: {
          clientId: client.id,
          eventKey: event?.key ?? null,
          customTitle: presentationTitle(purposeLabel, !!event),
          format: minutes <= 10 ? "touch_base" : "call",
          minutes,
          coachNotes: notes.trim() || null,
          priorities: [],
          purpose: purposeLabel || null,
          key,
        },
      });
      // the slides follow what it's for unless the coach picked others
      if (!r.existing && chosenTemplate !== templateForPurpose(purposeLabel, event?.kind ?? null)) {
        await updateDeck({ data: { sessionId: r.id, ops: [{ op: "template", key: chosenTemplate }] } }).catch(() => null);
      }
      void qc.invalidateQueries({ queryKey: meetingsWorkspaceKey });
      void qc.invalidateQueries({ queryKey: meetingsKey(client.id) });
      void qc.invalidateQueries({ queryKey: ["meetings-board"] });
      toast.success("Presentation ready");
      if (navigateAfter) void navigate({ to: "/admin/meetings/$sessionId/deck", params: { sessionId: r.id } });
      onDone(r.id);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't create it");
    }
  });

  return (
    <>
      <SheetHeader>
        <SheetTitle>Create presentation</SheetTitle>
        <SheetDescription>A meeting plan with slides, ready before you book it.</SheetDescription>
      </SheetHeader>
      <div className="mt-4 space-y-5 pb-4" data-create-presentation>
        {fixedClient ? null : (
          <Field label="Client">
            <ClientPicker value={client} onChange={(c) => { setClient(c); setEventKey(null); }} />
          </Field>
        )}
        {client ? (
          <>
            {options.isLoading ? (
              <Skeleton className="h-10 rounded-full" />
            ) : ahead.length ? (
              <Field label="About an event" hint="Optional: pick one of theirs to plan around it">
                <div className="flex flex-wrap gap-2">
                  {ahead.map((e) => (
                    <button
                      key={e.key}
                      type="button"
                      className={chipClass(eventKey === e.key)}
                      onClick={() => {
                        const on = eventKey !== e.key;
                        setEventKey(on ? e.key : null);
                        if (on && e.kind === "competition") setPurpose((e.daysOut ?? 99) <= 7 ? "gameday" : "competition_prep");
                      }}
                      title={eventLine(e)}
                    >
                      <span className="truncate">{e.title}</span>
                      {e.daysOut != null ? <span className={cn("text-[12px]", eventKey === e.key ? "text-background/70" : "text-muted-foreground")}>{e.daysOut}d</span> : null}
                    </button>
                  ))}
                </div>
              </Field>
            ) : null}
            <Field label="What it's for">
              <div className="flex flex-wrap gap-2">
                {MEETING_PURPOSES.map((p) => (
                  <button key={p.key} type="button" className={chipClass(purpose === p.key)} onClick={() => setPurpose(p.key)}>
                    {p.label}
                  </button>
                ))}
                <button type="button" className={chipClass(purpose === "custom")} onClick={() => setPurpose("custom")}>
                  Something else
                </button>
              </div>
              {purpose === "custom" ? (
                <Input
                  autoFocus
                  value={custom}
                  maxLength={CUSTOM_PURPOSE_MAX}
                  onChange={(e) => setCustom(e.target.value.slice(0, CUSTOM_PURPOSE_MAX))}
                  placeholder="What the meeting is for"
                  className="h-11 text-[16px]"
                />
              ) : null}
            </Field>
            <Field label="Slides" hint={template ? undefined : "Follows what it's for. Pick another to start from it."}>
              <div className="flex flex-wrap gap-2">
                {DECK_TEMPLATE_KEYS.map((k) => (
                  <button key={k} type="button" className={chipClass(chosenTemplate === k)} onClick={() => setTemplate(k === autoTemplate ? null : k)} title={DECK_TEMPLATES[k].description}>
                    {DECK_TEMPLATES[k].title}
                  </button>
                ))}
              </div>
              <p className="text-[12.5px] text-muted-foreground">{DECK_TEMPLATES[chosenTemplate].description}</p>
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
            <Field label="Your notes" hint="Private: never on the shared screen">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value.slice(0, 4000))} placeholder="Context, concerns, what you want to get to" rows={3} />
            </Field>
          </>
        ) : null}
        <Button className="h-12 w-full" disabled={!ready} loading={create.pending} onClick={() => void create.run()} data-create-presentation-go>
          Create and edit slides
        </Button>
        {!client ? <p className="text-center text-[12.5px] text-muted-foreground">Pick a client first</p> : null}
      </div>
    </>
  );
}
