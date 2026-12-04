import { buildTimeline, readSchedule, timelineInputFrom, zoneLabel } from "./event-timeline";
import { athleteGameplan, planAttemptsTrio, planWarmupTimes, readGameplan } from "./gameplan";
import type { GameplanPdfInput } from "./gameplan-pdf";
import type { PrepRead } from "./prep.server";
import type { BriefingSnapshot } from "./briefing.server";
import { athleteBriefingChecklist } from "./prep-checklist";
import { readRecordReferences, recordReferenceText, recordAttempt, recordEligibilityKey } from "./record-opportunities";
import { OBJECTIVE_LABEL } from "./types";

export function gameplanExport(prep: PrepRead, version: (Pick<NonNullable<PrepRead["plans"]["approved"]>, "id" | "version" | "plan" | "approved_at" | "created_at"> & { shared_at?: string | null; briefing_snapshot?: BriefingSnapshot | null }) | null, paper: GameplanPdfInput["paper"] = "letter"): GameplanPdfInput {
  const { competition, client, tz, plans, checklist } = prep;
  const snapshot = version?.briefing_snapshot;
  const event = snapshot?.event ?? competition;
  const schedule = readSchedule(competition.schedule);
  const plan = version?.shared_at ? athleteGameplan(version.plan) : version ? readGameplan(version.plan) : prep.plan;
  const timeline = buildTimeline(timelineInputFrom(
    { ...competition, schedule: { ...schedule, progress: [] } },
    { attempts: planAttemptsTrio(plan), warmups: planWarmupTimes(plan), travelMinutes: prep.info.travel?.minutesToVenue ?? schedule.travelMinutes ?? null },
  ));

  return {
    athlete: client.name,
    meet: event.name,
    date: String(event.meet_date),
    location: event.location ?? null,
    zone: event.timezone ? zoneLabel(snapshot?.tz ?? tz, new Date(`${event.meet_date}T12:00:00Z`)) : "Venue time zone to confirm",
    version: version?.version ?? null,
    status: version?.shared_at ? "shared" : version?.approved_at ? "approved" : version ? "draft" : "cleo",
    approvedAt: version?.approved_at ?? null,
    updatedAt: version?.created_at ?? null,
    outdatedBy: version?.approved_at && plans.approved?.id !== version.id ? plans.approved?.version ?? null : null,
    paper,
    incrementKg: event.rules.incrementKg,
    weightClass: event.weight_class,
    category: event.division,
    session: event.session_label,
    sessionStart: event.lifting_start,
    sessionConfirmed: snapshot?.event.sessionConfirmed ?? schedule.verified?.lifting_start,
    flight: event.flight,
    review: !version?.approved_at ? prep.meetReview : null,
    qualificationKg: version?.shared_at ? null : competition.qualification_total_kg,
    goal: OBJECTIVE_LABEL[(snapshot ? snapshot.event.objective : competition.objective) as keyof typeof OBJECTIVE_LABEL] ?? null,
    recordReference: version?.shared_at ? null : [recordReferenceText(competition.records_note),
      ...readRecordReferences(competition.records_note).targets.flatMap(target => {
        const required = recordAttempt(target, recordEligibilityKey(event), String(event.meet_date), event.rules);
        return required == null ? [] : [`${target.title} requires ${required} kg`];
      })].filter(Boolean).join("\n"),
    plan,
    timeline: snapshot?.timeline ?? timeline,
    checklist: snapshot?.checklist ?? (version?.shared_at ? athleteBriefingChecklist(checklist) : checklist),
  };
}
