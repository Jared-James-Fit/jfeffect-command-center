/**
 * Cleo and training programs: the exercise library, program templates and a
 * block's full layout (lookups), plus what Cleo's program cards say and do.
 * Server-only.
 *
 * Rules every program change follows:
 * - Exercises come from the library only (resolve_exercise_id + search). Cleo
 *   never creates an exercise, so there are no near-duplicates.
 * - A day the client has started or logged is never edited: deleting a row
 *   deletes its logged sets (pl_row_results cascades), and history stays as
 *   it was trained.
 * - Writes use the person's own session, in the same row shapes as the
 *   program editor (pl-programs.ts), so the editor shows them as its own.
 * - New days get dates the way template assignment does: the client's
 *   committed training days (realignClientToCommittedDays), or the weekdays
 *   the coach named.
 */
import { wellFormed } from "@/lib/well-formed";
import { tool } from "ai";
import { z } from "zod";
import { rpcRead } from "@/lib/permissions.server";
import { filterPrimaryProgramBlocks } from "@/lib/at-home-backup";
import { rxText, rxToRow, trainingDayDates, weekdayLabel, withLoadUnits, type Rx, type Weekday } from "@/lib/cleo-program";
import { carryPlanDayRules } from "@/lib/client-nutrition-day";
import { lowValueReason, EXERCISE_STANDARD } from "@/lib/program-intel/exercise-standard";
import { ACCESSORY_FLOW_HINT } from "@/lib/program-intel/accessory-flow";
import { coachingTemplates, isMembersProgram } from "@/lib/programs/library-view";

type Db = any;

function rows<T = any>(res: { data: T[] | null; error: any }, what: string): T[] {
  if (res.error) throw new Error(`${what}: ${res.error.message}`);
  return res.data ?? [];
}

function clip(text: string, max = 16_000): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n… (cut off; ask for fewer weeks)`;
}

function safe<A>(name: string, fn: (args: A) => Promise<string>) {
  return async (args: A) => {
    try {
      return wellFormed(clip(await fn(args)));
    } catch (e: any) {
      return wellFormed(`Couldn't read ${name}: ${e?.message ?? "error"}. Tell the person you couldn't load it; don't guess.`);
    }
  };
}

function clientLabel(c: any): string {
  return (c?.full_name ?? "").trim() || `${c?.preferred_name || c?.first_name || ""} ${c?.last_name ?? ""}`.trim() || c?.email || "the client";
}

// ---------------------------------------------------------------------------
// Lookups

export function cleoProgramTools({ db, today, userId: actorId = null }: { db: Db; today: string; userId?: string | null }) {
  return {
    exercise_library: tool({
      description:
        `Find exercises in the app's exercise library by name. Program changes can only use exercises from here (by id). If nothing fits, say so and suggest the closest ones; never make one up. Results marked "below the exercise standard" shouldn't go in a program unless the coach asked for that exact exercise.\n\n${EXERCISE_STANDARD}\n\n${ACCESSORY_FLOW_HINT}`,
      inputSchema: z.object({ query: z.string().trim().min(2).max(60) }),
      execute: safe("the exercise library", async ({ query }) => {
        const [{ searchableLibrary }, { searchExercises }, exact] = await Promise.all([
          import("@/lib/exercise-search-library.server"),
          import("@/lib/exercise-search"),
          rpcRead(db, "resolve_exercise_id", { _name: query }),
        ]);
        // the app's own exercise search: any word order, shorthand ("RDL", "DB"), plurals, typos, aliases
        const lib = await searchableLibrary(db, { mine: true });
        const found = searchExercises(lib, query, { limit: 12 });
        const exactId: string | null = typeof exact?.data === "string" ? exact.data : null;
        const list = found.results.map((r) => ({ e: r.exercise, alternative: !!r.alternative }));
        if (exactId && !list.some((x) => x.e.id === exactId)) {
          const e = lib.find((x) => x.id === exactId);
          if (e) list.unshift({ e, alternative: false });
        }
        list.sort((a, b) => (a.e.id === exactId ? -1 : b.e.id === exactId ? 1 : 0));
        if (!list.length) return `No library exercise matches "${query}". Try another name (e.g. "back squat", "RDL", "lat pulldown").`;
        const head = found.hasExactMatches || exactId
          ? `Library matches for "${query}", best first (use the id):`
          : `Nothing in the library is "${query}". The closest, which are different exercises (say so if you suggest one):`;
        return [
          head,
          ...list.slice(0, 12).map(({ e, alternative }) => `- ${e.name} | id ${e.id} | ${e.primary_muscle_group ?? e.muscle_group ?? "?"}${e.category ? ` | ${e.category}` : ""}${e.video_url ? " | has demo video" : ""}${e.id === exactId ? " | exact match" : ""}${alternative ? " | an alternative, not the same exercise" : ""}${lowValueReason(e.name) ? ` | below the exercise standard: ${lowValueReason(e.name)}` : ""}`),
        ].join("\n");
      }),
    }),

    program_history: tool({
      description:
        "A client's program history: every program or nutrition change Cleo made (newest first) with version ids, and whether it was already undone. Use it to undo a change (restore_program_version) or to answer what changed.",
      inputSchema: z.object({ client_id: z.string().uuid() }),
      execute: safe("the program history", async ({ client_id }) => {
        const { listVersions } = await import("@/lib/cleo-history.server");
        const list = await listVersions(db, client_id, 15);
        if (!list.length) return "No changes in their program history yet.";
        return [
          "Program history (newest first):",
          ...list.map((v) => `- ${v.createdAt.slice(0, 16).replace("T", " ")} UTC | ${v.kind} | version id ${v.id} | ${v.restoredAt ? "already undone" : v.canUndo ? "can undo" : "restore point"} | ${v.summary.split("\n").slice(0, 3).join(" / ").slice(0, 300)}`),
        ].join("\n");
      }),
    }),

    program_templates: tool({
      description: "Program templates in the library (name, type, style, weeks, days per week, sharing, whether they're yours) with their ids, for assigning a client a program or managing the library. The JF Effect membership programs aren't here: members start those themselves.",
      inputSchema: z.object({ query: z.string().trim().max(60).optional(), include_archived: z.boolean().optional().describe("Archived programs too (to restore one).") }),
      execute: safe("program templates", async ({ query, include_archived }) => {
        let q = db.from("pl_templates").select("*").order("updated_at", { ascending: false }).limit(40);
        if (!include_archived) q = q.eq("archived", false);
        if (query) q = q.ilike("name", `%${query.replace(/[%_]/g, "")}%`);
        // the members' programs (JF Effect library) live in the membership app, never on a coaching client
        const list = coachingTemplates(rows<any>(await q, "templates"));
        if (!list.length) return query ? `No template matches "${query}".` : "There are no program templates.";
        return [
          "Program templates:",
          ...list.map((t) => `- ${t.name} | id ${t.id} | ${t.template_type ?? "?"} | ${t.training_style ?? "?"} | ${t.weeks ?? "?"} weeks | ${t.days_per_week ?? "?"} days/week${t.status ? ` | ${t.status}` : ""} | sharing ${t.visibility ?? "private"}${t.owner_user_id === actorId ? " | yours" : ""}${t.archived ? " | archived" : ""}`),
        ].join("\n");
      }),
    }),

    program_detail: tool({
      description:
        "A block's full layout: weeks, days (day ids, dates, done or not) and every exercise row (row ids, exercise, sets x reps, RPE/RIR, load or %, rest, notes). Use before editing. Pass client_id for their current block, or block_id.",
      inputSchema: z.object({
        client_id: z.string().uuid().optional(),
        block_id: z.string().uuid().optional(),
        weeks: z.array(z.number().int().min(1).max(52)).max(8).optional().describe("Only these week numbers. Default: the current week and the next one."),
      }),
      execute: safe("the program", async ({ client_id, block_id, weeks }) => {
        let block: any = null;
        if (block_id) {
          block = (await db.from("pl_blocks").select("*").eq("id", block_id).maybeSingle()).data;
        } else if (client_id) {
          const all = filterPrimaryProgramBlocks(rows<any>(await db.from("pl_blocks").select("*").eq("client_id", client_id).eq("archived", false).order("start_date", { ascending: false }), "blocks"));
          block =
            all.find((b) => b.status === "Active" && (!b.start_date || b.start_date <= today) && (!b.end_date || b.end_date >= today)) ??
            all.find((b) => b.status === "Active") ??
            all[0] ??
            null;
        }
        if (!block) return "No program block found. Use training_program to list their blocks, or build one.";
        const wk = rows<any>(await db.from("pl_weeks").select("*").eq("block_id", block.id).is("deleted_at", null).order("week_index"), "weeks").filter((w) => !w.archived);
        const current = wk.find((w) => w.start_date && w.end_date && w.start_date <= today && w.end_date >= today)?.week_index ?? wk[0]?.week_index ?? 1;
        const pick = new Set(weeks?.length ? weeks : [current, current + 1]);
        const shown = wk.filter((w) => pick.has(w.week_index));
        const days = shown.length
          ? rows<any>(await db.from("pl_days").select("*").in("week_id", shown.map((w) => w.id)).eq("archived", false).is("deleted_at", null).order("day_index"), "days")
          : [];
        const dayIds = days.map((d) => d.id);
        const [rowRes, compRes, schedRes] = await Promise.all([
          dayIds.length ? db.from("pl_exercise_rows").select("*, exercises(name)").in("day_id", dayIds).order("sort_order") : Promise.resolve({ data: [], error: null }),
          dayIds.length ? db.from("pl_day_completions").select("day_id, completed_at, started_at, in_progress_at").in("day_id", dayIds) : Promise.resolve({ data: [], error: null }),
          dayIds.length ? db.from("pl_scheduled_workouts").select("id, source_day_id, scheduled_date").eq("client_id", block.client_id).in("source_day_id", dayIds) : Promise.resolve({ data: [], error: null }),
        ]);
        const rws = rows<any>(rowRes as any, "rows");
        // Where each day actually sits on their calendar (it may have been moved).
        const onCalendar = new Map<string, string[]>();
        for (const sw of rows<any>(schedRes as any, "scheduled workouts")) {
          onCalendar.set(sw.source_day_id, [...(onCalendar.get(sw.source_day_id) ?? []), `${weekdayOf(sw.scheduled_date)} ${sw.scheduled_date} (scheduled workout id ${sw.id})`]);
        }
        const touched = new Map<string, string>();
        for (const c of rows<any>(compRes as any, "completions")) {
          if (c.completed_at) touched.set(c.day_id, "DONE");
          else if ((c.started_at || c.in_progress_at) && !touched.has(c.day_id)) touched.set(c.day_id, "STARTED");
        }
        const lines = [
          `${block.name} | block id ${block.id} | ${block.status} | ${block.client_visible ? "published (client sees it)" : "HIDDEN from client"} | ${block.start_date ?? "?"} to ${block.end_date ?? "?"} | ${wk.length} weeks (current week ${current})`,
        ];
        if (block.coach_notes) lines.push(`Coach notes: ${String(block.coach_notes).slice(0, 300)}`);
        for (const w of shown) {
          lines.push(`Week ${w.week_index}${w.start_date ? ` (${w.start_date} to ${w.end_date ?? "?"})` : ""}${w.phase ? ` | ${w.phase}` : ""}:`);
          for (const d of days.filter((x) => x.week_id === w.id)) {
            const dayRows = rws.filter((x) => x.day_id === d.id);
            const cal = onCalendar.get(d.id);
            const when = cal?.length ? ` | on calendar: ${cal.join(", ")}` : d.scheduled_date ? ` | ${weekdayOf(d.scheduled_date)} ${d.scheduled_date}` : "";
            lines.push(`  Day ${d.day_index}${d.title ? ` "${d.title}"` : ""}${d.subtitle ? ` (${d.subtitle})` : ""} | day id ${d.id}${when} | ${dayRows.length} exercise${dayRows.length === 1 ? "" : "s"}${touched.has(d.id) ? ` | ${touched.get(d.id)} (locked)` : ""}${d.is_custom ? " | custom extra workout (not linked)" : ""}`);
            dayRows.forEach((r, i) => {
              lines.push(`    ${i + 1}. ${r.exercises?.name ?? r.exercise_name_override ?? "Exercise"} | row id ${r.id} | ${rxText(r) || "no prescription yet"}`);
            });
          }
        }
        if (!shown.length) lines.push("No weeks match.");
        return lines.join("\n");
      }),
    }),
  };
}

