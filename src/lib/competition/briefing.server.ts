import { diffGameplans, readGameplan, type GameplanDoc } from "./gameplan";
import type { PrepRead } from "./prep.server";
import { zoneLabel, type Timeline } from "./event-timeline";
import type { PrepItem } from "./prep-checklist";
import type { FederationRules } from "./rules";
import { gameplanExport } from "./gameplan-export";

export function athleteGameplan(raw: unknown): GameplanDoc {
  const plan = readGameplan(raw);
  return { ...plan, why: [] };
}

export type BriefingSnapshot = {
  event: {
    id: string; name: string; meet_date: string; meet_end_date?: string | null; federation: string | null;
    division: string | null; weight_class: string | null; location: string | null; session_label: string | null;
    flight: string | null; lifting_start: string | null; weigh_in_at: string | null; timezone: string | null;
    equipment_event: string | null; sport: string | null; rules: FederationRules; platforms: number | null; sessionConfirmed: boolean;
  };
  tz: string;
  timeline: Timeline;
  checklist: PrepItem[];
};

export function briefingSnapshot(prep: PrepRead): BriefingSnapshot {
  const { competition } = prep;
  const timeline = gameplanExport(prep, prep.plans.approved ? { ...prep.plans.approved, briefing_snapshot: null } : null).timeline;
  return {
    event: {
      id: competition.id, name: competition.name, meet_date: competition.meet_date, meet_end_date: competition.meet_end_date,
      federation: competition.federation, division: competition.division, weight_class: competition.weight_class,
      location: competition.location, session_label: competition.session_label, flight: competition.flight,
      lifting_start: competition.lifting_start, weigh_in_at: competition.weigh_in_at, timezone: competition.timezone,
      equipment_event: competition.equipment_event, sport: competition.sport, rules: competition.rules,
      platforms: competition.platforms,
      sessionConfirmed: !!competition.schedule?.verified?.lifting_start,
    },
    tz: prep.tz,
    timeline,
    checklist: prep.checklist.filter(item => item.owner !== "coach" && item.key !== "terms" && item.key !== "payment"),
  };
}

function comparable(value: unknown): string {
  if (value === null || value === undefined || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return "[" + value.map(comparable).join(",") + "]";
  return "{" + Object.entries(value).sort(([left], [right]) => left.localeCompare(right))
    .map(([key, item]) => JSON.stringify(key) + ":" + comparable(item)).join(",") + "}";
}

export async function shareFinalGameplan(sb: any, competitionId: string, versionId: string, actor: string) {
  const { loadPrep } = await import("./prep.server");
  const prep = await loadPrep(sb, competitionId, { coach: true, readOnly: true });
  const approved = prep.plans.approved;
  if (!approved || approved.id !== versionId) throw new Error("The final gameplan changed. Reload it before sharing.");
  const snapshot = briefingSnapshot(prep);
  const previous = prep.plans.shared;
  const planChanges = previous ? diffGameplans(athleteGameplan(previous.plan), athleteGameplan(approved.plan)).map(change => change.text) : [];
  const infoChanged = previous?.briefing_snapshot && (
    comparable(previous.briefing_snapshot.event) !== comparable(snapshot.event) ||
    comparable(previous.briefing_snapshot.timeline) !== comparable(snapshot.timeline)
  );
  const changes = [...planChanges.slice(0, 3), ...(infoChanged ? ["Competition logistics or timeline updated."] : [])].join("\n");
  const { data, error } = await sb.rpc("competition_share_gameplan", {
    _competition: competitionId, _expected: versionId, _actor: actor, _snapshot: snapshot, _change_summary: changes,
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
  let pdfError = false;
  try {
    const { fileApprovedGameplan } = await import("./gameplan-files.server");
    await fileApprovedGameplan(sb, competitionId, data.version_id, actor);
  } catch {
    pdfError = true;
  }
  return { id: data.version_id as string, version: data.version_number as number, sharedAt: data.delivered_at as string, pdfError };
}

export function briefingExport(prep: PrepRead, version: { id: string; version: number; plan: unknown; approved_at: string; created_at: string; briefing_snapshot?: BriefingSnapshot | null }) {
  const base = gameplanExport(prep, version);
  const snapshot = version.briefing_snapshot;
  if (!snapshot) return { ...base, outdatedBy: null, plan: athleteGameplan(version.plan) };
  const meet = snapshot.event;
  return {
    ...base,
    meet: meet.name, date: meet.meet_date, location: meet.location, session: meet.session_label,
    sessionStart: meet.lifting_start, sessionConfirmed: meet.sessionConfirmed, flight: meet.flight, category: meet.division,
    weightClass: meet.weight_class, incrementKg: meet.rules.incrementKg,
    zone: meet.timezone ? zoneLabel(snapshot.tz, new Date(`${meet.meet_date}T12:00:00Z`)) : base.zone,
    outdatedBy: null, timeline: snapshot.timeline, checklist: snapshot.checklist, plan: athleteGameplan(version.plan),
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
