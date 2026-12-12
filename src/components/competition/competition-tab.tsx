import { displayWeightClass } from "@/lib/competition/rules";
import { useState } from "react";
import { CompetitionPrepLifts } from "@/components/forms/prep-lift-review";
import { planEventsKey } from "@/components/clients/plan-event-timeline";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import { CalendarClock, Check, ChevronDown, ChevronRight, Pencil, Plus, Trophy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { EmptyState, ErrorState } from "@/components/loading";
import { CleoAvatar } from "@/components/summer/cleo-avatar";
import {
  addResourceFn,
  createCompetitionFn,
  getCompetitionWorkspaceFn,
  removeResourceFn,
  retryRewriteFn,
  runMilestoneNowFn,
  saveResultsFn,
  importCompetitionResultsFn,
  setCompetitionStatusFn,
  updateCompetitionFn,
} from "@/lib/competition/competition.functions";
import { MILESTONE_BY_KIND, PHASE_LABEL } from "@/lib/competition/milestones";
import {
  athleteState,
  ATHLETE_STATE_WORD,
  coachState,
  COACH_STATE_WORD,
  type AssessmentRow,
} from "@/lib/competition/lifecycle";
import { OBJECTIVE_LABEL } from "@/lib/competition/types";
import { ordinal } from "@/lib/competition/landscape";
import type { CompetitorRead } from "@/lib/competition/competitor";
import { AssessmentSheet } from "./assessment-sheet";
import {
  RewriteProgressCard,
  useRewriteProgress,
  type RewriteProgress,
} from "./rewrite-progress";
import { rewriteView } from "@/lib/competition/rewrite-progress";
import { CompetitionForm, emptyCompetition, type CompetitionFormValues } from "./competition-form";
import { CompetitionField } from "./competition-field";
import { ForecastTable, Kg } from "./plan-views";
import { cn } from "@/lib/utils";
import { PrepOverview } from "./prep/prep-overview";
import { CompetitionForms } from "./competition-forms";
import { useCompetitionForms } from "./athlete-competition-forms";
import { CleanSportCertificate } from "./prep/clean-sport-certificate";
import { GameplanSection } from "./prep/gameplan-section";
import { TimelineSection } from "./prep/timeline-section";
import { ChecklistSection, applyChecklistChanges } from "./prep/checklist-section";
import { FORM_KEY_FOR, readinessOf, type PrepItem } from "@/lib/competition/prep-checklist";
import { competitionCommand, meetDayEntry } from "@/lib/competition/command-summary";
import { nowInZone, readSchedule } from "@/lib/competition/event-timeline";
import { LIFTS } from "@/lib/competition/gameplan";
import type { PrepRead } from "@/lib/competition/prep.server";
import { LIFT_LABEL } from "@/lib/competition/types";
import { ReadinessWord } from "./prep/prep-ui";
import { HandlingOpportunities } from "./prep/handling-opportunities";
import { HandlingInviteSheet } from "./prep/handling-sheets";
import { RecapCard } from "./prep/recap-card";
import { reviewChangesFn, saveScheduleFn, tickChecklistFn } from "@/lib/competition/handling.functions";
import { GoalSummary } from "@/components/goals/goal-summary";
import { useDocumentDownload } from "@/lib/documents/documents-queries";
import { AthleteIntelCard } from "@/components/athlete-intel/athlete-intel-card";

export const competitionWorkspaceKey = (clientId: string, competitionId: string | null) =>
  ["competition-workspace", clientId, competitionId] as const;

const SECTIONS = [
  ["gameplan", "Gameplan"],
  ["preparation", "Itinerary & Checklist"],
  ["forms", "Forms"],
  ["gameday", "Meet Day"],
] as const;
const FORM_PREP_KEYS = new Set(Object.values(FORM_KEY_FOR));
type Section = (typeof SECTIONS)[number][0];

function sectionParam() {
  const requested = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("section");
  const section: Section =
    requested === "gameday" || requested === "meet-day" ? "gameday"
      : requested === "forms" ? "forms"
      : ["preparation", "timeline", "checklist", "resources"].includes(requested ?? "") ? "preparation"
      : "gameplan";
  return { section, requested };
}

function Details({ id, title, open, children }: { id?: string; title: string; open?: boolean; children: React.ReactNode }) {
  return (
    <details id={id} className="border-t border-border py-2" open={open || undefined}>
      <summary className="cursor-pointer py-1 text-sm font-medium">{title}</summary>
      <div className="mt-2 space-y-3">{children}</div>
    </details>
  );
}

/** a date inside the coming months, short: "Feb 1" (the year only when it isn't this one) */
const shortDate = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00Z`);
  return d.toLocaleDateString("en-CA", {
    month: "short",
    day: "numeric",
    ...(d.getUTCFullYear() !== new Date().getFullYear() &&
    Math.abs(d.getTime() - Date.now()) > 120 * 864e5
      ? { year: "numeric" as const }
      : {}),
    timeZone: "UTC",
  });
};

const fmtDate = (iso: string | null | undefined) =>
  iso
    ? new Date(`${String(iso).slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-CA", {
        weekday: "short",
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      })
    : "";