function weekdayOf(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-CA", { timeZone: "UTC", weekday: "short" });
}

// ---------------------------------------------------------------------------
// Shared checks

async function exerciseNames(db: Db, ids: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return new Map();
  const list = rows<any>(await db.from("exercises").select("id, name, archived").in("id", uniq), "exercises");
  const map = new Map(list.filter((e) => !e.archived).map((e) => [e.id, e.name as string]));
  const missing = uniq.filter((id) => !map.has(id));
  if (missing.length) throw new Error("One of those exercises isn't in the library. Look it up with exercise_library and use its id.");
  return map;
}

/**
 * What the coach should check on new nutrition targets before they go out (Nov 18 2026): the same
 * coachChecks the Nutrition Update review runs (calories against their macros at 4/4/9, under the
 * 1,200 / 1,500 kcal floor, fat under 0.5 g/kg, protein under 1.2 g/kg from their latest weigh-in).
 */
async function nutritionChecks(db: Db, clientId: string, days: Array<{ day_label: string; calories?: number | null; protein?: number | null; carbs?: number | null; fats?: number | null }>): Promise<string[]> {
  const { coachChecks } = await import("@/lib/nutrition-targets/nutrition-intel");
  const { data: c } = await db.from("clients").select("sex, user_id").eq("id", clientId).maybeSingle();
  let bodyweightKg: number | null = null;
  if (c?.user_id) {
    const { data: w } = await db.from("progress_bodyweight").select("weight_value, weight_unit").eq("user_id", c.user_id).order("logged_date", { ascending: false }).limit(1).maybeSingle();
    const v = Number(w?.weight_value);
    if (Number.isFinite(v) && v > 0) bodyweightKg = /lb/i.test(String(w?.weight_unit ?? "")) ? v / 2.2046226218 : v;
  }
  return coachChecks({
    days: days.map((d) => ({ label: d.day_label, kcal: d.calories ?? null, protein: d.protein ?? null, carbs: d.carbs ?? null, fat: d.fats ?? null })),
    bodyweightKg,
    female: /^f/i.test(String(c?.sex ?? "")),
    safety: [],
  });
}

async function client(db: Db, id: string) {
  const { data, error } = await db.from("clients").select("id, full_name, preferred_name, first_name, last_name, email, committed_training_days, preferred_weight_unit").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("I couldn't find that client.");
  return data;
}

