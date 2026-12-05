import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Check, FileDown, FileSpreadsheet, Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
  confirmMyGameplanFn,
  getMyMeetFn,
  suggestMyGameplanFn,
  tickMyChecklistFn,
} from "@/lib/competition/handling.functions";
import { readGameplan } from "@/lib/competition/gameplan";
import { readRules } from "@/lib/competition/rules";
import { entryTime, isEquipmentCheckEntry, zoneLabel, type TimelineEntry } from "@/lib/competition/event-timeline";
import { getDocumentFile } from "@/lib/documents/documents.functions";
import { fetchDocumentFile } from "@/lib/documents/documents-queries";
import { cn } from "@/lib/utils";
import { MeetOnboarding } from "./meet-onboarding";
import { MeetDayNow, myMeetKey } from "./meet-day-now";
import { GameplanView } from "./gameplan-view";
import { CompetitionPriorities } from "./competition-priorities";
import { GameplanEditor } from "./gameplan-editor";
import { TimelineSection } from "./timeline-section";
import { ChecklistSection, applyChecklistChanges } from "./checklist-section";
import { readinessOf } from "@/lib/competition/prep-checklist";
import { dayWords, StatusWord } from "./prep-ui";
import type { GameplanPdfInput } from "@/lib/competition/gameplan-pdf";

type Tab = "gameplan" | "preparation" | "gameday";
const TABS: Array<[Tab, string]> = [
  ["gameplan", "Gameplan"],
  ["preparation", "Preparation"],
  ["gameday", "Meet Day"],
];

