import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Check, FileDown, Pencil } from "lucide-react";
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
import { zoneLabel } from "@/lib/competition/event-timeline";
import { getDocumentFile } from "@/lib/documents/documents.functions";
import { fetchDocumentFile } from "@/lib/documents/documents-queries";
import { cn } from "@/lib/utils";
import { MeetOnboarding } from "./meet-onboarding";
import { MeetDayNow, myMeetKey } from "./meet-day-now";
import { GameplanView } from "./gameplan-view";
import { GameplanEditor } from "./gameplan-editor";
import { TimelineSection } from "./timeline-section";
import { ChecklistSection, applyChecklistChanges } from "./checklist-section";
import { readinessOf } from "@/lib/competition/prep-checklist";
import { dayWords } from "./prep-ui";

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
}: {
  competitionId: string;
  clientId: string | null;
  previewing: boolean;
  startOnboarding?: boolean;
}) {
  const read = useServerFn(getMyMeetFn);
  const getFile = useServerFn(getDocumentFile);
  const confirm = useServerFn(confirmMyGameplanFn);
  const suggest = useServerFn(suggestMyGameplanFn);
  const tickFn = useServerFn(tickMyChecklistFn);
  const qc = useQueryClient();
  const key = myMeetKey(competitionId, clientId);
  const q = useQuery({ queryKey: key, queryFn: () => read({ data: { competitionId, clientId, readOnly: previewing } }), staleTime: 60_000 });
  const [selectedTab, setTab] = useState<Tab | null>(null);
  const [editing, setEditing] = useState(false);
  const [onboarding, setOnboarding] = useState<boolean>(!!startOnboarding);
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
  const tab = selectedTab ?? (meetDay ? "gameday" : startOnboarding ? "preparation" : "gameplan");
  const needsOnboarding = !!m.handling && m.handling.status !== "cancelled" && (!m.infoComplete || !m.handling.termsAcceptedAt);
  const showWizard = (onboarding || (!previewing && needsOnboarding)) && c.status === "upcoming";
  const plan = m.plan ? readGameplan(m.plan.doc) : null;
  const rules = readRules(c.rules, c.federation);

  const pdf = async () => {
    if (!plan) return;
    const { makeAndDeliverPdf } = await import("@/lib/pdf/deliver");
    const { buildGameplanPdf, gameplanFileName } = await import("@/lib/competition/gameplan-pdf");
    await makeAndDeliverPdf("Gameplan", async () => {
      const input = {
        athlete: m.client.name,
        meet: c.name,
        date: String(c.meet_date),
        location: c.location ?? null,
        session: c.session_label,
        sessionStart: c.lifting_start,
        sessionConfirmed: c.schedule?.verified?.lifting_start,
        flight: c.flight,
        category: c.division,
        weightClass: c.weight_class,
        incrementKg: rules.incrementKg,
        zone: c.timezone ? zoneLabel(m.tz, new Date(`${c.meet_date}T12:00:00Z`)) : "Venue time zone to confirm",
        version: m.plan.version,
        status: "approved" as const,
        approvedAt: m.plan.approvedAt,
        updatedAt: m.plan.approvedAt,
        plan,
        timeline: m.timeline,
        checklist: m.checklist,
      };
      if (m.approvedPdfId && navigator.onLine) {
        try {
          const saved = await getFile({ data: { id: m.approvedPdfId, download: true } });
          if (saved.ok) return await fetchDocumentFile(saved.url, gameplanFileName(input), saved.mime);
        } catch { /* The same version is available locally. */ }
      }
      return buildGameplanPdf(input);
    });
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
        onClose={needsOnboarding && !previewing ? undefined : () => setOnboarding(false)}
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
            <Pencil className="h-4 w-4" /> {m.infoComplete ? "Update meet details" : "Add meet details"}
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
                Version {m.plan.version} · approved {dayWords(String(m.plan.approvedAt).slice(0, 10))}
              </p>
              <Button size="sm" variant="ghost" onClick={() => void pdf()} aria-label="Download PDF" data-athlete-pdf>
                <FileDown className="h-4 w-4" /> Download PDF
              </Button>
              {!previewing && c.status === "upcoming" ? (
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
            <GameplanView plan={plan} incrementKg={rules.incrementKg} compact />
            {m.plan.confirmedAt ? (
              <p className="flex items-center justify-center gap-1 text-[13px] text-success">
                <Check className="h-4 w-4" /> You confirmed this version
              </p>
            ) : c.status === "upcoming" ? (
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
            Your gameplan shows up here once it's approved.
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