/** A block and its client, for a card's words. */
async function blockOf(db: Db, blockId: string) {
  const { data, error } = await db.from("pl_blocks").select("id, name, client_id, weeks, start_date, end_date").eq("id", blockId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("I couldn't find that block.");
  return { ...data, client: await client(db, data.client_id) };
}

/** Days the client has started or logged (never edited), among `dayIds`. */
export async function lockedDays(db: Db, dayIds: string[]): Promise<Set<string>> {
  if (!dayIds.length) return new Set();
  const [comps, rws] = await Promise.all([
    db.from("pl_day_completions").select("day_id, completed_at, started_at, in_progress_at").in("day_id", dayIds),
    db.from("pl_exercise_rows").select("id, day_id").in("day_id", dayIds),
  ]);
  const locked = new Set<string>();
  for (const c of rows<any>(comps as any, "completions")) if (c.completed_at || c.started_at || c.in_progress_at) locked.add(c.day_id);
  const rowList = rows<any>(rws as any, "rows");
  if (rowList.length) {
    const logged = rows<any>(await db.from("pl_row_results").select("row_id").in("row_id", rowList.map((r) => r.id).slice(0, 500)).limit(1000), "logged sets");
    const byRow = new Map(rowList.map((r) => [r.id, r.day_id]));
    for (const l of logged) locked.add(byRow.get(l.row_id));
  }
  return locked;
}

/** The day and, for scope "future", the same day in later weeks that aren't custom or locked. */
export async function targetDays(db: Db, dayId: string, scope: "this" | "future") {
  const { data: day } = await db.from("pl_days").select("id, week_id, day_index, title, is_custom").eq("id", dayId).maybeSingle();
  if (!day) throw new Error("I couldn't find that program day.");
  const { data: week } = await db.from("pl_weeks").select("id, block_id, week_index").eq("id", day.week_id).maybeSingle();
  if (!week) throw new Error("I couldn't find that program week.");
  const { data: block } = await db.from("pl_blocks").select("id, name, client_id").eq("id", week.block_id).maybeSingle();
  let days = [{ ...day, week_index: week.week_index }];
  if (scope === "future") {
    const later = rows<any>(await db.from("pl_weeks").select("id, week_index").eq("block_id", week.block_id).gt("week_index", week.week_index).is("deleted_at", null), "weeks");
    if (later.length) {
      const idx = new Map(later.map((w) => [w.id, w.week_index]));
      const more = rows<any>(await db.from("pl_days").select("id, week_id, day_index, title, is_custom").in("week_id", later.map((w) => w.id)).eq("day_index", day.day_index).eq("archived", false).is("deleted_at", null), "days");
      days = days.concat(more.filter((d) => !d.is_custom).map((d) => ({ ...d, week_index: idx.get(d.week_id) })));
    }
  }
  const locked = await lockedDays(db, days.map((d) => d.id));
  return { block, week, origin: day, days: days.filter((d) => !locked.has(d.id)).sort((a, b) => a.week_index - b.week_index), lockedCount: days.filter((d) => locked.has(d.id)).length, originLocked: locked.has(day.id) };
}

/**
 * What remove_workout takes away. An extra workout card (a custom day) goes
 * completely: the card and its calendar entries. A regular program day only
 * comes off the calendar; the day stays in the block. Never anything started
 * or logged.
 */
export async function workoutToRemove(db: Db, p: { workout_id?: string; day_id?: string }) {
  let instance: any = null;
  let dayId = p.day_id ?? null;
  if (p.workout_id) {
    const { data } = await db.from("pl_scheduled_workouts").select("*").eq("id", p.workout_id).maybeSingle();
    if (!data) throw new Error("I couldn't find that scheduled workout.");
    instance = data;
    dayId = data.source_day_id;
  }
  if (!dayId) throw new Error("Say which workout: a scheduled workout id or a day id from program_detail.");
  const { data: day } = await db.from("pl_days").select("*").eq("id", dayId).maybeSingle();
  if (!day) throw new Error("I couldn't find that workout.");
  const { data: week } = await db.from("pl_weeks").select("block_id").eq("id", day.week_id).maybeSingle();
  const { data: block } = week ? await db.from("pl_blocks").select("id, name, client_id").eq("id", week.block_id).maybeSingle() : { data: null };
  if (!block?.client_id) throw new Error("That workout isn't on a client's program.");
  const card = !!day.is_custom;
  const scheduled = card
    ? rows<any>(await db.from("pl_scheduled_workouts").select("*").eq("source_day_id", day.id), "scheduled workouts")
    : instance
    ? [instance]
    : rows<any>(await db.from("pl_scheduled_workouts").select("*").eq("source_day_id", day.id).eq("client_id", block.client_id), "scheduled workouts");
  if (!card && !scheduled.length) {
    throw new Error(day.scheduled_date
      ? "That workout is dated on the program itself, so it can't just come off the calendar (it would be placed back on their training days). Move it to another day, or take it out of the program by editing it."
      : "That program day isn't on their calendar. To take it out of the program itself, edit the program instead.");
  }
  if ((await lockedDays(db, [day.id])).has(day.id)) throw new Error("That workout has been started or logged, so it stays.");
  if (scheduled.length) {
    const { data: started } = await db
      .from("pl_day_completions")
      .select("completed_at, started_at, in_progress_at")
      .in("scheduled_workout_id", scheduled.map((s) => s.id));
    if ((started ?? []).some((c: any) => c.completed_at || c.started_at || c.in_progress_at)) throw new Error("That workout has been started or logged, so it stays.");
  }
  const dayRows = card ? rows<any>(await db.from("pl_exercise_rows").select("*").eq("day_id", day.id).order("sort_order"), "rows") : [];
  return { card, day, rows: dayRows, scheduled, block, clientId: block.client_id as string };
}

/** A workout dated on the program itself (no schedule entry), as move_workout moves it: never one that's logged. */
export async function datedDayToMove(db: Db, dayId: string | undefined) {
  if (!dayId) throw new Error("Say which workout: a workout id or a day id from training_program.");
  const { data: day } = await db.from("pl_days").select("id, week_id, title, day_index, scheduled_date").eq("id", dayId).maybeSingle();
  if (!day) throw new Error("I couldn't find that workout.");
  const { data: entry } = await db.from("pl_scheduled_workouts").select("id").eq("source_day_id", day.id).limit(1);
  if ((entry ?? []).length) throw new Error("That workout is on the schedule with its own workout id: move it by that id (training_program lists it).");
  if (!day.scheduled_date) throw new Error("That workout has no date yet. Placing it is the Training tab's Place them.");
  const { data: week } = await db.from("pl_weeks").select("block_id").eq("id", day.week_id).maybeSingle();
  const { data: block } = week ? await db.from("pl_blocks").select("id, client_id").eq("id", week.block_id).maybeSingle() : { data: null };
  if (!block?.client_id) throw new Error("That workout isn't on a client's program.");
  if ((await lockedDays(db, [day.id])).has(day.id)) throw new Error("That workout has been started or logged, so it stays on the day it was trained.");
  return { day, clientId: block.client_id as string };
}

// ---------------------------------------------------------------------------
// Cards

const PROGRAM_KINDS = ["assign_program_template", "build_program", "edit_program_day", "edit_program_days", "edit_block", "delete_block", "add_workout", "remove_workout", "publish_program", "move_workout", "correct_logged_exercise", "set_nutrition_targets"] as const;
export type ProgramKind = (typeof PROGRAM_KINDS)[number];
export function isProgramKind(k: string): k is ProgramKind {
  return (PROGRAM_KINDS as readonly string[]).includes(k);
}

/** "⚠ X is below the exercise standard: …" lines for the coach's card, one per exercise. */
function standardWarnings(names: Iterable<string | undefined>): string[] {
  const out = new Map<string, string>();
  for (const n of names) {
    const why = n ? lowValueReason(n) : null;
    if (n && why && !out.has(n)) out.set(n, `⚠ ${n} is below the exercise standard: ${why}.`);
  }
  return [...out.values()];
}

function longDate(iso: string): string {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-CA", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" });
}

/** Any load in the params with no kg / lb on it. */
function hasBareLoad(v: any): boolean {
  if (Array.isArray(v)) return v.some(hasBareLoad);
  if (!v || typeof v !== "object") return false;
  if (typeof v.load === "number" && v.load_unit !== "kg" && v.load_unit !== "lb") return true;
  return Object.values(v).some(hasBareLoad);
}

/**
 * The same params with a unit on every load (withLoadUnits): the row's own
 * unit when it already has a fixed load, else the athlete's. The approval card
 * and the save both read the result, so what the coach approves is what's saved.
 */
