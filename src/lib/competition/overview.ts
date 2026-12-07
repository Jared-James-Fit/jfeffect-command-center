/**
 * Every competition across the coach's athletes, sorted by what needs the
 * coach (pure, tested): real meet-prep decisions and current serious concerns. Generated assessments
 * remain in the competition's history, not a second approval queue.
 */
import { daysBetween, phaseFor, PHASE_LABEL } from "./milestones";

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
  kind: "review" | "approve" | "unacknowledged" | "intervene" | "call" | "meet_day" | "prep" | "gameplan";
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
  prep: 1,
  gameplan: 2,
};

export function competitionOverview(input: {
  today: string;
  competitions: OverviewCompetition[];
  assessments: OverviewAssessment[];
  /** The same versioned gameplan and submitted form state used by the meet roster. */
  roster?: { id: string; clientId: string; form: string; approved?: number; draft?: number }[];
}) {
  const items: OverviewItem[] = [];
  const upcoming = input.competitions.filter(
    (c) => c.status === "upcoming" && daysBetween(input.today, c.meet_end_date ?? c.meet_date) >= 0,
  );
  const roster = new Map((input.roster ?? []).map((row) => [row.id, row]));
  for (const c of upcoming) {
    const days = daysBetween(input.today, c.meet_date);
    const base = {
      competitionId: c.id,
      clientId: c.client_id,
      athlete: c.athlete,
      meet: c.name,
      daysOut: days,
    };
    const row = roster.get(c.id);
    // One real pending decision per meet. A submitted form takes precedence over
    // its gameplan draft; the versioned workspace owns both decisions.
    if (row?.clientId === c.client_id) {
      if (row.form === "Submitted") {
        items.push({ ...base, kind: "prep", id: `${c.id}:prep`, at: null,
          action: "Open meet preparation", assessmentId: null,
          title: "Athlete submitted meet prep", detail: null, urgent: days <= 3, unread: false });
      } else if (row.draft != null && row.draft > (row.approved ?? 0) && days <= 14) {
        items.push({ ...base, kind: "gameplan", id: `${c.id}:gameplan:${row.draft}`, at: null,
          action: "Open gameplan", assessmentId: null,
          title: "Gameplan draft to review", detail: null, urgent: days <= 3, unread: false });
      }
    }
    const serious = new Map((c.watch ?? []).filter((w) => w?.severity === "serious" && w.text).map((w) => [w.key ?? w.text, w]));
    for (const [key, concern] of serious) {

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