const fmtWhen = (iso: string | null | undefined) =>
  iso
    ? new Date(iso).toLocaleString("en-CA", {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "";

function urlParam(name: string): string | null {
  if (typeof window === "undefined") return null;
  const v = new URLSearchParams(window.location.search).get(name);
  return v && /^[0-9a-f-]{36}$/i.test(v) ? v : null;
}

export function CompetitionWorkspace({ clientId }: { clientId: string }) {
  const read = useServerFn(getCompetitionWorkspaceFn);
  const qc = useQueryClient();
  const [competitionId, setCompetitionId] = useState<string | null>(() => urlParam("competition"));
  const [assessmentId, setAssessmentId] = useState<string | null>(() => urlParam("assessment"));
  const [entry] = useState(() => ({ ...sectionParam(), formId: urlParam("form") }));
  const [section, setSection] = useState<Section>(entry.section);
  const [handlingNew, setHandlingNew] = useState(false);
  const [certificateMeet, setCertificateMeet] = useState<string | null>(null);
  const [showTimeline, setShowTimeline] = useState(entry.requested === "timeline");
  const [form, setForm] = useState<null | {
    mode: "create" | "edit";
    initial: CompetitionFormValues;
    prepId?: string | null;
    source?: "coach" | "prep" | "plan";
  }>(null);
  const q = useQuery({
    queryKey: competitionWorkspaceKey(clientId, competitionId),
    queryFn: () => read({ data: { clientId, competitionId } }),
    staleTime: 30_000,
  });
  const formsQuery = useCompetitionForms(q.data?.selected?.competition?.id);
  // a competition's target and date are also the goal ledger's (sync triggers): the Goals card reads again
  const invalidate = () => {
    const refresh = qc.invalidateQueries({ queryKey: ["competition-workspace", clientId] });
    void qc.invalidateQueries({ queryKey: ["clients-directory"] });
    void qc.invalidateQueries({ queryKey: planEventsKey(clientId) });
    void qc.invalidateQueries({ queryKey: ["client-goals", clientId] });
    void qc.invalidateQueries({ queryKey: ["competition-roster"] });
    void qc.invalidateQueries({ queryKey: ["documents", "client", clientId] });
    void qc.invalidateQueries({ queryKey: ["prep-competition-results", clientId] });
    return refresh;
  };
  const saveSchedule = useServerFn(saveScheduleFn);
  const tickChecklist = useServerFn(tickChecklistFn);
  const reviewChanges = useServerFn(reviewChangesFn);
  const prepRun = useMutation({
    mutationFn: (f: () => Promise<unknown>) => f(),
    onSuccess: () => invalidate(),
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save it"),
  });
  // what Cleo is writing right now, polled lightly while it's going (rewrite-progress.tsx)
  const rewrite = useRewriteProgress(q.data?.selected?.competition?.id, clientId, setAssessmentId);

  const changeStatus = useServerFn(setCompetitionStatusFn);
  const reopen = useMutation({
    mutationFn: (id: string) => changeStatus({ data: { competitionId: id, status: "upcoming" } }),
    onSuccess: invalidate,
    onError: (error: Error) => toast.error(error.message),
  });
  const create = useServerFn(createCompetitionFn);
  const update = useServerFn(updateCompetitionFn);
  const save = useMutation({
    mutationFn: async (v: CompetitionFormValues) => {
      const fields = { ...v, rules: v.rules as unknown as Record<string, unknown> };
      if (form?.mode === "edit" && q.data?.selected) {
        await update({ data: { competitionId: q.data.selected.competition.id, fields } });
        return { id: q.data.selected.competition.id as string };
      }
      return create({
        data: { clientId, prepId: form?.prepId ?? null, source: form?.source ?? "coach", fields },
      });
    },
    onSuccess: (r) => {
      setForm(null);
      setCompetitionId(r.id);
      invalidate();
      toast.success("Saved. The preparation milestones are scheduled from the meet date.");
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save it"),
  });

  if (q.isLoading) {
    return (
      <div className="space-y-4" data-competition-loading>
        <Skeleton className="h-10 w-64 rounded-xl" />
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-[88px] rounded-2xl" />
          ))}
        </div>
        <Skeleton className="h-48 rounded-2xl" />
      </div>
    );
  }
  if (q.error || !q.data)
    return (
      <ErrorState error={q.error} what="their competitions" onRetry={() => void q.refetch()} />
    );
  const data = q.data as any;

  const formSheet = form ? (
    <CompetitionForm
      open
      title={form.mode === "edit" ? "Edit competition" : "Add a competition"}
      initial={form.initial}
      saving={save.isPending}
      onSave={(v) => save.mutate(v)}
      onClose={() => setForm(null)}
    />
  ) : null;

  if (!data.selected) {
    return (
      <div className="space-y-4" data-competition-empty>
        <EmptyState
          icon={<Trophy className="h-5 w-5" />}
          title="No competition on file"
          detail="Add the meet and Cleo prepares the research, projections, competitors, attempts and game plan on its own schedule, and tells you when something needs you."
          action={
            <Button
              size="sm"
              onClick={() => setForm({ mode: "create", initial: emptyCompetition() })}
            >
              <Plus className="h-4 w-4" /> Add a competition
            </Button>
          }
        />
        <Suggestions
          suggestions={data.suggestions}
          onUse={(s) =>
            setForm({
              mode: "create",
              prepId: s.prepId,
              source: s.source,
              initial: emptyCompetition({
                name: s.name,
                meet_date: s.date,
                federation: s.federation,
                weight_class: s.weightClass,
                division: s.division,
                level: s.level,
                registration:
                  s.registered == null ? "unknown" : s.registered ? "registered" : "not_registered",
              }),
            })
          }
        />
        <HandlingOpportunities clientId={clientId} />
        {formSheet}
      </div>
    );
  }

  const sel = data.selected;
  const comp = sel.competition;
  const historical = comp.status !== "upcoming";
  const prep: PrepRead | null = sel.prep;
  const today = prep?.today ?? nowInZone(comp.timezone).date;
  const schedule = readSchedule(comp.schedule);
  const essentials = prep?.readiness.outstanding.filter(item => item.priority === "critical") ?? [];
  const entryAction = meetDayEntry(comp, today, !!sel.meetLog.length);
  const resultsPending = !historical && !comp.results && today > (comp.meet_end_date ?? comp.meet_date);
  const executionStrategy = comp.execution_plan_id
    ? prep?.plans.versions.find(version => version.id === comp.execution_plan_id)
    : entryAction.state === "live" ? null : prep?.plans.approved;
  const executionPlan = executionStrategy?.plan;
  const command = competitionCommand({ today, entry: entryAction.state, essentials, forms: formsQuery.data,
    finalVersion: prep?.plans.approved?.version, sharedVersion: prep?.plans.shared?.version,
    hasDraft: !!prep?.plans.draft, hasLogin: !!prep?.client.hasLogin });
  const checklistForms = formsQuery.data?.filter(row => row.formType === "meet_checklist") ?? [];
  const checklistStage = checklistForms.some(row => row.status === "needs_review") ? "Checklist response to review"
    : checklistForms.some(row => row.status === "awaiting" || row.status === "in_progress") ? "Checklist awaiting athlete" : undefined;
  const editMeet = () => setForm({ mode: "edit", initial: emptyCompetition({ ...comp, objective: comp.objective ?? null, rules: comp.rules }) });
  const openTimeline = () => { setShowTimeline(true); setSection("gameplan"); };
  const resolvePreparation = (item: PrepItem) => {
    if (item.key === "clean_sport") return { label: "Verify certificate", open: () => setCertificateMeet(comp.id) };
    if (["registered", "meet_details", "weight_class"].includes(item.key)) return { label: "Update meet details", open: editMeet };
    if (["schedule", "weigh_in", "venue"].includes(item.key)) return { label: "Review schedule", open: openTimeline };
    if (["openers", "rack_heights", "warm_ups", "gameplan"].includes(item.key)) return { label: "Review strategy", open: () => setSection("gameplan") };
    if (["documents", "membership"].includes(item.key)) return { label: "View files", open: () => {
      const files = document.getElementById("competition-prep-files");
      if (files instanceof HTMLDetailsElement) {
        files.open = true;
        files.scrollIntoView({ block: "start" });
      }
    } };
  };
  const brief = sel.brief;
  const assessments = sel.assessments as Array<
    AssessmentRow & { headline: string; coach_message: string | null; changes_note: string | null }
  >;
  const reads = new Map<string, CompetitorRead>(
    (brief?.competitors ?? []).map((c: any) => [c.id, c.read]),
  );

  return (
    <div className="min-w-0 space-y-4" data-competition-workspace>
      <Header
        competitions={data.competitions}
        selected={comp}
        onReopen={historical ? () => reopen.mutate(comp.id) : undefined}
        onPick={(id) => {
          setAssessmentId(null);
          setCompetitionId(id);
          setSection("gameplan");
        }}
        onAdd={() => setForm({ mode: "create", initial: emptyCompetition() })}
        onEdit={editMeet}
        summary={<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-border pt-2 text-sm" data-competition-command-summary>
          <div className="min-w-0 space-y-0.5">
            {resultsPending ? <p className="font-medium">Results pending</p> : !historical && prep ? <p><ReadinessWord verdict={prep.readiness.verdict} />
              {essentials.length ? <span className="text-muted-foreground"> · {essentials.length} open {essentials.length === 1 ? "essential" : "essentials"}</span> : null}
            </p> : null}
            <p className="text-xs text-muted-foreground">{resultsPending ? "Import the official results to close this competition." : [prep ? command.plan : "Readiness unavailable",
              formsQuery.isError ? "Forms unavailable" : formsQuery.isPending ? "Checking forms…"
                : [command.review ? `${command.review} to review` : null, command.awaiting ? `${command.awaiting} awaiting athlete` : null].filter(Boolean).join(" · ") || "No forms pending",
            ].filter(Boolean).join(" · ")}</p>
          </div>
          {resultsPending ? <Button size="sm" onClick={() => setSection("gameday")}>Import results</Button> : command.next !== section ? command.next === "gameday" ? <Button variant="outline" size="sm" asChild>
            <Link to="/admin/competition/$competitionId" params={{ competitionId: comp.id }}>{entryAction.label}</Link>
          </Button> : <Button variant="outline" size="sm" onClick={() => setSection(command.next)}>{command.label}</Button> : null}
        </div>}
      />
      {!historical && data.suggestions?.length ? (
        <Suggestions
          compact
          suggestions={data.suggestions}
          onUse={(s) =>
            setForm({
              mode: "create",
              prepId: s.prepId,
              source: s.source,
              initial: emptyCompetition({
                name: s.name,
                meet_date: s.date,
                federation: s.federation,
                weight_class: s.weightClass,
                division: s.division,
                level: s.level,
              }),
            })
          }
        />
      ) : null}

      <nav className="flex gap-1 overflow-x-auto border-b border-border" aria-label="Competition sections">
        {SECTIONS.filter(([key]) => key === "gameplan" || key === "preparation" || (key === "gameday" && (resultsPending || historical))).map(([key, label]) => (
          <Button variant="ghost"
            key={key}
            type="button"
            onClick={() => setSection(key)}
            className={cn(
              "min-h-10 shrink-0 border-b-2 px-2 text-sm sm:px-3",
              section === key ? "border-foreground font-semibold" : "border-transparent text-muted-foreground",
            )}
            aria-current={section === key ? "page" : undefined}
            data-section-tab={key}
          >
            {key === "gameday" ? "Results" : label}
          </Button>
        ))}
      </nav>
      {historical ? <p className="text-sm text-muted-foreground">Historical competition · Read-only</p> : null}
      {sel.prep && (section === "preparation" || section === "forms")
        ? <CompetitionForms key={comp.id} prep={sel.prep} mode={section} readOnly={historical} query={formsQuery}
          initialFormId={section === "forms" && comp.id === competitionId ? entry.formId : null} /> : null}

      {sel.briefError ? (
        <p className="rounded-xl border border-border p-3 text-[13px] text-muted-foreground">
          The live read couldn't be worked out: {sel.briefError}
        </p>
      ) : null}
      {sel.prepError ? (
        <p className="rounded-xl border border-border p-3 text-[13px] text-muted-foreground">
          The preparation read couldn't be worked out: {sel.prepError}
        </p>
      ) : null}

      {section === "gameplan" ? (
        <>
          {sel.prep ? <GameplanSection key={comp.id} prep={sel.prep} readOnly={historical}
            previousMeets={data.competitions.filter((c: any) => ["completed", "archived"].includes(c.status))}
            onChanged={invalidate} onRefresh={async () => (await q.refetch({ throwOnError: true })).data?.selected?.prep ?? null} openHistory={entry.requested === "history"} /> : null}
          <Details title="Projections, field and Cleo evidence" open={["field", "projections", "attempts", "warmups"].includes(entry.requested ?? "")}>
            <fieldset disabled={historical} className="space-y-3">
            <ForecastTable forecast={brief?.forecast} showBasis />
            <GoalSummary clientId={clientId} competitionId={comp.id} compact hideWhenEmpty />
        <CompetitionField
          clientId={clientId}
          competitionId={comp.id}
          competitors={sel.competitors}
          reads={reads}
          landscape={brief?.landscape ?? null}
          research={comp.research ?? null}
          weightClass={comp.weight_class ?? null}
          classOptions={brief?.classOptions ?? []}
        />
        <Timeline
          comp={comp}
          milestones={sel.milestones}
          assessments={assessments}
          rewrite={rewrite}
          onOpen={setAssessmentId}
          onRun={() => {
            invalidate();
            rewrite.refetch();
          }}
        />
            </fieldset>
          </Details>
          <Details title="Assessment and competition history">
        <History
          readOnly={historical}
          clientId={clientId}
          sel={sel}
          competitions={data.competitions}
          onOpen={setAssessmentId}
        />
          </Details>
        </>
      ) : null}
      {section === "preparation" ? (
        <fieldset disabled={historical} className="space-y-3">
          {sel.prep ? <Details title="Competition timeline" open={showTimeline}>
        <fieldset disabled={historical}>
        <TimelineSection
          timeline={sel.prep.timeline}
          tz={sel.prep.tz}
          today={sel.prep.today}
          saving={prepRun.isPending}
          facts={{
            lifting_start: sel.prep.competition.lifting_start ?? null,
            weigh_in_at: sel.prep.competition.weigh_in_at ?? null,
            flight: sel.prep.competition.flight ?? null,
            flights_in_session: sel.prep.competition.flights_in_session ?? null,
            lifters_per_flight: sel.prep.competition.lifters_per_flight ?? null,
            platforms: sel.prep.competition.platforms ?? null,
            timezone: sel.prep.competition.timezone ?? null,
            travelMinutes: sel.prep.competition.schedule?.travelMinutes ?? sel.prep.info?.travel?.minutesToVenue ?? null,
            verified: sel.prep.competition.schedule?.verified ?? {},
          }}
          onSaveFacts={(f) =>
            prepRun.mutate(() =>
              saveSchedule({
                data: {
                  competitionId: comp.id,
                  fields: {
                    lifting_start: f.lifting_start,
                    weigh_in_at: f.weigh_in_at,
                    flight: f.flight,
                    flights_in_session: f.flights_in_session,
                    lifters_per_flight: f.lifters_per_flight,
                    platforms: f.platforms,
                    timezone: f.timezone,
                  },
                  verified: f.verified as any,
                  travelMinutes: f.travelMinutes,
                },
              }),
            )
          }
          onConfirmEntry={(key, at) => prepRun.mutate(() => saveSchedule({ data: { competitionId: comp.id, confirmEntry: { key, at } } }))}
        />
        </fieldset>
          </Details> : null}

          <div className="flex gap-2"><Button variant="outline" size="sm" onClick={() => setSection("forms")}>Forms</Button><Button variant="outline" size="sm" onClick={() => setSection("gameday")}>Actual results & Meet Day</Button></div>
          {sel.prep ? (
        <ChecklistSection
          key={comp.id}
          competitionId={comp.id}
          items={sel.prep.checklist}
          readiness={sel.prep.readiness}
          today={sel.prep.today}
          who="coach"
          resolve={resolvePreparation}
          formStage={item => FORM_PREP_KEYS.has(item.key) ? checklistStage : undefined}
          onTick={async (key, state) => {
            await tickChecklist({ data: { competitionId: comp.id, key, state } });
            const prefix = ["competition-workspace", clientId];
            await qc.cancelQueries({ queryKey: prefix });
            type WorkspaceData = Awaited<ReturnType<typeof read>>;
            qc.setQueriesData<WorkspaceData>({ queryKey: prefix }, (old: WorkspaceData | undefined) => {
              if (!old?.selected?.prep || old.selected.competition?.id !== comp.id) return old;
              const prep = old.selected.prep;
              const checklist = applyChecklistChanges(prep.checklist, [{ key, state }]);
              return { ...old, selected: { ...old.selected, prep: { ...prep, checklist, readiness: readinessOf(checklist, prep.today) } } };
            });
            // The confirmed cache is already updated; don't block the next tap on a full reload.
            void qc.invalidateQueries({ queryKey: prefix });
            void qc.invalidateQueries({ queryKey: planEventsKey(clientId) });
            void qc.invalidateQueries({ queryKey: ["my-meet", comp.id] });
          }}
        />
          ) : null}
          {sel.prep?.changes.length ? (
            <Details title="Athlete updates" open>
              <ul className="space-y-1 text-sm">
                {sel.prep.changes.map((c: any, i: number) => <li key={i}>{c.text}</li>)}
              </ul>
              <Button size="sm" variant="outline" loading={prepRun.isPending} onClick={() =>
                prepRun.mutate(() => reviewChanges({ data: { competitionId: comp.id, applyProposed: false } }))
              }>Mark reviewed</Button>
              {sel.prep.changes.some((c: any) => String(c.key).startsWith("event_")) ? (
                <Button size="sm" variant="ghost" disabled={prepRun.isPending} onClick={() =>
                  prepRun.mutate(() => reviewChanges({ data: { competitionId: comp.id, applyProposed: true } }))
                }>Use proposed times</Button>
              ) : null}
            </Details>
          ) : null}
          <Details id="competition-prep-files" title="Files and resources" open={entry.requested === "resources"}>
            <CompetitionPrepLifts clientId={clientId} competitionId={comp.id} />
        <Resources
          clientId={clientId}
          competitionId={comp.id}
          resources={sel.resources}
          missing={brief?.missing}
        />
            <AthleteIntelCard key={comp.id} clientId={clientId} competitionId={comp.id} athleteFirst={sel.prep?.client?.first ?? "the athlete"} coachName={sel.prep?.handling?.existingCoach?.name ?? null} coachContactOk={sel.prep?.handling?.shareWithCoach === "yes"} onChanged={invalidate} />
          </Details>
          <Details title="Competition handling">
            {sel.prep?.handling ? <PrepOverview prep={sel.prep} onSection={(target) => setSection(target === "checklist" ? "preparation" : "gameplan")} onChanged={invalidate} onReviewChanges={() => prepRun.mutate(() => reviewChanges({ data: { competitionId: comp.id, applyProposed: false } }))} /> : (
              <Button size="sm" variant="outline" onClick={() => setHandlingNew(true)} data-add-handling>Add competition handling</Button>
            )}
            <HandlingOpportunities clientId={clientId} />
          </Details>
        </fieldset>
      ) : null}
      {section === "gameday" ? (
        <div className="space-y-3" data-meet-day-overview={entryAction.state}>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm sm:grid-cols-4">
            <MeetFact label="Venue" value={comp.location} />
            <MeetFact label="Weigh-in" value={comp.weigh_in_at && `${meetClock(comp.weigh_in_at)}${schedule.verified?.weigh_in_at ? "" : " · Unconfirmed"}`} />
            <MeetFact label="Lifting" value={comp.lifting_start && `${meetClock(comp.lifting_start)}${schedule.verified?.lifting_start ? "" : " · Unconfirmed"}`} />
            <MeetFact label="Session" value={[comp.session_label, comp.flight && `Flight ${comp.flight}${schedule.verified?.flight ? "" : " · Unconfirmed"}`].filter(Boolean).join(" · ")} />
          </dl>
          {historical && comp.results ? <div className="rounded-xl border border-border p-4 space-y-3"><p className="font-medium">Competition results</p><div className="grid grid-cols-2 sm:grid-cols-4 gap-3">{(["squat","bench","deadlift","total"] as const).map(lift => <div key={lift}><p className="text-xs capitalize text-muted-foreground">{lift}</p><p className="text-lg font-semibold tabular-nums"><Kg kg={comp.results[lift]} lb={false} /></p></div>)}</div><p className="text-sm text-muted-foreground">{comp.results.bodyweight ? "Weigh-in " + comp.results.bodyweight + " kg" : ""}{comp.results.place ? " · Place " + comp.results.place : ""}</p>{comp.results.source === "opl" && <p className="text-xs text-muted-foreground">Source: OpenPowerlifting</p>}</div> : null}
          {resultsPending ? <ResultsImport key={comp.id} competitionId={comp.id} onSaved={invalidate} /> : null}
          {!historical && !resultsPending && prep ? <div className="space-y-1 text-sm">
            <p className="text-muted-foreground">{executionStrategy ? `${executionStrategy.approved_at ? "Final" : "Working"} v${executionStrategy.version} preferred openers` : "Select a strategy in Meet Day"}</p>
            {executionPlan ? <p className="tabular-nums">{LIFTS.map(lift => {
              const opener = executionPlan.attempts[lift]?.opener;
              return `${LIFT_LABEL[lift]} ${opener == null ? "—" : `${opener} kg`}`;
            }).join(" · ")}</p> : null}
            {essentials.length ? <div className="pt-1">
              <p className="font-medium">Outstanding essentials</p>
              <ul className="text-muted-foreground">
                {essentials.slice(0, 3).map(item => <li key={item.key}>{item.label} · {item.owner === "both" ? "Athlete and coach" : item.owner === "coach" ? "Coach" : "Athlete"}</li>)}
              </ul>
              <Button variant="link" size="sm" className="h-auto px-0" onClick={() => setSection("preparation")}>View preparation{essentials.length > 3 ? ` (${essentials.length})` : ""}</Button>
            </div> : null}
          </div> : null}
          <div>
            <Button asChild data-open-meet-day>
              <Link to="/admin/competition/$competitionId" params={{ competitionId: comp.id }}>
                {resultsPending ? "Review meet-day log" : entryAction.label} <ChevronRight className="h-4 w-4" />
              </Link>
            </Button>
            {(entryAction.state === "preview" || entryAction.state === "ready") ? <p className="mt-1 text-xs text-muted-foreground">Open the workspace to check the strategy. Start live logging when you’re ready.</p> : null}
          </div>
          {sel.prep ? <fieldset disabled={historical}><RecapCard prep={sel.prep} onChanged={invalidate} /></fieldset> : null}
        </div>
      ) : null}

      <AssessmentSheet
        readOnly={historical}
        assessmentId={assessmentId}
        clientId={clientId}
        rewrite={rewrite}
        onOpen={setAssessmentId}
        onClose={() => setAssessmentId(null)}
        newerReleased={
          !!assessmentId && !!assessments.find((a) => a.id === assessmentId)?.superseded_at
        }
      />
      {handlingNew ? (
        <HandlingInviteSheet
          open
          defaults={{ clientId, competitionId: comp.id }}
          onClose={() => setHandlingNew(false)}
          onCreated={() => invalidate()}
        />
      ) : null}
      {certificateMeet === comp.id && sel.prep?.cleanSport ? (
        <CleanSportCertificate competitionId={comp.id} clientId={clientId} certificate={sel.prep.cleanSport}
          onSaved={invalidate} onClose={() => setCertificateMeet(null)} />
      ) : null}
      {formSheet}
    </div>
  );
}