export async function withUnits(db: Db, kind: ProgramKind, p: any): Promise<any> {
  if (kind === "edit_program_days") {
    const edits = [];
    for (const e of p.edits) edits.push({ ...e, changes: (await withUnits(db, "edit_program_day", { day_id: e.day_id, scope: "this", changes: e.changes })).changes });
    return { ...p, edits };
  }
  if (!(kind === "build_program" || kind === "edit_program_day" || kind === "add_workout") || !hasBareLoad(p)) return p;
  let clientId: string | null = p.client_id ?? null;
  if (!clientId && p.day_id) {
    const { data } = await db.from("pl_days").select("pl_weeks(pl_blocks(client_id))").eq("id", p.day_id).maybeSingle();
    clientId = (data as any)?.pl_weeks?.pl_blocks?.client_id ?? null;
  }
  let fallback: "kg" | "lb" = "lb";
  if (clientId) {
    const { data } = await db.from("clients").select("preferred_weight_unit").eq("id", clientId).maybeSingle();
    if ((data as any)?.preferred_weight_unit === "kg") fallback = "kg";
  }
  const rowIds = (Array.isArray(p.changes) ? p.changes : []).map((c: any) => c?.row_id).filter((x: unknown): x is string => typeof x === "string");
  const rowUnits = new Map<string, "kg" | "lb">();
  if (rowIds.length) {
    const { data } = await db.from("pl_exercise_rows").select("id, load_unit, load_kg, load_lb").in("id", rowIds);
    for (const r of (data ?? []) as any[]) {
      const u = r.load_unit === "kg" || r.load_unit === "lb" ? r.load_unit
        : r.load_kg != null && r.load_lb == null ? "kg" : r.load_lb != null && r.load_kg == null ? "lb" : null;
      if (u && (r.load_kg != null || r.load_lb != null)) rowUnits.set(r.id, u);
    }
  }
  return withLoadUnits(p, fallback, rowUnits);
}

