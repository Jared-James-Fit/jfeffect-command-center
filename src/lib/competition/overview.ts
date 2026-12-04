/**
 * Every competition across the coach's athletes, sorted by what needs the
 * coach (pure, tested): assessments waiting (urgent first, then the ones
 * needing approval, then unread), game plans the athlete hasn't acknowledged
 * close to the meet, athletes needing an intervention (a serious concern),
 * recommended strategy calls, meets in the next two days (the command centre),
 * and everyone else by phase. A competition with nothing to do never asks.
 */
import { daysBetween, phaseFor, PHASE_LABEL, MILESTONE_BY_KIND } from "./milestones";

export type OverviewCompetition = {
  id: string;
  client_id: string;
  athlete: string;
  name: string;
  meet_date: string;
  meet_end_date?: string | null;
  status: string;
  live?: any;
  watch?: { key?: string; severity: string; text: string }[];
  live_at?: string | null;
  created_at?: string | null;
};
export type OverviewAssessment = {
  id: string;
  competition_id: string;
  client_id: string;
  kind: string;
  version: number;
  status: string;
  urgency: "routine" | "attention" | "urgent";
  needs_approval: boolean;
  headline: string;
  coach_message: string | null;
  created_at: string;
  coach_opened_at: string | null;
  released_at: string | null;
  athlete_acknowledged_at: string | null;
  superseded_at: string | null;
  watch?: OverviewCompetition["watch"];
};

export type OverviewItem = {
  id: string;
  at: string | null;
  action: string;
  kind: "review" | "approve" | "unacknowledged" | "intervene" | "call" | "meet_day";
  competitionId: string;
  clientId: string;
  assessmentId: string | null;
  athlete: string;
  meet: string;
  daysOut: number;
  title: string;
  detail: string | null;
  urgent: boolean;
  unread: boolean;
};

const RANK: Record<OverviewItem["kind"], number> = {
  intervene: 0,
  approve: 1,
  review: 2,
  unacknowledged: 3,
  call: 4,
  meet_day: 5,
};

export function competitionOverview(input: {
  today: string;
  competitions: OverviewCompetition[];
  assessments: OverviewAssessment[];
}) {
  const items: OverviewItem[] = [];
  const upcoming = input.competitions.filter(
    (c) => c.status === "upcoming" && daysBetween(input.today, c.meet_date) >= -1,
  );
  const byCompetition = new Map<string, OverviewAssessment[]>();
  for (const assessment of input.assessments) {
    if (assessment.superseded_at || assessment.status === "superseded") continue;
    const group = byCompetition.get(assessment.competition_id) ?? [];
    group.push(assessment);
    byCompetition.set(assessment.competition_id, group);
  }
  for (const c of upcoming) {
    const days = daysBetween(input.today, c.meet_date);
    const mine = (byCompetition.get(c.id) ?? []).filter((a) => a.client_id === c.client_id);
    const current = new Map<string, OverviewAssessment>();
    for (const a of mine) {
      const prev = current.get(a.kind);
      if (!prev || a.version > prev.version || (a.version === prev.version && a.created_at > prev.created_at)) current.set(a.kind, a);
    }
    const latestPlan = mine.filter((a) => a.status === "released" && ["confirm", "game_plan"].includes(a.kind))
      .sort((a, b) => (b.released_at ?? b.created_at).localeCompare(a.released_at ?? a.created_at) ||
        Number(b.kind === "confirm") - Number(a.kind === "confirm"))[0];
    const base = {
      competitionId: c.id,
      clientId: c.client_id,
      athlete: c.athlete,
      meet: c.name,
      daysOut: days,
    };
    const assessmentConcerns = new Set<string>();
    for (const a of current.values()) {
      const title =
        MILESTONE_BY_KIND[a.kind as keyof typeof MILESTONE_BY_KIND]?.title ?? "Assessment";
      const approval = ["ready", "reviewed"].includes(a.status) && a.needs_approval;
      if (a.urgency === "urgent" && (approval || a.status === "ready")) {
        for (const w of a.watch ?? []) {
          if (w.severity === "serious") assessmentConcerns.add(w.key ?? w.text);
        }
      }
      if (approval) {
        items.push({
          ...base,
          kind: "approve",
          id: a.id, at: a.created_at, action: "Review and approve",
          assessmentId: a.id,
          title: `${title} needs your approval`,
          detail: a.coach_message ?? a.headline,
          urgent: a.urgency === "urgent",
          unread: !a.coach_opened_at,
        });
      } else if (a.status === "ready") {
        items.push({
          ...base,
          kind: "review",
          id: a.id, at: a.created_at, action: "Review assessment",
          assessmentId: a.id,
          title: `${title} is ready`,
          detail: a.coach_message ?? a.headline,
          urgent: a.urgency === "urgent",
          unread: !a.coach_opened_at,
        });
      }
    }
    if (latestPlan && !latestPlan.athlete_acknowledged_at && days <= 10) {
      items.push({
        ...base,
        kind: "unacknowledged",
        id: latestPlan.id, at: latestPlan.released_at ?? latestPlan.created_at, action: "Follow up with athlete",
        assessmentId: latestPlan.id,
        title: "Game plan not acknowledged yet",
        detail: null,
        urgent: days <= 3,
        unread: !latestPlan.coach_opened_at,
      });
    }
    const serious = new Map((c.watch ?? []).filter((w) => w?.severity === "serious" && w.text).map((w) => [w.key ?? w.text, w]));
    for (const [key, concern] of serious) {
      if (assessmentConcerns.has(key)) continue;
      items.push({
        ...base,
        kind: "intervene",
        id: `${c.id}:${key}`, at: c.live_at ?? c.created_at ?? null, action: "Review competition concern",
        assessmentId: null,
        title: concern.text,
        detail: null,
        urgent: true,
        unread: false,
      });
    }
    if (c.live?.call && days > 0)
      items.push({
        ...base,
        kind: "call",
        id: `${c.id}:call`, at: c.live_at ?? null, action: "Consider a strategy call",
        assessmentId: null,
        title: `Strategy call worth it (${c.live.call.minutes} min)`,
        detail: c.live.call.reasons?.[0] ?? null,
        urgent: false,
        unread: false,
      });
    if (days >= -1 && days <= 2)
      items.push({
        ...base,
        kind: "meet_day",
        id: `${c.id}:meet-day`, at: c.created_at ?? null, action: "Open command centre",
        assessmentId: null,
        title:
          days <= 0
            ? "Meet day: open the command centre"
            : `Meet in ${days} day${days === 1 ? "" : "s"}`,
        detail: null,
        urgent: false,
        unread: false,
      });
  }
  items.sort(
    (a, b) =>
      Number(b.urgent) - Number(a.urgent) ||
      Number(a.daysOut > 3) - Number(b.daysOut > 3) ||
      RANK[a.kind] - RANK[b.kind] ||
      a.daysOut - b.daysOut ||
      Number(b.unread) - Number(a.unread),
  );
  const byPhase = upcoming
    .map((c) => ({
      ...c,
      daysOut: daysBetween(input.today, c.meet_date),
      phase: phaseFor(daysBetween(input.today, c.meet_date)),
    }))
    .sort((a, b) => a.daysOut - b.daysOut)
    .map((c) => ({ ...c, phaseLabel: PHASE_LABEL[c.phase] }));
  const actions = items.filter((i) => i.kind !== "meet_day" && i.kind !== "call");
  return {
    items,
    byPhase,
    actions,
    needsYou: actions.length,
    unread: items.filter((i) => i.unread).length,
  };
}
