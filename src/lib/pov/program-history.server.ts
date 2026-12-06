import type { HistoryEntry } from "@/lib/my-program";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

type Db = SupabaseClient<Database>;

const archivedBlocks = (db: Db, clientId: string, userId: string) => db.from("pl_blocks")
  .select(`id,name,prep_id,start_date,end_date,sort_order,created_at,archived_at,source_template_block_key,source_template_id,source_athlete_program_id,
    prep:pl_preps!pl_blocks_prep_id_fkey(title,source_template_id),
    weeks:pl_weeks(id,week_index,archived,deleted_at,days:pl_days(id,day_index,title,is_optional,archived,deleted_at,scheduled_date,
      completions:pl_day_completions!pl_day_completions_day_id_fkey(completed_at),
      scheduled:pl_scheduled_workouts!pl_scheduled_workouts_source_day_id_fkey(scheduled_date),exercises:pl_exercise_rows(results:pl_row_results(id))))`)
  .eq("client_id", clientId).eq("created_by", userId).eq("archived", true)
  .order("start_date", { ascending: true, nullsFirst: false }).order("sort_order", { ascending: true, nullsFirst: false })
  .order("created_at").order("id");
type Block = NonNullable<Awaited<ReturnType<typeof archivedBlocks>>["data"]>[number];
type Marker = { program_key: string; reason: string; off_on: string; archived_at: string | null; hidden_at: string | null };

function values<T>(rows: T[], pick: (row: T) => string | null | undefined): string[] {
  return rows.flatMap((row) => { const value = pick(row); return value ? [value] : []; }).sort();
}

/** Same member-owned archived blocks, day facts and resume rule as member_program_history(). */
export function programHistoryEntry(blocks: Block[], marker: Marker | undefined, timezone: string,
  canConsume: boolean, published: Map<string, string>, owned: Map<string, { archived_at: string | null; forked_from: string | null }>): HistoryEntry {
  const first = blocks[0];
  const key = first.prep_id ?? first.id;
  const archived = values(blocks, (block) => block.archived_at).at(-1) ?? null;
  const offOn = marker?.off_on ?? new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(archived ? new Date(archived) : new Date());
  const template = first.prep?.source_template_id ?? blocks.find((block) => block.source_template_id)?.source_template_id ?? null;
  const programId = blocks.find((block) => block.source_athlete_program_id)?.source_athlete_program_id ?? null;
  const program = programId ? owned.get(programId) : null;
  const entry: HistoryEntry = {
    key, name: first.prep?.title?.trim() || first.name || "Program",
    reason: marker?.reason === "paused" || marker?.reason === "switched" ? marker.reason : "ended",
    off_on: offOn, off_at: marker?.archived_at ?? archived,
    start: values(blocks, (block) => block.start_date)[0] ?? null, end: values(blocks, (block) => block.end_date).at(-1) ?? null,
    blocks: blocks.length, weeks: 0, total: 0, done: 0, remaining: 0, days_per_week: null, next: null, last_trained: null,
    template_id: template, plan_id: template ? published.get(template) ?? null : null,
    program_id: program && !program.archived_at ? programId : null, copied: !!program?.forked_from,
    origin: programId ? "own" : template ? "jf" : "unknown", can_resume: false,
  };
  for (const block of blocks) {
    let previousWeek: number | undefined;
    for (const week of [...block.weeks].sort((a, b) => a.week_index - b.week_index)) {
      if (week.archived || week.deleted_at) continue;
      const days = week.days.filter((day) => !day.archived && !day.deleted_at).sort((a, b) => a.day_index - b.day_index);
      if (!days.length) continue;
      if (week.week_index !== previousWeek) entry.weeks++;
      previousWeek = week.week_index;
      entry.days_per_week = Math.max(entry.days_per_week ?? 0, days.filter((day) => !day.is_optional).length);
      for (const day of days) {
        const completed = values(day.completions, (log) => log.completed_at).at(-1) ?? null;
        const logged = day.exercises.some((exercise) => exercise.results.length > 0);
        const scheduled = values(day.scheduled, (row) => row.scheduled_date)[0] ?? day.scheduled_date ?? offOn;
        entry.total++;
        if (completed || logged) entry.done++;
        if (completed && (!entry.last_trained || completed > entry.last_trained)) entry.last_trained = completed;
        if (!day.completions.length && !logged && scheduled >= offOn) {
          entry.remaining++;
          entry.next ??= { week: entry.weeks, day: day.day_index, title: day.title };
        }
      }
    }
  }
  entry.can_resume = canConsume && entry.remaining > 0;
  return entry;
}

export async function readPovProgramHistory(db: Db, clientId: string, userId: string): Promise<HistoryEntry[]> {
  const { data: client, error } = await db.from("clients").select("service_tier,archived,timezone").eq("id", clientId).eq("user_id", userId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!client || client.archived) return [];
  const groups = new Map<string, Block[]>();
  for (let offset = 0; ; offset += 25) {
    const { data, error } = await archivedBlocks(db, clientId, userId).range(offset, offset + 24);
    if (error) throw new Error(error.message);
    for (const block of data) {
      if (block.source_template_block_key?.startsWith("at_home_backup")) continue;
      const key = block.prep_id ?? block.id;
      const group = groups.get(key);
      if (group) group.push(block);
      else groups.set(key, [block]);
    }
    if (data.length < 25) break;
  }
  if (!groups.size) return [];
  const access = await db.rpc("member_can_consume", { _user_id: userId });
  if (access.error) throw new Error(access.error.message);
  const entries: HistoryEntry[] = [];
  const all = [...groups.entries()];
  for (let offset = 0; offset < all.length; offset += 40) {
    const page = all.slice(offset, offset + 40);
    const blocks = page.flatMap(([, group]) => group);
    const templates = [...new Set(values(blocks, (block) => block.prep?.source_template_id ?? block.source_template_id))];
    const programs = [...new Set(values(blocks, (block) => block.source_athlete_program_id))];
    const [history, plans, programsOwned] = await Promise.all([
      db.from("member_program_history").select("program_key,reason,off_on,archived_at,hidden_at")
        .eq("user_id", userId).eq("client_id", clientId).in("program_key", page.map(([key]) => key)),
      templates.length ? db.from("member_plans").select("id,source_template_id").in("source_template_id", templates)
        .eq("status", "Published").eq("membership_status", "live").order("updated_at") : { data: [], error: null },
      programs.length ? db.from("athlete_programs").select("id,archived_at,forked_from").in("id", programs).eq("owner_id", userId) : { data: [], error: null },
    ]);
    const readError = history.error ?? plans.error ?? programsOwned.error;
    if (readError) throw new Error(readError.message);
    const markers = new Map((history.data ?? []).map((row) => [row.program_key, row]));
    const published = new Map((plans.data ?? []).flatMap((row) => row.source_template_id ? [[row.source_template_id, row.id] as const] : []));
    const owned = new Map((programsOwned.data ?? []).map((row) => [row.id, row]));
    for (const [key, group] of page) {
      const marker = markers.get(key);
      if (!marker?.hidden_at) entries.push(programHistoryEntry(group, marker, client.timezone ?? "America/Winnipeg", client.service_tier === "self_serve" && access.data === true, published, owned));
    }
  }
  return entries.sort((a, b) => (b.off_at ?? "").localeCompare(a.off_at ?? ""));
}