export function AthleteMeet({
  competitionId,
  clientId,
  previewing,
  startOnboarding,
  briefingId,
}: {
  competitionId: string;
  clientId: string | null;
  previewing: boolean;
  startOnboarding?: boolean;
  briefingId?: string | null;
}) {
  const read = useServerFn(getMyMeetFn);
  const getFile = useServerFn(getDocumentFile);
  const confirm = useServerFn(confirmMyGameplanFn);
  const suggest = useServerFn(suggestMyGameplanFn);
  const tickFn = useServerFn(tickMyChecklistFn);
  const qc = useQueryClient();
  const key = briefingId ? [...myMeetKey(competitionId, clientId), briefingId] : myMeetKey(competitionId, clientId);
  const q = useQuery({ queryKey: key, queryFn: () => read({ data: { competitionId, clientId, readOnly: previewing, briefingId } }), staleTime: 15_000 });
  const [selectedTab, setTab] = useState<Tab | null>(null);
  const [editing, setEditing] = useState(false);
  const [onboarding, setOnboarding] = useState<boolean>(!!startOnboarding);
  const [downloadingSpreadsheet, setDownloadingSpreadsheet] = useState(false);
  const refresh = () => { void qc.invalidateQueries({ queryKey: ["my-meet", competitionId] }); void qc.invalidateQueries({ queryKey: ["goals-service-scope"] }); };

  const act = useMutation({
    mutationFn: (f: () => Promise<unknown>) => f(),
    onSuccess: () => refresh(),
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save that"),
  });

  if (q.isLoading) return <Skeleton className="h-40 rounded-2xl" />;
  const m = q.data as any;
  if (!m) return null;
  const c = m.competition;
  const today: string = m.today;
  const meetDay = c.status === "upcoming" && today >= String(c.meet_date) && today <= String(c.meet_end_date ?? c.meet_date);
  const tab = selectedTab ?? (briefingId ? "gameplan" : meetDay ? "gameday" : startOnboarding ? "preparation" : "gameplan");
  const needsOnboarding = !!m.handling && m.handling.status !== "cancelled" && (!m.infoComplete || !m.handling.termsAcceptedAt);
  const showWizard = onboarding && c.status === "upcoming";
  const plan = m.plan ? readGameplan(m.plan.doc) : null;
  const rules = readRules(c.rules, c.federation);

  const saved = m.briefing;
  const guide: NonNullable<typeof q.data>["guide"] = m.guide;
  const event = saved?.event ?? c;
  const schedule = guide?.timeline ?? saved?.timeline ?? m.timeline;
  const checklist = guide?.checklist ?? saved?.checklist ?? m.checklist;
  const atAGlance = ["arrive", "weigh_in", "session", "event_start"].flatMap(key => {
    const entry = schedule.entries.find((item: import("@/lib/competition/event-timeline").TimelineEntry) => item.key === key);
    return entry ? [entry] : [];
  });

  const exportInput = (): GameplanPdfInput | null => {
    if (!plan) return null;
    return guide ?? {
      athlete: m.client.name,
      meet: event.name,
      date: String(event.meet_date),
      location: event.location ?? null,
      session: event.session_label,
      sessionStart: event.lifting_start,
      sessionConfirmed: event.sessionConfirmed ?? c.schedule?.verified?.lifting_start,
      flight: event.flight,
      category: event.division,
      weightClass: event.weight_class,
      incrementKg: event.rules?.incrementKg ?? rules.incrementKg,
      zone: event.timezone ? zoneLabel(saved?.tz ?? m.tz, new Date(`${event.meet_date}T12:00:00Z`)) : "Venue time zone to confirm",
      version: m.plan.version,
      status: "shared",
      approvedAt: m.plan.approvedAt,
      updatedAt: m.plan.approvedAt,
      plan,
      timeline: schedule,
      checklist,
    };
  };

  const pdf = async () => {
    const input = exportInput();
    if (!input) return;
    const { makeAndDeliverPdf } = await import("@/lib/pdf/deliver");
    const { buildGameplanPdf, gameplanFileName } = await import("@/lib/competition/gameplan-pdf");
    await makeAndDeliverPdf("Gameplan", async () => {
      // A previously filed PDF can predate the weigh-in equipment window.
      const savedEntries: TimelineEntry[] = saved?.timeline?.entries ?? [];
      const needsCurrentEquipmentWindow = saved && input.timeline.entries.some(entry =>
        isEquipmentCheckEntry(entry.key) &&
        savedEntries.find(item => item.key === entry.key)?.note !== entry.note);
      if (!m.currentShared && !needsCurrentEquipmentWindow && m.approvedPdfId && navigator.onLine) {
        try {
          const saved = await getFile({ data: { id: m.approvedPdfId, download: true } });
          if (saved.ok) return await fetchDocumentFile(saved.url, gameplanFileName(input), saved.mime);
        } catch { /* The same version is available locally. */ }
      }
      return buildGameplanPdf(input);
    });
  };

  const spreadsheet = async () => {
    const input = exportInput();
    if (!input || downloadingSpreadsheet) return;
    setDownloadingSpreadsheet(true);
    try {
      const { deliverGameplanSpreadsheet } = await import("@/lib/competition/gameplan-spreadsheet");
      await deliverGameplanSpreadsheet(input);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't download the spreadsheet.");
    } finally {
      setDownloadingSpreadsheet(false);
    }
  };

  if (showWizard)
    return (
      <MeetOnboarding
        meet={m}
        previewing={previewing}
        onDone={() => {
          setOnboarding(false);
          if (!previewing) refresh();
        }}
        onClose={() => setOnboarding(false)}
      />
    );

  return (
    <div className="space-y-3" data-athlete-meet>

      <nav className="flex gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" aria-label="Meet preparation">
        {TABS.map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => {
              setTab(k);
              setEditing(false);
            }}
            className={cn("h-9 shrink-0 rounded-full px-3 text-[13px]", tab === k ? "bg-secondary font-medium" : "text-muted-foreground")}
            aria-current={tab === k ? "page" : undefined}
          >
            {label}
          </button>
        ))}
      </nav>

      {tab === "preparation" && c.status === "upcoming" ? (
        <div className="flex flex-wrap items-center gap-2">
          {m.next ? <p className="flex-1 text-sm" data-athlete-next>{m.next.label} · {m.next.when}</p> : null}
          <Button size="sm" variant="outline" onClick={() => setOnboarding(true)} data-update-meet-info>
            <Pencil className="h-4 w-4" /> {needsOnboarding ? "Complete handling setup" : m.infoComplete ? "Update meet details" : "Add meet details"}
          </Button>
        </div>
      ) : null}
      {tab === "gameday" ? (
        <>
          {meetDay ? <MeetDayNow competitionId={competitionId} clientId={clientId} who="athlete" /> : null}
          <TimelineSection timeline={m.timeline} tz={m.tz} today={today} />
        </>
      ) : null}

      {tab === "gameplan" ? (
        editing && plan && m.plan ? (
          <GameplanEditor
            initial={plan}
            rules={rules}
            who="athlete"
            saving={act.isPending}
            onCancel={() => setEditing(false)}
            onSave={(p, _mode, note) =>
              act.mutate(async () => {
                await suggest({ data: { competitionId, basedOn: m.plan.id, plan: p as any, note: note ?? null } });
                setEditing(false);
                toast.success("Sent. Your plan stays as it is until it's approved.");
              })
            }
          />
        ) : plan ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-card p-3">
              <p className="min-w-0 flex-1 text-[13px] text-muted-foreground">
                <strong className="block text-foreground">Meet Day Briefing</strong>
                Version {m.plan.version} · finalized {dayWords(String(m.plan.approvedAt).slice(0, 10))}
              </p>
              <Button size="sm" variant="ghost" onClick={() => void pdf()} aria-label="Download PDF" data-athlete-pdf>
                <FileDown className="h-4 w-4" /> Download PDF
              </Button>
              <Button size="sm" variant="ghost" loading={downloadingSpreadsheet} onClick={() => void spreadsheet()} data-athlete-spreadsheet>
                <FileSpreadsheet className="h-4 w-4" /> Download spreadsheet
              </Button>
              {!previewing && c.status === "upcoming" && m.currentShared ? (
                <Button size="sm" variant="ghost" onClick={() => setEditing(true)} data-suggest-change>
                  Suggest a change
                </Button>
              ) : null}
            </div>
            {m.mySuggestion ? (
              <p className="rounded-2xl border border-border p-3 text-[13px] text-muted-foreground" data-my-suggestion>
                Your suggested change is waiting for approval: {(m.mySuggestion.changes ?? []).map((x: any) => x.text).slice(0, 2).join("; ")}
              </p>
            ) : null}
            <section className="space-y-2 rounded-xl border px-3 py-2 text-sm" aria-label="Meet details">
              <p className="font-medium">{event.location || "Venue to confirm"}</p>
              <p className="text-xs text-muted-foreground">{[event.federation, event.division, event.weight_class, event.session_label,
                event.flight ? `Flight ${event.flight}` : null, guide?.zone].filter(Boolean).join(" · ")}</p>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {atAGlance.map(entry => <div key={entry.key}>
                  <dt className="text-xs text-muted-foreground">{entry.label}</dt>
                  <dd className="font-medium">{entryTime(entry)} <StatusWord status={entry.status} /></dd>
                </div>)}
                <div><dt className="text-xs text-muted-foreground">Registration</dt><dd className="font-medium">
                  {guide?.registration === "registered" ? "Confirmed" : guide?.registration === "not_registered" ? "Action required" : "To confirm"}
                </dd></div>
              </dl>
            </section>
            <GameplanView plan={plan} incrementKg={guide?.incrementKg ?? rules.incrementKg} compact
              timeline={schedule} opportunities={saved?.targets?.filter((target: import("@/lib/competition/record-opportunities").CompetitionTarget) => target.status === "verified")} />
            {plan.priorities?.length || saved?.targets?.length ? <CompetitionPriorities
              values={plan.priorities ?? []} targets={saved?.targets} /> : null}
            <details className="rounded-xl border px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">Full schedule and instructions</summary>
              <div className="mt-2"><TimelineSection timeline={schedule} tz={saved?.tz ?? m.tz} today={today} compact /></div>
            </details>
            <details className="rounded-xl border px-3 py-2 text-sm">
              <summary className="cursor-pointer font-medium">Preparation checklist</summary>
              <ul className="mt-2 space-y-1">{checklist.filter((item: import("@/lib/competition/prep-checklist").PrepItem) =>
                item.state !== "na" && item.priority !== "optional" || item.key === "rack_heights").map((item: import("@/lib/competition/prep-checklist").PrepItem) =>
                <li key={item.key}>{item.label} <span className="text-muted-foreground">· {item.state === "done" ? "Ready" : `To confirm · ${dayWords(item.due)}`}</span></li>)}</ul>
            </details>
            {m.plan.confirmedAt ? (
              <p className="flex items-center justify-center gap-1 text-[13px] text-success">
                <Check className="h-4 w-4" /> You confirmed this version
              </p>
            ) : c.status === "upcoming" && m.currentShared && !m.hasMeetReview ? (
              <Button
                className="w-full"
                loading={act.isPending}
                disabled={previewing}
                onClick={() =>
                  act.mutate(async () => {
                    await confirm({ data: { competitionId, versionId: m.plan.id } });
                    toast.success("Confirmed");
                  })
                }
                data-confirm-gameplan
              >
                {previewing ? "They confirm it here" : "Looks good, confirm"}
              </Button>
            ) : null}
            <p className="text-center text-[12px] text-muted-foreground">Saved on this phone, so it opens at the venue without signal.</p>
          </div>
        ) : (
          <p className="rounded-2xl border border-dashed border-border p-4 text-[14px] text-muted-foreground">
            Your coach’s shared briefing will appear here.
          </p>
        )
      ) : null}

      {tab === "preparation" ? (
        <ChecklistSection
          key={competitionId}
          competitionId={competitionId}
          items={m.checklist}
          readiness={m.readiness}
          today={today}
          who="athlete"
          onTick={previewing || c.status !== "upcoming" ? undefined : async (k, state) => {
            await tickFn({ data: { competitionId, key: k, state } });
            const prefix = ["my-meet", competitionId];
            await qc.cancelQueries({ queryKey: prefix });
            qc.setQueriesData<NonNullable<typeof q.data>>({ queryKey: prefix }, (old: typeof q.data) => {
              if (!old?.checklist) return old;
              const checklist = applyChecklistChanges(old.checklist, [{ key: k, state }]);
              return { ...old, checklist, readiness: readinessOf(checklist, old.today) };
            });
            // The confirmed cache is already updated; don't block the next tap on a full reload.
            void qc.invalidateQueries({ queryKey: prefix });
            void qc.invalidateQueries({ queryKey: ["goals-service-scope"] });
          }}
        />
      ) : null}
    </div>
  );
}
