/**
 * The coach's morning push for missing program data (program-gaps.ts): run by
 * pg_cron `program-gaps-tick` through /api/public/hooks/program-gaps-tick.
 * Every coaching client's gaps, read as the server (`program_gaps()` lets the
 * service role in as an admin), and one `program_gaps_due` push for each
 * client with a gap on a workout in the next ALERT_DAYS, to their coach and
 * the admins, at most once a client a day (`sourceId` = today + the workout).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildProgramGaps, EMPTY_PROGRAM_GAPS, gapsToAlert, strengthReadClientIds, type ProgramGapsData } from "@/lib/program-gaps";
import { fetchStrengthInputs } from "@/lib/strength-intel/read";
import { strengthRefsAsOf } from "@/lib/strength-intel/refs-as-of";
import type { StrengthRefs } from "@/lib/strength-intel/planning";

export async function runProgramGapsAlerts(admin: SupabaseClient): Promise<{ clients: number; alerted: number; sent: number }> {
  const { data, error } = await (admin as any).rpc("program_gaps", {});
  if (error) throw error;
  const raw = (data as ProgramGapsData | null) ?? EMPTY_PROGRAM_GAPS;
  // the strength read for a client with a % of it and nothing else to go by (one at a time: a year of sets each)
  const refs: Record<string, StrengthRefs | null> = {};
  for (const id of strengthReadClientIds(raw)) {
    try {
      const today = String(raw.clients.find((c) => c.id === id)?.today ?? "").slice(0, 10) || new Date().toISOString().slice(0, 10);
      refs[id] = strengthRefsAsOf(await fetchStrengthInputs(admin, id), today);
    } catch {
      /* not judged this morning */
    }
  }
  const gaps = buildProgramGaps({ ...raw, refs });
  const due = gapsToAlert(gaps);
  const { notifyAppEvent } = await import("@/lib/push/app-events.server");
  let sent = 0;
  for (const d of due) {
    const r = await notifyAppEvent(admin, "program_gaps_due", { clientId: d.clientId, sourceId: d.sourceId });
    sent += r.sent;
  }
  return { clients: gaps.length, alerted: due.length, sent };
}
