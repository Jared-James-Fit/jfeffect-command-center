import { buildTimeline, readSchedule, timelineInputFrom, zoneLabel } from "./event-timeline";
import { planAttemptsTrio, planWarmupTimes, readGameplan } from "./gameplan";
import type { GameplanPdfInput } from "./gameplan-pdf";
import type { PrepRead } from "./prep.server";

export function gameplanExport(prep: PrepRead, version: Pick<NonNullable<PrepRead["plans"]["approved"]>, "id" | "version" | "plan" | "approved_at" | "created_at"> | null, paper: GameplanPdfInput["paper"] = "letter"): GameplanPdfInput {
  const { competition, client, tz, plans, checklist } = prep;
  const schedule = readSchedule(competition.schedule);
  const plan = version ? readGameplan(version.plan) : prep.plan;
  const timeline = buildTimeline(timelineInputFrom(
    { ...competition, schedule: { ...schedule, progress: [] } },
    { attempts: planAttemptsTrio(plan), warmups: planWarmupTimes(plan), travelMinutes: prep.info.travel?.minutesToVenue ?? schedule.travelMinutes ?? null },
  ));

  return {
    athlete: client.name,
    meet: competition.name,
    date: String(competition.meet_date),
    location: competition.location ?? null,
    zone: competition.timezone ? zoneLabel(tz, new Date(`${competition.meet_date}T12:00:00Z`)) : "Venue time zone to confirm",
    version: version?.version ?? null,
    status: version?.approved_at ? "approved" : version ? "draft" : "cleo",
    approvedAt: version?.approved_at ?? null,
    updatedAt: version?.created_at ?? null,
    outdatedBy: version?.approved_at && plans.approved?.id !== version.id ? plans.approved?.version ?? null : null,
    paper,
    incrementKg: competition.rules.incrementKg,
    weightClass: competition.weight_class,
    category: competition.division,
    session: competition.session_label,
    sessionStart: competition.lifting_start,
    sessionConfirmed: schedule.verified?.lifting_start,
    flight: competition.flight,
    plan,
    timeline,
    checklist,
  };
}
