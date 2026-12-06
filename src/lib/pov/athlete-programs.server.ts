import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import type { Author, BrowseFilters, BrowseScope, ProgramCard, ProgramDay, ProgramDetail } from "@/lib/athlete-programs";
import type { PovTarget } from "./pov-target";

type Db = SupabaseClient<Database>;
type Row = Database["public"]["Tables"]["athlete_programs"]["Row"];
type Profile = { author: Author; blocked: boolean; can_see: boolean };

/** The deployed read applies the selected member's blocks, private-account follows, and account visibility. */
function programAudience(db: Db, view: PovTarget) {
  const cache = new Map<string, Promise<Profile>>();
  return (id: string) => {
    let pending = cache.get(id);
    if (!pending) {
      pending = Promise.resolve(db.rpc("admin_pov_crew_read", {
        _session: view.sessionId, _read: "profile", _args: { _user_id: id },
      })).then(({ data, error }) => {
        if (error || !data) throw new Error("Couldn't verify this program's audience.");
        return data as unknown as Profile;
      });
      cache.set(id, pending);
    }
    return pending;
  };
}

type Audience = ReturnType<typeof programAudience>;

async function cardFor(row: Row, owner: Author, mine: boolean, audience: Audience): Promise<ProgramCard> {
  const source = row.forked_from_owner ? await audience(row.forked_from_owner) : null;
  const days = row.days as unknown as ProgramDay[];
  const plan = row.plan as { blocks?: unknown[] } | null;
  return {
    id: row.id, title: row.title, description: row.description, goal: row.goal as ProgramCard["goal"],
    level: row.level as ProgramCard["level"], weeks: row.weeks, blocks: plan ? plan.blocks?.length : 1,
    days_per_week: row.days_per_week, exercise_count: row.exercise_count, visibility: row.visibility as ProgramCard["visibility"],
    published_at: row.published_at, updated_at: row.updated_at, save_count: row.save_count, start_count: row.start_count,
    hidden: !!row.hidden_at, is_mine: mine, author: owner, day_titles: days.map((day) => day.title),
    forked_from: source && source.blocked === false ? { id: row.forked_from, author: source.author } : null,
  };
}

export async function povPrograms(db: Db, caller: Db, view: PovTarget, scope: BrowseScope, filters: BrowseFilters) {
  const audience = programAudience(caller, view);
  const mine = await db.rpc("community_main_account", { _user_id: view.userId });
  if (mine.error || !mine.data) throw new Error("Couldn't resolve the selected account.");
  if (scope === "mine") {
    // The live Mine RPC matches the actual login, including its unpublished drafts.
    let query = db.from("athlete_programs").select("*").eq("owner_id", view.userId).is("archived_at", null);
    if (filters.goal) query = query.eq("goal", filters.goal);
    if (filters.level) query = query.eq("level", filters.level);
    if (filters.days) query = query.eq("days_per_week", filters.days);
    const rows = await query.order("updated_at", { ascending: false });
    if (rows.error) throw new Error(rows.error.message);
    const q = filters.q?.trim().toLowerCase();
    const hits = rows.data.filter((row) => !q || (row.title + " " + (row.description ?? "")).toLowerCase().includes(q)).slice(0,60);
    if (!hits.length) return [];
    const author = await db.rpc("community_author", { _user_id: view.userId });
    if (author.error) throw new Error(author.error.message);
    return Promise.all(hits.map((row) => cardFor(row, author.data as Author, true, audience)));
  }

  // Start from the same ranked search as the actual page, then keep only target-visible results.
  // Additional pages fill the first 60 when hidden or blocked authors occur near the top.
  const results: ProgramCard[] = [];
  for (let offset = 0; results.length < 60; offset += 60) {
    const candidates = await caller.rpc("athlete_programs_browse", {
      _scope: "community", _q: filters.q?.trim() || undefined, _goal: filters.goal ?? undefined, _level: filters.level ?? undefined,
      _days: filters.days ?? undefined, _sort: filters.sort ?? "popular", _limit: 60, _offset: offset,
    });
    if (candidates.error) throw new Error(candidates.error.message);
    const cards = candidates.data as unknown as ProgramCard[];
    if (!cards.length) break;
    const meta = await db.from("athlete_programs").select("id,owner_id,visibility,hidden_at,archived_at,forked_from,forked_from_owner")
      .in("id", cards.map((card) => card.id)).eq("visibility", "community").is("hidden_at", null).is("archived_at", null);
    if (meta.error) throw new Error(meta.error.message);
    const byId = new Map(meta.data.map((row) => [row.id, row]));
    const visible = await Promise.all(cards.map(async (card) => {
      const row = byId.get(card.id);
      if (!row) return null;
      const profile = await audience(row.owner_id);
      if (profile.blocked !== false || profile.can_see !== true) return null;
      const source = row.forked_from_owner ? await audience(row.forked_from_owner) : null;
      return { ...card, author: profile.author, is_mine: profile.author?.user_id === mine.data,
        forked_from: source && source.blocked === false ? { id: row.forked_from, author: source.author } : null };
    }));
    results.push(...visible.filter((card): card is ProgramCard => card !== null));
    if (cards.length < 60) break;
  }
  return results.slice(0, 60);
}

