import { athleteGameplan, diffGameplans, type GameplanDoc } from "./gameplan";
import type { PrepRead } from "./prep.server";
import { clock, zoneLabel, type Timeline } from "./event-timeline";
import { LIFT_LABEL, OBJECTIVE_LABEL } from "./types";
import { LIFTS } from "./gameplan";
import { athleteBriefingChecklist, type PrepItem } from "./prep-checklist";
import type { FederationRules } from "./rules";
import { completeSharedPreparation, gameplanExport } from "./gameplan-export";
import { priorityLabel, type CompetitionTarget } from "./record-opportunities";

export type BriefingSnapshot = {
  event: {
    id: string; name: string; meet_date: string; meet_end_date?: string | null; federation: string | null;
    division: string | null; weight_class: string | null; location: string | null; session_label: string | null;
    flight: string | null; lifting_start: string | null; weigh_in_at: string | null; timezone: string | null;
    equipment_event: string | null; sport: string | null; rules: FederationRules; platforms: number | null; sessionConfirmed: boolean;
    objective?: keyof typeof OBJECTIVE_LABEL | null;
    registration?: "registered" | "not_registered" | "unknown";
  };
  tz: string;
  timeline: Timeline;
  checklist: PrepItem[];
  targets?: CompetitionTarget[];
  preparationPlan?: GameplanDoc;
};

export function briefingSnapshot(prep: PrepRead, version = prep.plans.approved): BriefingSnapshot {
  const { competition } = prep;
  const preparationPlan = version ? completeSharedPreparation(version.plan, prep.info) : undefined;
  const timeline = gameplanExport(prep, version ? { ...version, plan: preparationPlan, briefing_snapshot: null } : null).timeline;
  const registration = prep.checklist.find(item => item.key === "registered")?.state === "done" ? "registered" : competition.registration;
  return {
    event: {
      id: competition.id, name: competition.name, meet_date: competition.meet_date, meet_end_date: competition.meet_end_date,
      federation: competition.federation, division: competition.division, weight_class: competition.weight_class,
      location: competition.location, session_label: competition.session_label, flight: competition.flight,
      lifting_start: competition.lifting_start, weigh_in_at: competition.weigh_in_at, timezone: competition.timezone,
      equipment_event: competition.equipment_event, sport: competition.sport, rules: competition.rules,
      platforms: competition.platforms,
      objective: competition.objective ?? null,
      registration,
      sessionConfirmed: !!competition.schedule?.verified?.lifting_start,
    },
    tz: prep.tz,
    timeline,
    checklist: athleteBriefingChecklist(prep.checklist),
    targets: prep.targets.filter(target => target.status !== "check"),
    preparationPlan,
  };
}

function comparable(value: unknown): string {
  if (value === null || value === undefined || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return "[" + value.map(comparable).join(",") + "]";
  return "{" + Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => JSON.stringify(key) + ":" + comparable(item)).join(",") + "}";
}