export async function describeProgramAction(db: Db, kind: ProgramKind, p: any, today: string): Promise<string> {
  p = await withUnits(db, kind, p);
  switch (kind) {
    case "assign_program_template": {
      const c = await client(db, p.client_id);
      const { data: t } = await db.from("pl_templates").select("name, weeks, days_per_week, archived, tags").eq("id", p.template_id).maybeSingle();
      if (!t || t.archived) throw new Error("I couldn't find that template.");
      if (isMembersProgram(t.tags)) throw new Error(`"${t.name}" is a membership app program: members start it themselves, it isn't put on a coaching client.`);
      const days = (c.committed_training_days ?? []) as string[];
      return [
        `Put ${clientLabel(c)} on "${p.name ?? t.name}" (${t.weeks ?? "?"} weeks, ${t.days_per_week ?? "?"} days/week) starting ${longDate(p.start_date)}.`,
        days.length ? `Workouts land on their training days (${days.join(", ")}).` : `They have no training days set, so the workouts won't have dates until their schedule is set.`,
        p.publish ? `${clientLabel(c)} sees it right away.` : "Hidden from them until you publish it.",
      ].join("\n");
    }
    case "build_program": {
      const c = await client(db, p.client_id);
      const names = await exerciseNames(db, p.days.flatMap((d: any) => d.exercises.map((e: any) => e.exercise_id)));
      const committed = (c.committed_training_days ?? []) as string[];
      const when = p.training_days
        ? (p.training_days as Weekday[]).map(weekdayLabel).join("/")
        : committed.length
        ? `their training days (${committed.join(", ")})`
        : "no dates yet (they have no training days set)";
      const lines = [
        `Build "${p.name}" for ${clientLabel(c)}: ${p.weeks} week${p.weeks === 1 ? "" : "s"} from ${longDate(p.start_date)}, ${p.days.length} day${p.days.length === 1 ? "" : "s"} a week on ${when}.`,
      ];
      p.days.forEach((d: any, i: number) => {
        lines.push(`Day ${i + 1}: ${d.title}${d.focus ? ` (${d.focus})` : ""}`);
        for (const e of d.exercises) {
          const prog = (e.weeks ?? []).map((w: any) => `wk${w.week} ${rxText(w)}`).join("; ");
          lines.push(`- ${names.get(e.exercise_id)}: ${rxText(e) || "no prescription"}${prog ? ` | ${prog}` : ""}`);
        }
      });
      lines.push(...standardWarnings(names.values()));
      lines.push(p.publish ? `${clientLabel(c)} sees it right away.` : "Hidden from them until you publish it.");
      return lines.join("\n");
    }
    case "edit_program_day": {
      const t = await targetDays(db, p.day_id, p.scope);
      if (t.originLocked) throw new Error("That day has already been started or logged, so its plan stays as trained. If they did a different exercise than planned, use propose_correct_logged_exercise on that row instead (their logged sets stay).");
      const rowIds = p.changes.map((c: any) => c.row_id).filter(Boolean);
      const rowList = rowIds.length ? rows<any>(await db.from("pl_exercise_rows").select("id, day_id, exercises(name), exercise_name_override").in("id", rowIds), "rows") : [];
      const rowName = new Map(rowList.map((r) => [r.id, r.exercises?.name ?? r.exercise_name_override ?? "exercise"]));
      for (const r of rowList) if (r.day_id !== p.day_id) throw new Error("Every row has to be on the day being edited.");
      if (rowList.length !== new Set(rowIds).size) throw new Error("One of those rows isn't on that day anymore. Look at program_detail again.");
      const names = await exerciseNames(db, p.changes.map((c: any) => c.exercise_id).filter(Boolean));
      const { data: c } = t.block?.client_id ? await db.from("clients").select("full_name, preferred_name, first_name, last_name, email").eq("id", t.block.client_id).maybeSingle() : { data: null };
      const weeksTouched = t.days.map((d: any) => d.week_index);
      const lines = [
        `${clientLabel(c)}'s ${t.block?.name ?? "program"}, week ${t.days[0]?.week_index ?? "?"} day ${t.origin.day_index}${t.origin.title ? ` "${t.origin.title}"` : ""}${p.scope === "future" && weeksTouched.length > 1 ? `, and the same day in weeks ${weeksTouched.slice(1).join(", ")}` : ""}:`,
      ];
      for (const ch of p.changes) {
        if (ch.op === "update") lines.push(`- ${rowName.get(ch.row_id)}: ${rxText(ch)}`);
        if (ch.op === "swap") lines.push(`- Swap ${rowName.get(ch.row_id)} for ${names.get(ch.exercise_id)}${rxText(ch) ? `: ${rxText(ch)}` : ""}`);
        if (ch.op === "add") lines.push(`- Add ${names.get(ch.exercise_id)}: ${rxText(ch) || "no prescription"}`);
        if (ch.op === "remove") lines.push(`- Remove ${rowName.get(ch.row_id)}`);
        if (ch.op === "move") lines.push(`- Move ${rowName.get(ch.row_id)} to ${ch.position === 0 ? "first" : `position ${ch.position + 1}`}`);
      }
      lines.push(...standardWarnings(names.values()));
      if (t.lockedCount) lines.push(`${t.lockedCount} started or logged day${t.lockedCount === 1 ? "" : "s"} left as trained.`);
      return lines.join("\n");
    }
    case "edit_program_days": {
      const parts: string[] = [];
      for (const e of p.edits) parts.push(await describeProgramAction(db, "edit_program_day", { day_id: e.day_id, scope: "this", changes: e.changes }, today));
      return [`${p.edits.length} workout${p.edits.length === 1 ? "" : "s"}:`, ...parts].join("\n\n");
    }
    case "edit_block": {
      const b = await blockOf(db, p.block_id);
      const who = clientLabel(b.client);
      const it = `${who}'s "${b.name}"`;
      switch (p.op) {
        case "rename":
          return `Rename ${it} to "${p.name}".`;
        case "duplicate":
          return `Duplicate ${it} as "${p.name ?? `${b.name} (copy)`}", right after it: same weeks, workouts and prescriptions, as a hidden draft with no dates.`;
        case "move": {
          const { clientBlockList } = await import("@/lib/block-ops");
          const list = await clientBlockList(db, b.client_id);
          const at = list.findIndex((x) => x.id === b.id);
          const to = Math.min(p.position, list.length);
          if (at + 1 === to) throw new Error(`"${b.name}" is already block ${to}.`);
          return `Move ${it} from block ${at + 1} to block ${to} of ${list.length}.`;
        }
        case "set_dates":
          return [`Change ${it} to start ${longDate(p.start_date)}${p.end_date ? ` and end ${longDate(p.end_date)}` : " (same length)"}.`, "Its unlogged future workouts move with it; done workouts stay on the days they were trained."].join("\n");
        case "add_weeks":
          return `Add ${p.weeks ?? 1} empty week${(p.weeks ?? 1) === 1 ? "" : "s"} to the end of ${it} (now ${b.weeks ?? "?"} weeks).`;
        case "remove_weeks":
          return `Remove the last ${p.weeks ?? 1} week${(p.weeks ?? 1) === 1 ? "" : "s"} of ${it} (now ${b.weeks ?? "?"} weeks). A week with anything logged stops it.`;
        case "copy_week":
          return `Copy week ${p.week} of ${it} (workouts and exercises) to a new week ${(b.weeks ?? 0) + 1} at the end. Week ${p.week} doesn't change.`;
      }
      throw new Error("Unknown block change.");
    }
    case "delete_block": {
      const { blockDeleteFacts } = await import("@/lib/block-ops");
      const { deleteProgramCopy } = await import("@/lib/program-delete");
      const f = await blockDeleteFacts(db, p.block_id, today);
      const c = await client(db, f.clientId);
      if (f.status === "Archived" && f.logged) throw new Error(`"${f.name}" is already archived with its history kept. There's nothing more to delete.`);
      const copy = deleteProgramCopy({ name: f.name, firstName: c.preferred_name ?? c.first_name ?? null, weeks: f.weeks, workouts: f.workouts, logged: f.logged, archived: f.status === "Archived", start: f.start, end: f.end, today });
      const lines = [`Delete ${clientLabel(c)}'s "${f.name}" (${f.status.toLowerCase()} block).`, ...copy.lines];
      if (p.replacement_block_id) {
        const r = f.replacements.find((x) => x.id === p.replacement_block_id);
        if (!r) throw new Error("That replacement isn't one of their upcoming or draft blocks. Look at training_program again.");
        if (!f.isActive) throw new Error(`"${f.name}" isn't their current block, so nothing needs replacing.`);
        lines.push(`Then "${r.name}" starts today as their active block.`);
      } else if (f.isActive) {
        lines.push("It's their current block: they're left without an active block until one is started.");
      }
      lines.push("Undo puts it back from program history.");
      return lines.join("\n");
    }
    case "add_workout": {
      const c = await client(db, p.client_id);
      const names = await exerciseNames(db, p.exercises.map((e: any) => e.exercise_id));
      const block = await blockFor(db, p.client_id, p.block_id, today);
      return [
        `Add "${p.title}"${p.focus ? ` (${p.focus})` : ""} to ${clientLabel(c)}'s ${block.name} on ${longDate(p.date)}:`,
        ...p.exercises.map((e: any) => `- ${names.get(e.exercise_id)}: ${rxText(e) || "no prescription"}`),
        ...standardWarnings(names.values()),
        block.client_visible ? `${clientLabel(c)} sees it on their calendar.` : `This block is hidden from ${clientLabel(c)} until it's published.`,
      ].join("\n");
    }
    case "publish_program": {
      const { data: b } = await db.from("pl_blocks").select("name, client_id, client_visible").eq("id", p.block_id).maybeSingle();
      if (!b) throw new Error("I couldn't find that block.");
      const c = await client(db, b.client_id);
      if (!!b.client_visible === !!p.visible) throw new Error(`"${b.name}" is already ${p.visible ? "published" : "hidden"}.`);
      return p.visible ? `Publish "${b.name}" so ${clientLabel(c)} can see and train it.` : `Hide "${b.name}" from ${clientLabel(c)}.`;
    }
    case "correct_logged_exercise": {
      const { data: r } = await db.from("pl_exercise_rows").select("id, day_id, exercise_id, exercise_name_override, exercises(name)").eq("id", p.row_id).maybeSingle();
      if (!r) throw new Error("I couldn't find that row.");
      if (r.exercise_id === p.exercise_id) throw new Error("That row is already that exercise.");
      const names = await exerciseNames(db, [p.exercise_id]);
      const [{ data: sets }, { data: day }] = await Promise.all([
        db.from("pl_row_results").select("client_id, set_index, entered_value, entered_unit, actual_reps, actual_rpe, completed_at").eq("row_id", r.id).order("set_index"),
        db.from("pl_days").select("title, day_index").eq("id", r.day_id).maybeSingle(),
      ]);
      const logged = (sets ?? []) as any[];
      const c = logged[0]?.client_id ? await client(db, logged[0].client_id) : null;
      const when = logged[0]?.completed_at ? ` on ${longDate(String(logged[0].completed_at).slice(0, 10))}` : "";
      return [
        `Fix ${c ? `${clientLabel(c)}'s ` : ""}${day?.title ? `"${day.title}"` : `Day ${day?.day_index ?? "?"}`}${when}: change ${r.exercises?.name ?? r.exercise_name_override ?? "the exercise"} to ${names.get(p.exercise_id)}.`,
        logged.length
          ? `Their ${logged.length} logged set${logged.length === 1 ? "" : "s"} stay exactly as entered: ${logged.map((x) => `${x.entered_value ?? "?"} ${x.entered_unit ?? ""} x ${x.actual_reps ?? "?"}${x.actual_rpe ? ` @${x.actual_rpe}` : ""}`.replace(/\s+/g, " ")).join(", ")}.`
          : "Nothing is logged on it yet.",
      ].join("\n");
    }
    case "set_nutrition_targets": {
      const c = await client(db, p.client_id);
      const current = await currentTargets(db, p.client_id);
      const before = new Map(((current?.nutrition_target_days ?? []) as any[]).map((d) => [String(d.day_label).toLowerCase(), d]));
      const macro = (d: any) => `${d.calories} kcal, P ${d.protein} / C ${d.carbs} / F ${d.fats}${d.fibre ? `, fibre ${d.fibre}` : ""}`;
      const lines = [`${current ? "Update" : "Set up"} ${clientLabel(c)}'s nutrition${p.phase ? ` (${p.phase})` : current?.phase ? ` (${current.phase})` : ""}:`];
      for (const d of p.days) {
        const was = before.get(d.day_label.toLowerCase());
        lines.push(`- ${d.day_label}: ${macro(d)}${was ? ` (was ${was.calories ?? "?"} kcal, P ${was.protein ?? "?"} / C ${was.carbs ?? "?"} / F ${was.fats ?? "?"})` : ""}`);
      }
      const dropped = [...before.values()].filter((d) => !p.days.some((x: any) => x.day_label.toLowerCase() === String(d.day_label).toLowerCase()));
      if (dropped.length) lines.push(`Removes: ${dropped.map((d) => d.day_label).join(", ")}.`);
      if (p.client_notes) lines.push(`Note to them: ${p.client_notes}`);
      if (p.coach_notes) lines.push(`Staff note: ${p.coach_notes}`);
      // their meals stay on the days kept by name; numbers that move leave them to be fitted
      const keepsMeals = p.days.filter((d: any) => String(before.get(d.day_label.toLowerCase())?.notes ?? "").trim());
      const moved = keepsMeals.filter((d: any) => {
        const was = before.get(d.day_label.toLowerCase());
        return was && (was.calories !== d.calories || was.protein !== d.protein || was.carbs !== d.carbs || was.fats !== d.fats);
      });
      if (moved.length)
        lines.push(`Their meals stay as written on ${moved.map((d: any) => d.day_label).join(", ")}; to fit them to the new numbers, use Adjust plan on their Current plan.`);
      // the same checks the AI plan's review runs before publishing (calories against 4/4/9, the floors)
      const checks = await nutritionChecks(db, p.client_id, p.days);
      if (checks.length) lines.push(`Check before publishing: ${checks.join("; ")}.`);
      lines.push(current && current.visible_to_client === false ? "Their targets are hidden from them." : `${clientLabel(c)} sees the new targets and gets a heads-up.`);
      return lines.join("\n");
    }
    case "remove_workout": {
      const t = await workoutToRemove(db, p);
      const c = await client(db, t.clientId);
      const name = t.day.title ? `"${t.day.title}"` : `Day ${t.day.day_index ?? "?"}`;
      const dates = [...new Set(t.scheduled.map((s: any) => s.scheduled_date as string))].sort().map(longDate);
      const when = dates.length ? ` on ${dates.join(", ")}` : "";
      return t.card
        ? `Delete ${clientLabel(c)}'s extra workout ${name}${when}: the whole card${t.rows.length ? ` and its ${t.rows.length} exercise${t.rows.length === 1 ? "" : "s"}` : ""}. Nothing in it was logged. You can undo it.`
        : `Take ${clientLabel(c)}'s ${name}${when} off their calendar. The day stays in "${t.block.name}". You can undo it.`;
    }
    case "move_workout": {
      if (!p.workout_id) {
        // A workout dated on the program itself (most of them): moved the way the app's calendar does (moveWorkout).
        const t = await datedDayToMove(db, p.day_id);
        const c = await client(db, t.clientId);
        return `Move ${clientLabel(c)}'s ${t.day.title ? `"${t.day.title}"` : `Day ${t.day.day_index ?? "?"}`} from ${longDate(t.day.scheduled_date)} to ${longDate(p.date)}.`;
      }
      const { data: w } = await db.from("pl_scheduled_workouts").select("id, client_id, scheduled_date, source_day_id").eq("id", p.workout_id).maybeSingle();
      if (!w) throw new Error("I couldn't find that scheduled workout.");
      const { data: done } = await db.from("pl_day_completions").select("completed_at").eq("scheduled_workout_id", w.id).not("completed_at", "is", null).limit(1);
      if (done?.length) throw new Error("That workout is already logged, so it stays on the day it was trained.");
      const [{ data: d }, c] = await Promise.all([db.from("pl_days").select("title, day_index").eq("id", w.source_day_id).maybeSingle(), client(db, w.client_id)]);
      return `Move ${clientLabel(c)}'s ${d?.title ? `"${d.title}"` : `Day ${d?.day_index ?? "?"}`} from ${longDate(w.scheduled_date)} to ${longDate(p.date)}.`;
    }
  }
}