export async function povProgram(db: Db, caller: Db, view: PovTarget, id: string): Promise<(Omit<ProgramDetail, "plan"> & { plan: Row["plan"] }) | null> {
  const audience = programAudience(caller, view);
  const [meta, myMain] = await Promise.all([
    db.from("athlete_programs").select("id,owner_id,visibility,hidden_at,archived_at").eq("id", id).maybeSingle(),
    db.rpc("community_main_account", { _user_id: view.userId }),
  ]);
  if (meta.error || myMain.error) throw new Error("Couldn't read this program.");
  const item = meta.data;
  if (!item) return null;
  const owner = await db.rpc("community_main_account", { _user_id: item.owner_id });
  if (owner.error || !owner.data || !myMain.data) throw new Error("Couldn't resolve the program owner.");
  const mine = owner.data === myMain.data;
  if (!mine && (item.visibility !== "community" || item.hidden_at || item.archived_at)) return null;
  const profile = await audience(item.owner_id);
  if (!mine && (profile.blocked !== false || profile.can_see !== true)) return null;
  let read = db.from("athlete_programs").select("*").eq("id", id).eq("owner_id", item.owner_id);
  if (!mine) read = read.eq("visibility", "community").is("hidden_at", null).is("archived_at", null);
  const { data: row, error } = await read.maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) return null;
  const plan = row.plan as { blocks?: { weeks?: { days?: ProgramDay[] }[] }[] } | null;
  const days = row.days as unknown as ProgramDay[];
  const allDays = [...days, ...(plan?.blocks ?? []).flatMap((b) => (b.weeks ?? []).flatMap((w) => w.days ?? []))];
  const ids = [...new Set(allDays.flatMap((day) => day.exercises.map((exercise) => exercise.exercise_id)).filter(Boolean))];
  const [card, copied, ...library] = await Promise.all([
    cardFor(row, profile.author, mine, audience),
    db.from("athlete_programs").select("id").eq("owner_id", view.userId).eq("forked_from", id).is("archived_at", null).limit(1),
    ...Array.from({ length: Math.ceil(ids.length / 80) }, (_, i) => db.from("exercises").select("id,name,muscle_group,equipment").in("id", ids.slice(i*80,(i+1)*80))),
  ] as const);
  if (copied.error) throw new Error(copied.error.message);
  const info: NonNullable<ProgramDetail["exercise_info"]> = {};
  for (const page of library) {
    if (page.error) throw new Error(page.error.message);
    for (const { id, ...exercise } of page.data) info[id] = exercise;
  }
  return { ...card, hidden_reason: row.owner_id === view.userId ? row.hidden_reason : null, can_moderate: false, copied: !!copied.data.length,
    days: days.map((day) => ({ ...day, exercises: day.exercises.map((e) => ({ ...e, ...info[e.exercise_id] })) })), plan: row.plan, exercise_info: info };
}