export async function shareFinalGameplan(sb: any, competitionId: string, versionId: string, actor: string, note?: string | null) {
  const { loadPrep } = await import("./prep.server");
  const prep = await loadPrep(sb, competitionId, { coach: true, readOnly: true });
  const approved = prep.plans.approved;
  if (!approved || approved.id !== versionId) throw new Error("The final gameplan changed. Reload it before sharing.");
  const snapshot = briefingSnapshot(prep);
  const previous = prep.plans.shared;
  const planChanges = previous ? diffGameplans(athleteGameplan(previous.plan), athleteGameplan(approved.plan)).map(change => change.text) : [];
  const infoChanged = previous?.briefing_snapshot && (
    comparable(previous.briefing_snapshot.event) !== comparable(snapshot.event) ||
    comparable(previous.briefing_snapshot.timeline) !== comparable(snapshot.timeline) ||
    comparable(previous.briefing_snapshot.targets) !== comparable(snapshot.targets) ||
    comparable(previous.briefing_snapshot.preparationPlan) !== comparable(snapshot.preparationPlan)
  );
  const strategy = athleteGameplan(approved.plan);
  const times = ["arrive", "weigh_in", "session"].flatMap(key => {
    const entry = snapshot.timeline.entries.find(item => item.key === key);
    if (entry?.at == null) return [];
    const minute = entry.status === "confirmed" ? entry.at : Math.min(1439, Math.round(entry.at / 5) * 5);
    return [`${entry.label} ${clock(minute)}${entry.status === "confirmed" ? "" : " (estimated)"}`];
  });
  const openers = LIFTS.flatMap(lift => strategy.attempts[lift]?.opener != null
    ? [`${LIFT_LABEL[lift]} ${strategy.attempts[lift]?.opener} kg`] : []);
  const outstanding = snapshot.checklist.filter(item => item.priority === "critical" && item.state === "open").slice(0, 2);
  const objective = OBJECTIVE_LABEL[prep.competition.objective as keyof typeof OBJECTIVE_LABEL];
  const body = [
    note?.trim() || `Hi ${prep.client.first}, here’s the plan for ${prep.competition.name} on ${snapshot.event.meet_date}.`,
    previous ? [...planChanges.slice(0, 2), ...(infoChanged ? ["Meet timing or logistics changed"] : [])].join(" · ") : null,
    [snapshot.event.location, snapshot.event.flight && `Flight ${snapshot.event.flight}`, ...times].filter(Boolean).join(" · "),
    openers.length ? `Planned openers: ${openers.join(", ")}.` : null,
    objective ? `Priority: ${objective}.` : null,
    strategy.priorities?.length ? `Goals: ${[...strategy.priorities].sort((a, b) => Number(!!b.important) - Number(!!a.important)).slice(0, 2).map(priorityLabel).join(", ")}.` : null,
    outstanding.length ? `Before the meet: ${outstanding.map(item => item.label).join("; ")}.` : null,
    [strategy.day.afterWeighIn[0], strategy.day.during[0], strategy.instructions[0]].filter(Boolean).join(" "),
  ].filter(Boolean).join("\n");
  const prepared = await sb.rpc("competition_prepare_briefing", {
    _competition: competitionId, _expected: versionId, _actor: actor, _snapshot: snapshot,
  }).single();
  if (prepared.error) throw new Error(prepared.error.message);
  const { fileApprovedGameplan } = await import("./gameplan-files.server");
  try {
    await fileApprovedGameplan(sb, competitionId, prepared.data.version_id, actor, true);
  } catch {
    throw new Error("The strategy is approved. Its PDF could not be saved. Retry briefing delivery.");
  }
  const { data, error } = await sb.rpc("competition_share_gameplan", {
    _competition: competitionId, _expected: prepared.data.version_id, _actor: actor, _snapshot: snapshot, _change_summary: body,
  }).single();
  if (error) throw new Error(error.message);
  if (data.posted_id) {
    const { data: message } = await sb.from("messages").select("id,client_id,sender_id,sender_role,body,attachments,is_internal_note")
      .eq("id", data.posted_id).maybeSingle();
    if (message) {
      const { pushNewMessage } = await import("@/lib/push/message-push.server");
      await pushNewMessage(sb, message).catch(() => undefined);
    }
  }
  return { id: data.version_id as string, version: data.version_number as number, sharedAt: data.delivered_at as string, pdfError: false };
}

export function briefingExport(prep: PrepRead, version: { id: string; version: number; plan: unknown; approved_at: string; created_at: string; shared_at?: string | null; briefing_snapshot?: BriefingSnapshot | null }) {
  const base = gameplanExport(prep, { ...version, shared_at: version.shared_at ?? version.approved_at });
  const snapshot = version.briefing_snapshot;
  if (!snapshot) return { ...base, status: "shared" as const, outdatedBy: null, plan: athleteGameplan(version.plan) };
  const meet = snapshot.event;
  return {
    ...base, status: "shared" as const,
    meet: meet.name, date: meet.meet_date, location: meet.location, session: meet.session_label,
    sessionStart: meet.lifting_start, sessionConfirmed: meet.sessionConfirmed, flight: meet.flight, category: meet.division,
    weightClass: meet.weight_class, incrementKg: meet.rules.incrementKg,
    zone: meet.timezone ? zoneLabel(snapshot.tz, new Date(`${meet.meet_date}T12:00:00Z`)) : base.zone,
    outdatedBy: null, timeline: snapshot.timeline, checklist: snapshot.checklist,
  };
}

/** A coach edit to shared details can update delivery, while private final versions stay private. */
export async function updateSharedBriefing(sb: any, competitionId: string, actor: string) {
  const { data: current } = await sb.from("competition_gameplans").select("id").eq("competition_id", competitionId)
    .eq("status", "approved").not("briefing_snapshot", "is", null).maybeSingle();
  if (!current) return;
  try {
    await shareFinalGameplan(sb, competitionId, current.id, actor);
  } catch (error) {
    console.warn("[gameplan] couldn’t update shared briefing", competitionId, (error as Error)?.message);
  }
}
