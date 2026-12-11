import { buildTimeline, readSchedule, timelineInputFrom, withEquipmentCheckWindow, zoneLabel } from "./event-timeline";
import { athleteGameplan, planAttemptsTrio, planWarmupTimes, readGameplan, type GameplanDoc } from "./gameplan";
import type { GameplanPdfInput } from "./gameplan-pdf";
import type { PrepRead } from "./prep.server";
import type { BriefingSnapshot } from "./briefing.server";
import { athleteBriefingChecklist } from "./prep-checklist";
import { competitionTargets, readRecordReferences, targetLabel } from "./record-opportunities";
import type { AthleteInfo } from "./athlete-info";
import { OBJECTIVE_LABEL } from "./types";

export function gameplanFileStem({ athlete, meet, date, version }: Pick<GameplanPdfInput, "athlete" | "meet" | "date" | "version">) {
  const part = (value: string) => value.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 70);
  return `${part(athlete)}_${part(meet)}_${date}_Gameplan-${version ? `v${version}` : "draft"}`;
}

/** Fill missing public preparation details without changing the approved strategy. */
export function completeSharedPreparation(saved: unknown, info: AthleteInfo): GameplanDoc {
  const plan = athleteGameplan(saved);
  for (const lift of ["squat", "bench"] as const) {
    const rack = plan.equipment.racks[lift];
    const known = info.racks?.[lift];
    if (!known || !known.height && !known.safety && !("footBlocks" in known && known.footBlocks)) continue;
    plan.equipment.racks[lift] = {
      height: rack?.height ?? known.height ?? null,
      safety: rack?.safety ?? known.safety ?? null,
      footBlocks: rack?.footBlocks ?? ("footBlocks" in known ? known.footBlocks : null),
    };
  }
  const gear = new Map(plan.equipment.gear.map(item => [item.toLowerCase(), item]));
  for (const item of info.gear ?? []) if (!gear.has(item.toLowerCase())) gear.set(item.toLowerCase(), item);
  plan.equipment.gear = [...gear.values()];
  if (!plan.day.afterWeighIn.length && info.nutrition?.afterWeighIn) plan.day.afterWeighIn = [info.nutrition.afterWeighIn];
  if (!plan.day.during.length && info.nutrition?.snacks) plan.day.during = [info.nutrition.snacks];
  return plan;
}

export function gameplanExport(prep: PrepRead, version: (Pick<NonNullable<PrepRead["plans"]["approved"]>, "id" | "version" | "plan" | "approved_at" | "created_at"> & { shared_at?: string | null; briefing_snapshot?: BriefingSnapshot | null }) | null, paper: GameplanPdfInput["paper"] = "letter"): GameplanPdfInput {
  const { competition, client, tz, plans, checklist } = prep;
  const snapshot = version?.briefing_snapshot;
  const event = snapshot?.event ?? competition;
  const schedule = readSchedule(competition.schedule);
  const plan = version?.shared_at
    ? snapshot?.preparationPlan ? athleteGameplan(snapshot.preparationPlan) : athleteGameplan(version.plan)
    : version ? readGameplan(version.plan) : prep.plan;
  const targets = version?.shared_at ? snapshot?.targets ?? prep.targets ?? [] : prep.targets ?? competitionTargets(competition, event.rules);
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
    registration: snapshot?.event.registration ?? competition.registration,
    sessionStart: event.lifting_start,
    sessionConfirmed: snapshot?.event.sessionConfirmed ?? schedule.verified?.lifting_start,
    flight: event.flight,
    review: !version?.approved_at ? prep.meetReview : null,
    qualificationKg: targets.find(target => target.kind === "qualifying" && target.status === "standard")?.required ?? null,
    goal: OBJECTIVE_LABEL[(snapshot ? snapshot.event.objective : competition.objective) as keyof typeof OBJECTIVE_LABEL] ?? null,
    recordReference: [version?.shared_at ? null : readRecordReferences(competition.records_note).note,
      ...targets.filter(target => target.kind !== "qualifying").map(targetLabel)].filter(Boolean).join("\n") || null,
    plan,
    timeline: snapshot ? withEquipmentCheckWindow(snapshot.timeline) : timeline,
    checklist: snapshot?.checklist ?? (version?.shared_at ? athleteBriefingChecklist(checklist) : checklist),
  };
}