/** The nutrition targets the coach edits now: the latest one that isn't archived. */
export async function currentTargets(db: Db, clientId: string) {
  const { data } = await db
    .from("nutrition_targets")
    .select("*, nutrition_target_days(*)")
    .eq("client_id", clientId)
    .neq("status", "Archived")
    .order("start_date", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as any | null;
}

/** The block a one-off workout goes into: the one asked for, else the current one. */
async function blockFor(db: Db, clientId: string, blockId: string | undefined, today: string) {
  if (blockId) {
    const { data } = await db.from("pl_blocks").select("*").eq("id", blockId).eq("client_id", clientId).maybeSingle();
    if (!data) throw new Error("That block isn't this client's.");
    return data;
  }
  const all = filterPrimaryProgramBlocks(rows<any>(await db.from("pl_blocks").select("*").eq("client_id", clientId).eq("archived", false).order("start_date", { ascending: false }), "blocks"));
  const b = all.find((x) => x.status === "Active" && (!x.start_date || x.start_date <= today) && (!x.end_date || x.end_date >= today)) ?? all.find((x) => x.status === "Active");
  if (!b) throw new Error("They don't have a current program block. Build or assign one first.");
  return b;
}

// ---------------------------------------------------------------------------
// Doing it (the person's own session)

async function insertRows(sb: Db, dayId: string, exercises: Array<Rx & { exercise_id: string }>, startAt = 0) {
  if (!exercises.length) return;
  const { data: meta } = await sb.from("exercises").select("id, name, category, muscle_group, exercise_category, is_competition_lift, competition_lift_type").in("id", exercises.map((e) => e.exercise_id));
  const byId = new Map((meta ?? []).map((m: any) => [m.id, m]));
  const { inferTimeProfileFromExercise } = await import("@/lib/pl-programs");
  const { defaultRestSeconds } = await import("@/lib/exercise-metadata");
  const payload = exercises.map((e, i) => {
    const m: any = byId.get(e.exercise_id);
    return {
      day_id: dayId,
      sort_order: startAt + i,
      exercise_id: e.exercise_id,
      time_profile: inferTimeProfileFromExercise(m),
      rest_seconds: defaultRestSeconds(m),
      rest_seconds_override: null,
      ...rxToRow(e),
    };
  });
  // a % row carries manual_override and a fixed load its unit, the rest don't: a column a row leaves
  // out takes its default, never null (a NOT NULL column refused the whole batch)
  const { error } = await sb.from("pl_exercise_rows").insert(payload, { defaultToNull: false });
  if (error) throw new Error(error.message);
}

/** One day's changes (and, for scope "future", the same day in later weeks): the editor's own row writes. */
async function applyDayEdit(sb: Db, p: { day_id: string; scope: "this" | "future"; changes: any[] }): Promise<{ days: number; applied: number }> {
  const t = await targetDays(sb, p.day_id, p.scope);
  if (t.originLocked) throw new Error("That day has been started or logged since, so it stays as trained.");
  const { data: originRows } = await sb.from("pl_exercise_rows").select("id, sort_order, exercise_id").eq("day_id", p.day_id).order("sort_order");
  const orderOf = new Map((originRows ?? []).map((r: any) => [r.id, r.sort_order]));
  const exerciseOf = new Map((originRows ?? []).map((r: any) => [r.id, r.exercise_id]));
  const { data: meta } = await sb.from("exercises").select("id, name, category, muscle_group, exercise_category, is_competition_lift, competition_lift_type").in("id", p.changes.map((c: any) => c.exercise_id).filter(Boolean));
  const metaById = new Map((meta ?? []).map((m: any) => [m.id, m]));
  const { inferTimeProfileFromExercise } = await import("@/lib/pl-programs");
  let applied = 0;
  for (const day of t.days) {
    // Linked days line up by sort_order, as the editor's cascade does.
    const { data: dayRows } = await sb.from("pl_exercise_rows").select("id, sort_order, exercise_id").eq("day_id", day.id).order("sort_order");
    const bySort = new Map((dayRows ?? []).map((r: any) => [r.sort_order, r]));
    // Same slot AND same exercise: a later week the coach changed by hand is left alone.
    // Only rows that are on the day being edited: a row id from anywhere else (another
    // client's program) is never touched, whoever runs the card.
    const target = (originRowId: string) => {
      if (!orderOf.has(originRowId)) return undefined;
      if (day.id === p.day_id) return originRowId;
      const r: any = bySort.get(orderOf.get(originRowId));
      return r && r.exercise_id === exerciseOf.get(originRowId) ? r.id : undefined;
    };
    for (const ch of p.changes) {
      if (ch.op === "update" || ch.op === "swap") {
        const rowId = target(ch.row_id);
        if (!rowId) continue;
        const patch: Record<string, unknown> = { ...rxToRow(ch) };
        if (ch.op === "swap") {
          patch.exercise_id = ch.exercise_id;
          patch.exercise_name_override = null;
          patch.time_profile = inferTimeProfileFromExercise(metaById.get(ch.exercise_id) as any);
        }
        const { error } = await sb.from("pl_exercise_rows").update(patch).eq("id", rowId);
        if (error) throw new Error(error.message);
        applied++;
      }
    }
    for (const ch of p.changes.filter((c: any) => c.op === "remove")) {
      const rowId = target(ch.row_id);
      if (!rowId) continue;
      const { error } = await sb.from("pl_exercise_rows").delete().eq("id", rowId);
      if (error) throw new Error(error.message);
      applied++;
    }
    for (const ch of p.changes.filter((c: any) => c.op === "move")) {
      const rowId = target(ch.row_id);
      if (!rowId) continue;
      const { data: now } = await sb.from("pl_exercise_rows").select("id, sort_order").eq("day_id", day.id).order("sort_order");
      const list = ((now ?? []) as any[]).filter((r) => r.id !== rowId);
      if (list.length === (now ?? []).length) continue;
      list.splice(Math.min(ch.position ?? list.length, list.length), 0, { id: rowId });
      // Renumber only the rows whose place changed (the editor's own reorder writes).
      const was = new Map(((now ?? []) as any[]).map((r) => [r.id, r.sort_order]));
      for (let i = 0; i < list.length; i++) {
        if (was.get(list[i].id) === i) continue;
        const { error } = await sb.from("pl_exercise_rows").update({ sort_order: i }).eq("id", list[i].id);
        if (error) throw new Error(error.message);
      }
      applied++;
    }
    const adds = p.changes.filter((c: any) => c.op === "add");
    if (adds.length) {
      const { data: now } = await sb.from("pl_exercise_rows").select("id, sort_order").eq("day_id", day.id).order("sort_order");
      const list = (now ?? []) as any[];
      for (const ch of adds) {
        const pos = Math.min(ch.position ?? list.length, list.length);
        // Make room, then insert at the position (addRowFromExercise's approach).
        for (const r of list) if ((r.sort_order ?? 0) >= pos) await sb.from("pl_exercise_rows").update({ sort_order: (r.sort_order ?? 0) + 1 }).eq("id", r.id);
        await insertRows(sb, day.id, [ch], pos);
        list.splice(pos, 0, { id: "new", sort_order: pos });
        list.forEach((r, i) => (r.sort_order = i));
        applied++;
      }
    }
  }
  return { days: t.days.length, applied };
}

export async function executeProgramAction(actor: { supabase: Db; userId: string; role?: "admin" | "coach" }, kind: ProgramKind, p: any, today: string): Promise<string> {
  const sb = actor.supabase;
  p = await withUnits(sb, kind, p);
  switch (kind) {
    case "assign_program_template": {
      const { applyTemplateToClientFn } = await import("@/lib/pl-programs.functions");
      await applyTemplateToClientFn({
        data: { templateId: p.template_id, clientId: p.client_id, placement: { mode: "standalone_block" }, name: p.name ?? null, clientVisible: !!p.publish, startDate: p.start_date },
      });
      return p.publish ? "Program assigned and published." : "Program assigned (hidden until you publish it).";
    }
    case "build_program": {
      await exerciseNames(sb, p.days.flatMap((d: any) => d.exercises.map((e: any) => e.exercise_id)));
      const endDate = new Date(Date.parse(`${p.start_date}T00:00:00Z`) + (p.weeks * 7 - 1) * 86_400_000).toISOString().slice(0, 10);
      const { data: block, error } = await sb
        .from("pl_blocks")
        .insert({ client_id: p.client_id, name: p.name, weeks: p.weeks, start_date: p.start_date, end_date: endDate, status: "Active", client_visible: !!p.publish, coach_notes: p.coach_notes ?? null, created_by: actor.userId })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      try {
        const firstDayIds: string[] = [];
        for (let w = 1; w <= p.weeks; w++) {
          const weekStart = new Date(Date.parse(`${p.start_date}T00:00:00Z`) + (w - 1) * 7 * 86_400_000).toISOString().slice(0, 10);
          const weekEnd = new Date(Date.parse(`${weekStart}T00:00:00Z`) + 6 * 86_400_000).toISOString().slice(0, 10);
          const { data: week, error: we } = await sb.from("pl_weeks").insert({ block_id: block.id, week_index: w, start_date: weekStart, end_date: weekEnd }).select("id").single();
          if (we) throw new Error(we.message);
          const dates = p.training_days ? trainingDayDates(p.start_date, w, p.training_days) : [];
          for (let i = 0; i < p.days.length; i++) {
            const d = p.days[i];
            const { data: day, error: de } = await sb
              .from("pl_days")
              .insert({
                week_id: week.id,
                day_index: i + 1,
                title: d.title,
                focus: d.focus ?? null,
                // Later weeks link to week 1's day, as the editor's copy-week does.
                source_day_id: w > 1 ? firstDayIds[i] : null,
                is_custom: false,
                ...(dates[i] ? { scheduled_date: dates[i], schedule_source: "manual" } : {}),
              })
              .select("id")
              .single();
            if (de) throw new Error(de.message);
            if (w === 1) firstDayIds.push(day.id);
            await insertRows(
              sb,
              day.id,
              d.exercises.map((e: any) => ({ ...e, ...((e.weeks ?? []).find((x: any) => x.week === w) ?? {}), weeks: undefined, week: undefined })),
            );
          }
        }
      } catch (e) {
        // Don't leave half a block behind.
        await sb.from("pl_blocks").delete().eq("id", block.id);
        throw e;
      }
      if (!p.training_days) {
        try {
          const { realignClientToCommittedDays } = await import("@/lib/schedule-bulk.functions");
          await realignClientToCommittedDays({ clientId: p.client_id, userId: actor.userId, role: actor.role ?? "admin", includePinned: false });
        } catch (e) {
          console.warn("[cleo] realign after build failed", e);
        }
      }
      return p.publish ? "Program built and published." : "Program built (hidden until you publish it).";
    }
    case "edit_program_day": {
      const r = await applyDayEdit(sb, p);
      return `Updated ${r.days} day${r.days === 1 ? "" : "s"} (${r.applied} change${r.applied === 1 ? "" : "s"}).`;
    }
    case "edit_program_days": {
      let days = 0, applied = 0, skipped = 0;
      // Checked again now: a day trained since the card went up is left as trained.
      const locked = await lockedDays(sb, p.edits.map((e: any) => e.day_id));
      for (const e of p.edits) {
        if (locked.has(e.day_id)) { skipped++; continue; }
        const r = await applyDayEdit(sb, { day_id: e.day_id, scope: "this", changes: e.changes });
        days += r.days;
        applied += r.applied;
      }
      if (!days) throw new Error("Every one of those workouts was started or logged since, so they stay as trained.");
      return `Updated ${days} workout${days === 1 ? "" : "s"} (${applied} change${applied === 1 ? "" : "s"})${skipped ? `; ${skipped} trained since, left as is` : ""}.`;
    }
    case "edit_block": {
      const ops = await import("@/lib/block-ops");
      switch (p.op) {
        case "rename":
          return `Renamed to "${(await ops.renameBlockOp(sb, p.block_id, p.name)).name}".`;
        case "duplicate":
          return `Duplicated as "${(await ops.duplicateBlockOp(sb, p.block_id, { userId: actor.userId, name: p.name ?? null })).name}" (hidden draft, no dates).`;
        case "move": {
          const r = await ops.moveBlockOp(sb, p.block_id, p.position - 1);
          return `Moved to block ${r.to + 1} of ${r.count}.`;
        }
        case "set_dates": {
          const { setBlockScheduleFn } = await import("@/lib/block-lifecycle.functions");
          const r: any = await setBlockScheduleFn({ data: { blockId: p.block_id, startDate: p.start_date, endDate: p.end_date ?? null } });
          return `Dates set: ${r?.startDate ?? p.start_date} to ${r?.endDate ?? "open"}${r?.movedWorkouts ? ` (${r.movedWorkouts} workouts moved)` : ""}.`;
        }
        case "add_weeks":
          return `Now ${(await ops.addWeeksOp(sb, p.block_id, p.weeks ?? 1)).weeks} weeks.`;
        case "remove_weeks":
          return `Now ${(await ops.removeLastWeeksOp(sb, p.block_id, p.weeks ?? 1)).weeks} weeks.`;
        case "copy_week": {
          const r = await ops.copyWeekOp(sb, p.block_id, p.week);
          return `Week ${r.from} copied to week ${r.to} (now ${r.weeks} weeks).`;
        }
      }
      throw new Error("Unknown block change.");
    }
    case "delete_block": {
      const ops = await import("@/lib/block-ops");
      const f = await ops.blockDeleteFacts(sb, p.block_id, today);
      const out = await ops.deleteProgramOp(sb, p.block_id, { userId: actor.userId });
      const done = out.outcome === "archived" ? `Archived "${f.name}": it had logged workouts, so their history stays.` : `Deleted "${f.name}".`;
      if (p.replacement_block_id && f.isActive) {
        try {
          await ops.startBlockNow(p.replacement_block_id, today);
        } catch (e) {
          throw new Error(`${done} But the replacement didn't start: ${e instanceof Error ? e.message : String(e)}`);
        }
        const r = f.replacements.find((x) => x.id === p.replacement_block_id);
        return `${done} "${r?.name ?? "The replacement"}" is now their active block.`;
      }
      return done;
    }
    case "add_workout": {
      await exerciseNames(sb, p.exercises.map((e: any) => e.exercise_id));
      const block = await blockFor(sb, p.client_id, p.block_id, today);
      const weeks = rows<any>(await sb.from("pl_weeks").select("id, week_index, start_date, end_date").eq("block_id", block.id).is("deleted_at", null).order("week_index"), "weeks");
      if (!weeks.length) throw new Error("That block has no weeks.");
      const week = weeks.find((w) => w.start_date && w.end_date && w.start_date <= p.date && w.end_date >= p.date) ?? weeks[weeks.length - 1];
      const { data: siblings } = await sb.from("pl_days").select("day_index").eq("week_id", week.id);
      const dayIndex = Math.max(0, ...((siblings ?? []) as any[]).map((s) => s.day_index ?? 0)) + 1;
      const { data: day, error } = await sb
        .from("pl_days")
        .insert({ week_id: week.id, day_index: dayIndex, title: p.title, focus: p.focus ?? null, is_custom: true, scheduled_date: p.date, schedule_source: "manual" })
        .select("id")
        .single();
      if (error) throw new Error(error.message);
      try {
        await insertRows(sb, day.id, p.exercises);
        const { scheduleWorkouts } = await import("@/lib/scheduled-workouts.functions");
        await scheduleWorkouts({ data: { clientId: p.client_id, sourceDayIds: [day.id], date: p.date } });
      } catch (e) {
        await sb.from("pl_days").delete().eq("id", day.id);
        throw e;
      }
      return "Workout added and scheduled.";
    }
    case "publish_program": {
      const { data: b, error } = await sb.from("pl_blocks").update({ client_visible: !!p.visible }).eq("id", p.block_id).select("prep_id").maybeSingle();
      if (error) throw new Error(error.message);
      if (!b) throw new Error("That block couldn't be changed.");
      // A hidden prep would still hide a published block from the client.
      if (p.visible && b.prep_id) await sb.from("pl_preps").update({ client_visible: true }).eq("id", b.prep_id);
      return p.visible ? "Published." : "Hidden from the client.";
    }
    case "correct_logged_exercise": {
      await exerciseNames(sb, [p.exercise_id]);
      const { inferTimeProfileFromExercise } = await import("@/lib/pl-programs");
      const { data: m } = await sb.from("exercises").select("id, name, category, muscle_group, exercise_category, is_competition_lift, competition_lift_type").eq("id", p.exercise_id).maybeSingle();
      // Only which exercise it was: sets, reps, loads and every logged result stay put.
      const { data, error } = await sb
        .from("pl_exercise_rows")
        .update({ exercise_id: p.exercise_id, exercise_name_override: null, time_profile: inferTimeProfileFromExercise(m as any) })
        .eq("id", p.row_id)
        .select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) throw new Error("That row couldn't be changed.");
      return "Exercise corrected; the logged sets are unchanged.";
    }
    case "set_nutrition_targets": {
      const { PHASE_GOAL } = await import("@/lib/nutrition-cardio");
      const current = await currentTargets(sb, p.client_id);
      const now = new Date().toISOString();
      const structure = p.days.length > 1 ? "Training / Rest Day Split" : "Same Every Day";
      let targetId: string;
      if (current) {
        const patch: Record<string, unknown> = { last_updated_at: now, last_updated_date: today };
        if (p.phase) Object.assign(patch, { phase: p.phase, goal: PHASE_GOAL[p.phase] ?? current.goal });
        if (p.coach_notes !== undefined) patch.admin_notes = p.coach_notes;
        if (p.client_notes !== undefined) patch.client_notes = p.client_notes;
        if (p.water !== undefined) patch.water = p.water;
        const { error } = await sb.from("nutrition_targets").update(patch).eq("id", current.id);
        if (error) throw new Error(error.message);
        targetId = current.id;
      } else {
        const phase = p.phase ?? "Maintenance";
        const { data, error } = await sb
          .from("nutrition_targets")
          .insert({ client_id: p.client_id, phase, goal: PHASE_GOAL[phase] ?? "Maintain bodyweight", structure, start_date: today, status: "Active", visible_to_client: true, admin_notes: p.coach_notes ?? null, client_notes: p.client_notes ?? null, water: p.water ?? null, last_updated_at: now })
          .select("id")
          .single();
        if (error) throw new Error(error.message);
        targetId = data.id;
      }
      // Same as the targets dialog: replace the day list.
      const old = ((current?.nutrition_target_days ?? []) as any[]).map(({ id, created_at, updated_at, ...d }) => d);
      await sb.from("nutrition_target_days").delete().eq("target_id", targetId);
      // a day kept by name keeps when the coach set it to be used, and its meals and steps
      // (Cleo sets numbers only: replacing the list used to wipe the client's meal plan)
      const keptByName = new Map(old.map((d: any) => [String(d.day_label ?? "").trim().toLowerCase(), d]));
      const newDays = p.days.map((d: any, i: number) => {
        const was = keptByName.get(String(d.day_label).trim().toLowerCase());
        return { target_id: targetId, sort_order: i, notes: was?.notes ?? null, steps: was?.steps ?? null, ...d };
      });
      const { error: dErr } = await sb.from("nutrition_target_days").insert(carryPlanDayRules(old, newDays));
      if (dErr) {
        if (old.length) await sb.from("nutrition_target_days").insert(old);
        throw new Error(dErr.message);
      }
      const visible = current ? current.visible_to_client !== false && (current.status ?? "Active") === "Active" : true;
      // Cardio moves with the plan, as when the coach saves it in the targets dialog: each day's
      // cardio keeps (or takes) the day's name, and the database moves it onto the workouts.
      if (visible) {
        try {
          const { loadCardioContext, syncPlanCardio } = await import("@/lib/nutrition-targets/plan-publish");
          const { cardioDraftsFor } = await import("@/lib/nutrition-cardio-sync");
          const { resolveTrainingWeekdays } = await import("@/lib/cardio-prescription");
          const ctx = await loadCardioContext(p.client_id, sb);
          const labels = (p.days as any[]).map((d) => String(d.day_label ?? "")).filter(Boolean);
          const drafts = cardioDraftsFor({ labels, rows: ctx.rows, trainingDays: resolveTrainingWeekdays(ctx.prefs).length });
          await syncPlanCardio(p.client_id, labels.map((label) => ({ label, draft: drafts[label] })), ctx, sb);
        } catch (e) {
          console.warn("[cleo] cardio sync after nutrition targets failed", e);
        }
      }
      if (visible) {
        try {
          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { notifyAppEvent } = await import("@/lib/push/app-events.server");
          const { postPlanMessage } = await import("@/lib/nutrition-targets/plan-message.server");
          await postPlanMessage(supabaseAdmin as any, { clientId: p.client_id, actorUserId: actor.userId });
          await notifyAppEvent(supabaseAdmin as any, "nutrition_targets_updated", { clientId: p.client_id, sourceId: `cleo:${targetId}:${now}`, actorUserId: actor.userId });
        } catch (e) {
          console.warn("[cleo] nutrition push failed", e);
        }
      }
      return "Nutrition targets updated.";
    }
    case "remove_workout": {
      // Checked again now: nothing started or logged since the card went up.
      const t = await workoutToRemove(sb, p);
      if (t.card) {
        if (t.scheduled.length) {
          const { error: se } = await sb.from("pl_scheduled_workouts").delete().in("id", t.scheduled.map((x: any) => x.id));
          if (se) throw new Error(se.message);
        }
        const { error } = await sb.from("pl_days").delete().eq("id", t.day.id);
        if (error) throw new Error(error.message);
        return "Workout card deleted.";
      }
      const { removeScheduledWorkout } = await import("@/lib/scheduled-workouts.functions");
      for (const x of t.scheduled) await removeScheduledWorkout({ data: { instanceId: x.id } });
      return "Taken off their calendar.";
    }
    case "move_workout": {
      if (!p.workout_id) {
        // Checked again now: still dated on itself, on a client's program, and not logged.
        const t = await datedDayToMove(sb, p.day_id);
        const { moveWorkout } = await import("@/lib/schedule-manager.functions");
        await moveWorkout({ data: { dayId: t.day.id, newDate: p.date } });
        return "Moved.";
      }
      const { moveScheduledWorkout } = await import("@/lib/scheduled-workouts.functions");
      await moveScheduledWorkout({ data: { instanceId: p.workout_id, newDate: p.date } });
      return "Moved.";
    }
  }
}