function Card({
  title,
  sub,
  children,
  className,
  action,
}: {
  title: string;
  sub?: string;
  children: React.ReactNode;
  className?: string;
  action?: React.ReactNode;
}) {
  return (
    <section className={cn("rounded-2xl border border-border bg-card p-4", className)}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h3 className="text-[16px] font-semibold">{title}</h3>
          {sub ? <p className="text-[12px] text-muted-foreground">{sub}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function meetClock(value: string): string {
  const [h, m] = value.split(":").map(Number);
  return Number.isInteger(h) && Number.isInteger(m) && h >= 0 && h < 24 && m >= 0 && m < 60
    ? `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`
    : value;
}

function MeetFact({ label, value }: { label: string; value?: string | null }) {
  return <div><dt className="text-xs text-muted-foreground">{label}</dt><dd>{value || "To confirm"}</dd></div>;
}

function Header({
  competitions,
  selected,
  onPick,
  onAdd,
  onEdit,
  onReopen,
  summary,
}: {
  competitions: any[];
  selected: any;
  onPick: (id: string) => void;
  onAdd: () => void;
  onEdit: () => void;
  onReopen?: () => void;
  summary: React.ReactNode;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const current = competitions.find(c => c.status === "upcoming" && c.is_primary)
    ?? [...competitions].filter(c => c.status === "upcoming").sort((a, b) => String(a.meet_date).localeCompare(String(b.meet_date)))[0];
  const groups = [
    { label: "Current competition", items: current ? [current] : [] },
    { label: "Upcoming", items: competitions.filter(c => c.status === "upcoming" && c.id !== current?.id).sort((a, b) => String(a.meet_date).localeCompare(String(b.meet_date))) },
    { label: "Previous competitions", items: competitions.filter(c => c.status !== "upcoming") },
  ];
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-[20px] font-semibold leading-tight">{selected.name}</h2>
          {selected.status !== "upcoming" ? (
            <span className="rounded-full border border-border px-2 py-0.5 text-[11px] capitalize text-muted-foreground">
              {selected.status}
            </span>
          ) : null}
        </div>
        <p className="mt-0.5 text-[13px] text-muted-foreground">
          {[
            fmtDate(selected.meet_date),
            selected.federation,
            displayWeightClass(selected.weight_class),
            selected.division,
            selected.equipment_event,
            selected.level ? `${selected.level[0].toUpperCase()}${selected.level.slice(1)}` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <p className="mt-1 text-[13px] text-muted-foreground" data-meet-logistics-summary>
          {[
            selected.session_label,
            selected.flight ? `Flight ${selected.flight}` : null,
            selected.weigh_in_at ? `Weigh-in ${meetClock(selected.weigh_in_at)}` : null,
            selected.lifting_start ? `Lifting ${meetClock(selected.lifting_start)}` : null,
            selected.location,
          ].filter(Boolean).join(" · ")}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => setPickerOpen(true)} aria-label="Switch competition">
          Competitions <ChevronDown className="h-4 w-4" />
        </Button>
        {onReopen ? <Button size="sm" variant="outline" onClick={onReopen}>Reopen competition</Button> :
          <Button size="sm" variant="outline" onClick={onEdit} aria-label="Edit competition"><Pencil className="h-4 w-4" /></Button>}
      </div>
      <div className="basis-full">{summary}</div>
      <Sheet open={pickerOpen} onOpenChange={setPickerOpen}>
        <SheetContent side="bottom" className="max-h-[80dvh] overflow-y-auto rounded-t-2xl pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <SheetHeader>
            <SheetTitle>Competitions</SheetTitle>
            <SheetDescription>Choose the meet you want to review.</SheetDescription>
          </SheetHeader>
          <div className="mt-3 space-y-4" data-competition-picker>
            {groups.filter((g) => g.items.length).map((g) => (
              <section key={g.label}>
                <h3 className="mb-1 text-xs font-medium text-muted-foreground">{g.label}</h3>
                <div className="divide-y divide-border">
                  {g.items.map((c) => (
                    <button key={c.id} type="button" aria-pressed={c.id === selected.id} onClick={() => { setPickerOpen(false); onPick(c.id); }} className="flex min-h-12 w-full items-center gap-3 py-3 text-left">
                      <Trophy className="h-4 w-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="block break-words text-sm font-medium">{c.name}</span>
                        <span className="block text-xs text-muted-foreground">{[fmtDate(c.meet_date), displayWeightClass(c.weight_class), c.status !== "upcoming" ? c.status : null].filter(Boolean).join(" · ")}</span>
                      </span>
                      {c.id === selected.id ? <Check className="h-4 w-4 shrink-0 text-success" /> : null}
                    </button>
                  ))}
                </div>
              </section>
            ))}
            <Button size="sm" variant="outline" onClick={() => { setPickerOpen(false); onAdd(); }}>
              <Plus className="h-4 w-4" /> Start new competition prep
            </Button>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Suggestions({
  suggestions,
  onUse,
  compact = false,
}: {
  suggestions: any[];
  onUse: (s: any) => void;
  compact?: boolean;
}) {
  if (!suggestions?.length) return null;
  return (
    <div
      className={cn("rounded-2xl border border-border p-3", compact ? "bg-muted/30" : "bg-card")}
      data-competition-suggestions
    >
      <div className="flex items-center gap-2 text-[13px] font-medium">
        <CleoAvatar size="sm" /> Cleo found{" "}
        {suggestions.length === 1 ? "a meet" : `${suggestions.length} meets`} on file
      </div>
      <ul className="mt-2 space-y-1.5">
        {suggestions.map((s) => (
          <li key={s.key} className="flex flex-wrap items-center justify-between gap-2 text-[14px]">
            <span>
              {s.name}{" "}
              <span className="text-muted-foreground">
                · {fmtDate(s.date)} ·{" "}
                {s.source === "prep" ? "their meet prep" : "their competition plan"}
              </span>
            </span>
            <Button size="sm" variant="outline" onClick={() => onUse(s)}>
              Set it up
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function MissingInfo({
  missing,
}: {
  missing: { essential: string[]; improves: string[]; optional: string[]; retrieved: string[] };
}) {
  const groups: Array<[string, string[], string]> = [
    ["Essential", missing.essential, "bg-destructive"],
    ["Would sharpen the strategy", missing.improves, "bg-warning"],
    ["Optional", missing.optional, "bg-muted-foreground/50"],
    ["Already retrieved", missing.retrieved, "bg-success"],
  ];
  if (!groups.some(([, xs]) => xs.length)) return null;
  return (
    <Card title="Information" sub="Only what can't be read from the app is asked of you">
      <div className="grid gap-4 sm:grid-cols-2">
        {groups.map(([title, items, dot]) =>
          items.length ? (
            <div key={title}>
              <p className="text-[12px] font-medium text-muted-foreground">{title}</p>
              <ul className="mt-1 space-y-1 text-[14px]">
                {items.map((x, i) => (
                  <li key={i} className="flex gap-2">
                    <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", dot)} />
                    <span>{x}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null,
        )}
      </div>
    </Card>
  );
}

function Timeline({
  comp,
  milestones,
  assessments,
  rewrite,
  onOpen,
  onRun,
}: {
  comp: any;
  milestones: any[];
  assessments: any[];
  rewrite: RewriteProgress;
  onOpen: (id: string) => void;
  onRun: () => void;
}) {
  const run = useServerFn(runMilestoneNowFn);
  const retry = useServerFn(retryRewriteFn);
  const go = useMutation({
    // a stopped one starts again keeping what Cleo already finished; a scheduled one is written now
    mutationFn: async (m: { id: string; kind: any; status: string }) => {
      if (m.status === "failed") await retry({ data: { competitionId: comp.id, milestoneId: m.id } });
      else await run({ data: { competitionId: comp.id, kind: m.kind } });
    },
    onSuccess: () => {
      onRun();
      toast.success("Queued for Cleo");
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't queue it"),
  });
  const liveById = new Map((rewrite.data?.live ?? []).map((l) => [l.milestoneId, l]));
  const rows = [...milestones].sort((a, b) => String(a.due_on).localeCompare(String(b.due_on)));
  return (
    <Card
      title="Preparation timeline"
      sub="Each milestone is written on its day by itself; you're told when it's ready"
    >
      <ol className="space-y-3" data-competition-timeline>
        {rows.map((m) => {
          const def = MILESTONE_BY_KIND[m.kind as keyof typeof MILESTONE_BY_KIND];
          const versions = assessments
            .filter((a) => a.kind === m.kind)
            .sort((a, b) => b.version - a.version);
          const current = versions.find((a) => a.status !== "superseded") ?? versions[0];
          const newer = (a: any) => !!a.superseded_at;
          return (
            <li
              key={m.id}
              className={cn(
                "rounded-xl border border-border p-3",
                m.status === "skipped" && "opacity-60",
              )}
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <p className="text-[14px] font-semibold">
                    {def.title}
                    {m.seq ? ` ${m.seq}` : ""}
                  </p>
                  <p className="text-[12px] text-muted-foreground">
                    <CalendarClock className="mr-1 inline h-3.5 w-3.5" />
                    {fmtDate(m.due_on)} ·{" "}
                    {m.status === "ready"
                      ? `Done ${fmtWhen(m.done_at)}`
                      : m.status === "skipped"
                        ? "Skipped"
                        : m.status === "generating" || m.status === "waiting_ai"
                          ? liveById.get(m.id) && rewrite.data
                            ? (() => {
                                const v = rewriteView(liveById.get(m.id)!, rewrite.now, rewrite.data.typical);
                                return v.time ? `Being written · ${v.time.toLowerCase()}` : "Being written";
                              })()
                            : "Being written"
                          : m.status === "failed"
                            ? `Couldn't be written: ${m.last_error ?? "error"}`
                            : "Scheduled"}
                    {m.why && m.status !== "ready" ? ` · ${m.why}` : ""}
                  </p>
                </div>
                {m.status === "failed" || (m.status === "scheduled" && m.kind !== "debrief") ? (
                  <Button
                    size="sm"
                    variant="outline"
                    loading={go.isPending && go.variables?.id === m.id}
                    onClick={() => go.mutate({ id: m.id, kind: m.kind, status: m.status })}
                  >
                    {m.status === "failed" ? "Try again" : "Write now"}
                  </Button>
                ) : null}
              </div>
              {current ? (
                <button
                  type="button"
                  onClick={() => onOpen(current.id)}
                  className="mt-2 w-full rounded-lg bg-muted/40 p-2 text-left text-[13px] hover:bg-muted/70"
                >
                  <span className="font-medium">v{current.version}</span> · {current.headline}
                  <span className="mt-0.5 block text-[12px] text-muted-foreground">
                    Coach: {COACH_STATE_WORD[coachState(current)]} · Athlete:{" "}
                    {ATHLETE_STATE_WORD[athleteState(current, newer(current))]}
                  </span>
                </button>
              ) : null}
              {versions.length > 1 ? (
                <details className="mt-1 text-[12px] text-muted-foreground">
                  <summary className="cursor-pointer">
                    {versions.length - 1} earlier version{versions.length === 2 ? "" : "s"}
                  </summary>
                  <ul className="mt-1 space-y-0.5">
                    {versions
                      .filter((v) => v.id !== current?.id)
                      .map((v) => (
                        <li key={v.id}>
                          <button
                            type="button"
                            className="underline-offset-2 hover:underline"
                            onClick={() => onOpen(v.id)}
                          >
                            v{v.version} · {fmtWhen(v.created_at)} ·{" "}
                            {COACH_STATE_WORD[coachState(v)]}
                          </button>
                        </li>
                      ))}
                  </ul>
                </details>
              ) : null}
            </li>
          );
        })}
      </ol>
    </Card>
  );
}

function Resources({
  clientId,
  competitionId,
  resources,
  missing,
}: {
  clientId: string;
  competitionId: string;
  resources: any[];
  missing: any;
}) {
  const qc = useQueryClient();
  const download = useDocumentDownload();
  const add = useServerFn(addResourceFn);
  const remove = useServerFn(removeResourceFn);
  const [draft, setDraft] = useState({
    kind: "link" as "link" | "note" | "rules" | "schedule" | "roster",
    title: "",
    url: "",
    body: "",
  });
  const refresh = () =>
    void qc.invalidateQueries({ queryKey: ["competition-workspace", clientId] });
  const save = useMutation({
    mutationFn: () =>
      add({
        data: {
          competitionId,
          kind: draft.kind,
          title: draft.title.trim() || (draft.url ? new URL(draft.url).hostname : "Note"),
          url: draft.url.trim() || null,
          body: draft.body.trim() || null,
        },
      }),
    onSuccess: () => {
      refresh();
      setDraft({ kind: "link", title: "", url: "", body: "" });
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't add it"),
  });
  const del = useMutation({
    mutationFn: (id: string) => remove({ data: { resourceId: id } }),
    onSuccess: refresh,
  });
  const urlOk = !draft.url || /^https?:\/\/\S+$/i.test(draft.url.trim());
  return (
    <div className="space-y-4">
      <details className="space-y-2">
        <summary className="cursor-pointer text-sm font-medium">Add a resource</summary>
      <Card
        title="Competition resource"
        sub="Federation pages, the meet's schedule, rules, nominations, notes. Rosters go in through the Field."
      >
        <div className="space-y-2">
          <div className="flex flex-wrap gap-1">
            {(["link", "note", "rules", "schedule"] as const).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setDraft({ ...draft, kind: k })}
                className={cn(
                  "h-8 rounded-full px-3 text-[13px] capitalize",
                  draft.kind === k ? "bg-secondary font-medium" : "text-muted-foreground",
                )}
              >
                {k}
              </button>
            ))}
          </div>
          <input
            className="h-10 w-full rounded-lg border border-input bg-background px-3 text-[14px]"
            placeholder="Title"
            value={draft.title}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
          />
          <input
            className="h-10 w-full rounded-lg border border-input bg-background px-3 text-[14px]"
            placeholder="https://… (LiftingCast, OpenPowerlifting, the federation's page)"
            value={draft.url}
            onChange={(e) => setDraft({ ...draft, url: e.target.value })}
          />
          <textarea
            className="w-full rounded-lg border border-input bg-background p-3 text-[14px]"
            rows={3}
            placeholder="Notes or pasted text"
            value={draft.body}
            onChange={(e) => setDraft({ ...draft, body: e.target.value })}
          />
          <Button
            size="sm"
            disabled={!urlOk || (!draft.url.trim() && !draft.body.trim())}
            loading={save.isPending}
            onClick={() => save.mutate()}
          >
            Add
          </Button>
        </div>
      </Card>
      </details>
      <Card title="Resources">
        {resources.length ? (
          <ul className="divide-y divide-border">
            {resources.map((r) => (
              <li key={r.id} className="flex items-start justify-between gap-2 py-2 text-[14px]">
                <div className="min-w-0">
                  <p className="font-medium">
                    {r.url ? (
                      <a
                        href={r.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="underline-offset-2 hover:underline"
                      >
                        {r.title}
                      </a>
                    ) : r.document_id ? (
                      <button type="button" className="text-left underline-offset-2 hover:underline" onClick={() => void download({ id: r.document_id })}>{r.title}</button>
                    ) : r.title}
                    <span className="ml-2 text-[12px] font-normal capitalize text-muted-foreground">
                      {r.kind}
                    </span>
                  </p>
                  {r.body ? (
                    <p className="mt-0.5 line-clamp-3 whitespace-pre-line text-[13px] text-muted-foreground">
                      {r.body}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="text-[12px] text-muted-foreground hover:text-foreground"
                  onClick={() => del.mutate(r.id)}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[14px] text-muted-foreground">Nothing added yet.</p>
        )}
      </Card>
      {missing ? <Details title="Other information for Cleo"><MissingInfo missing={missing} /></Details> : null}
    </div>
  );
}

function ResultsImport({ competitionId, onSaved }: { competitionId: string; onSaved: () => unknown }) {
  const importResults = useServerFn(importCompetitionResultsFn);
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof importResults>> | null>(null);
  const find = useMutation({
    mutationFn: (confirm?: string) => importResults({ data: { competitionId, url: url.trim(), confirm } }),
    onSuccess: (value) => {
      if (value.saved) {
        setPreview(null);
        void onSaved();
        toast.success("Official results saved");
      } else setPreview(value);
    },
    onError: (e: Error) => toast.error(e.message || "Couldn't import results"),
  });
  return <section className="rounded-xl border border-border p-4 space-y-3" data-results-import>
    <div><h3 className="font-semibold">Import competition results</h3><p className="text-sm text-muted-foreground">Paste the athlete's OpenPowerlifting or OpenIPF profile link. Review the matched meet before saving.</p></div>
    <div className="flex flex-wrap gap-2">
      <input type="url" aria-label="Results source URL" className="min-w-0 flex-1 h-10 rounded-md border border-input bg-background px-3 text-sm" placeholder="https://www.openpowerlifting.org/u/..." value={url} disabled={find.isPending} onChange={e => { setUrl(e.target.value); setPreview(null); }} />
      <Button disabled={!url.trim() || find.isPending} onClick={() => find.mutate(undefined)}>{find.isPending ? "Checking…" : "Find results"}</Button>
    </div>
    {preview && <div className="space-y-3 border-t border-border pt-3">
      <div><p className="font-medium">{preview.athlete} · {preview.meet}</p><p className="text-xs text-muted-foreground">{preview.results.weightClass ? preview.results.weightClass + " kg · " : ""}{preview.results.division ?? ""}</p></div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{(["squat","bench","deadlift","total"] as const).map(lift => <div key={lift} className="rounded-md bg-muted p-2"><p className="text-xs capitalize text-muted-foreground">{lift}</p><p className="font-semibold tabular-nums">{preview.results[lift] == null ? "—" : preview.results[lift] + " kg"}</p></div>)}</div>
      {preview.results.attempts && <div className="text-xs space-y-1">{(["s","b","d"] as const).map((key, i) => <p key={key}>{["Squat","Bench","Deadlift"][i]}: {preview.results.attempts?.[key].map(n => n == null || n === 0 ? "—" : Math.abs(n) + " kg " + (n > 0 ? "✓" : "×")).join(" · ")}</p>)}</div>}
      <p className="text-sm text-muted-foreground">{preview.results.bodyweight == null ? "" : "Weigh-in " + preview.results.bodyweight + " kg · "}{preview.results.place ? "Place " + preview.results.place : ""}</p>
      <p className="text-sm">{preview.prep ? "Linked prep: " + preview.prep.title : "No uniquely matched prep. Results will remain in competition history."}</p>
      <Button disabled={find.isPending} onClick={() => find.mutate(preview.fingerprint)}>Confirm & complete competition</Button>
    </div>}
    <p className="text-xs text-muted-foreground">If results aren't published yet, use the meet-day log or manual results in Gameplan → Assessment and competition history.</p>
  </section>;
}

function History({
  clientId,
  sel,
  competitions,
  onOpen,
  readOnly,
}: {
  clientId: string;
  sel: any;
  competitions: any[];
  onOpen: (id: string) => void;
  readOnly?: boolean;
}) {
  const comp = sel.competition;
  const qc = useQueryClient();
  const saveFn = useServerFn(saveResultsFn);
  const statusFn = useServerFn(setCompetitionStatusFn);
  const [r, setR] = useState({ squat: "", bench: "", deadlift: "", place: "", bodyweight: "" });
  const refresh = () =>
    void qc.invalidateQueries({ queryKey: ["competition-workspace", clientId] });
    void qc.invalidateQueries({ queryKey: ["clients-directory"] });
  const save = useMutation({
    mutationFn: (fromLog: boolean) =>
      saveFn({
        data: {
          competitionId: comp.id,
          fromLog,
          results: fromLog
            ? null
            : {
                squat: Number(r.squat) || null,
                bench: Number(r.bench) || null,
                deadlift: Number(r.deadlift) || null,
                place: r.place.trim() || null,
                bodyweight: Number(r.bodyweight) || null,
              },
        },
      }),
    onSuccess: () => {
      refresh();
      toast.success("Results saved: the debrief is written next");
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save the results"),
  });
  const status = useMutation({
    mutationFn: (x: { status?: "cancelled" | "upcoming"; primary?: boolean }) =>
      statusFn({ data: { competitionId: comp.id, ...x } }),
    onSuccess: refresh,
  });
  const past = competitions.filter((c) => c.status === "completed" && c.id !== comp.id);
  const debrief = sel.debrief;
  return (
    <div className="space-y-4">
      <Card
        title="Results"
        sub={
          comp.results
            ? `From ${comp.results.source === "opl" ? "OpenPowerlifting" : comp.results.source === "meet_log" ? "the meet-day log" : "you"}`
            : "Entered by you, from the meet-day log, or picked up from OpenPowerlifting after the meet"
        }
      >
        {comp.results ? (
          <p className="text-[15px]">
            <Kg kg={comp.results.squat} lb={false} /> / <Kg kg={comp.results.bench} lb={false} /> /{" "}
            <Kg kg={comp.results.deadlift} lb={false} /> · total{" "}
            <Kg kg={comp.results.total} className="font-semibold" />
            {comp.results.place ? ` · ${comp.results.place}` : ""}
          </p>
        ) : (
          <fieldset disabled={readOnly} className="space-y-2">
            <div className="grid grid-cols-5 gap-2">
              {(["squat", "bench", "deadlift", "place", "bodyweight"] as const).map((k) => (
                <input
                  key={k}
                  className="h-10 rounded-lg border border-input bg-background px-2 text-[14px]"
                  inputMode="decimal"
                  placeholder={k === "bodyweight" ? "BW kg" : k[0].toUpperCase() + k.slice(1)}
                  value={r[k]}
                  onChange={(e) => setR({ ...r, [k]: e.target.value })}
                  aria-label={k}
                />
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                disabled={!r.squat || !r.bench || !r.deadlift}
                loading={save.isPending && !save.variables}
                onClick={() => save.mutate(false)}
              >
                Save results
              </Button>
              <Button
                size="sm"
                variant="outline"
                loading={save.isPending && !!save.variables}
                onClick={() => save.mutate(true)}
              >
                Use the meet-day log
              </Button>
            </div>
          </fieldset>
        )}
      </Card>
      {debrief ? (
        <Card title="Projected against actual">
          <ul className="space-y-1 text-[14px]">
            {debrief.findings.map((f: string, i: number) => (
              <li key={i}>· {f}</li>
            ))}
          </ul>
        </Card>
      ) : null}
      <Card title="Record" sub="Every change, who made it and when">
        <ul className="space-y-1 text-[13px]" data-competition-record>
          {(sel.events as any[]).map((e) => (
            <li key={e.id} className="flex flex-wrap gap-x-2">
              <span className="tabular-nums text-muted-foreground">{fmtWhen(e.at)}</span>
              <span className="capitalize">{e.actor}</span>
              <span>{String(e.action).replace(/_/g, " ")}</span>
              {e.assessment_id ? (
                <button
                  type="button"
                  className="text-muted-foreground underline-offset-2 hover:underline"
                  onClick={() => onOpen(e.assessment_id)}
                >
                  open
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </Card>
      {past.length ? (
        <Card title="Earlier competitions">
          <ul className="space-y-1 text-[14px]">
            {past.map((c) => (
              <li key={c.id}>
                {c.name} · {fmtDate(c.meet_date)}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {!comp.is_primary && comp.status === "upcoming" ? (
          <Button size="sm" variant="outline" onClick={() => status.mutate({ primary: true })}>
            Make primary
          </Button>
        ) : null}
        {comp.status === "upcoming" ? (
          <Button size="sm" variant="ghost" onClick={() => status.mutate({ status: "cancelled" })}>
            Not competing anymore
          </Button>
        ) : null}
        {comp.status === "cancelled" ? (
          <Button size="sm" variant="outline" onClick={() => status.mutate({ status: "upcoming" })}>
            Back on
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export default CompetitionWorkspace;
