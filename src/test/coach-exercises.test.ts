import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { exerciseScope, pickableExercises } from "@/lib/exercise-ownership";
import { groupCoachExercises, usageLine } from "@/lib/coach-exercises";

const ex = (id: string, owner: string | null, name = id) => ({ id, name, owner_user_id: owner });

describe("global library vs My exercises", () => {
  const pool: { id: string; name: string; owner_user_id?: string | null }[] = [ex("g1", null), ex("mine", "u-me"), ex("theirs", "u-other"), { id: "legacy", name: "Legacy" }];

  it("names each exercise's scope", () => {
    expect(exerciseScope(pool[0], "u-me")).toBe("global");
    expect(exerciseScope(pool[1], "u-me")).toBe("mine");
    expect(exerciseScope(pool[2], "u-me")).toBe("coach");
    expect(exerciseScope(pool[3], "u-me")).toBe("global");
  });

  it("a coach's pickers offer the global library plus their own, never another coach's", () => {
    expect(pickableExercises(pool, "u-me", true).map((e) => e.id)).toEqual(["g1", "mine", "legacy"]);
  });

  it("a client is offered everything the database lets them read (global + their coach's)", () => {
    expect(pickableExercises(pool, "u-client", false).map((e) => e.id)).toEqual(["g1", "mine", "theirs", "legacy"]);
  });

  it("keeps the same list (same object) when nothing needs hiding", () => {
    const onlyGlobal = [ex("a", null), ex("b", null)];
    expect(pickableExercises(onlyGlobal, "u-me", true)).toBe(onlyGlobal);
  });
});

describe("admin Coach Exercises", () => {
  it("groups by coach: you first, then coaches A–Z, then owners with no coach record", () => {
    const rows = [ex("1", "u-z", "Zercher"), ex("2", "u-me", "Spoto"), ex("3", "u-a", "Pin Press"), ex("4", "u-gone", "Old"), ex("5", null, "Global"), ex("6", "u-a", "Anderson")];
    const coaches = [{ user_id: "u-z", full_name: "Zed Coach" }, { user_id: "u-a", full_name: "Amy Coach" }, { user_id: "u-me", full_name: "Me" }];
    const groups = groupCoachExercises(rows, coaches, "u-me");
    expect(groups.map((g) => g.label)).toEqual(["You", "Amy Coach", "Zed Coach", "Former coach"]);
    expect(groups[1].items.map((e) => e.name)).toEqual(["Anderson", "Pin Press"]);
    expect(groups.flatMap((g) => g.items).some((e) => e.name === "Global")).toBe(false);
  });

  it("describes usage plainly", () => {
    expect(usageLine(undefined)).toBe("Not used yet");
    expect(usageLine({ exercise_id: "x", programs: 2, templates: 1, active_clients: 1, logged_workouts: 3, logged_sets: 12 })).toBe("Used in 3 programs · 12 sets logged");
    expect(usageLine({ exercise_id: "x", programs: 0, templates: 0, active_clients: 0, logged_workouts: 0, logged_sets: 1 })).toBe("Used in 1 set logged");
  });
});

describe("0059 coach exercises (database)", () => {
  const sql = readFileSync("drizzle/migrations/0059_coach_exercises.sql", "utf8");

  it("keeps every existing exercise global and adds ownership without a backfill", () => {
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS owner_user_id uuid;/);
    expect(sql).not.toMatch(/UPDATE public\.exercises/);
  });

  it("reads: global, the owner, staff, the owner's clients, or anyone whose own program uses it", () => {
    expect(sql).toMatch(/USING \(owner_user_id IS NULL OR public\.coach_exercise_readable\(id, owner_user_id\)\)/);
    expect(sql).toMatch(/is_client_of_coach_user\(_owner\)/);
    expect(sql).toMatch(/FROM public\.pl_exercise_rows r WHERE r\.exercise_id = _id/);
    expect(sql).not.toMatch(/"All auth read exercises" ON public\.exercises\s+FOR SELECT/);
  });

  it("coaches add and edit only their own; promotion is admin-only and stamped", () => {
    expect(sql).toMatch(/CREATE POLICY "Coach add own exercises"[\s\S]*owner_user_id = \(SELECT auth\.uid\(\)\)/);
    expect(sql).toMatch(/Only an admin moves an exercise into the global library/);
    expect(sql).toMatch(/NEW\.promoted_at := coalesce\(NEW\.promoted_at, now\(\)\)/);
    expect(sql).toMatch(/CREATE TRIGGER exercises_00_guard_ownership/);
  });

  it("duplicates are checked within the global library plus the owner's own, promotion included", () => {
    expect(sql.match(/owner_user_id IS NULL OR owner_user_id = NEW\.owner_user_id/g)?.length).toBe(2);
    expect(sql).toMatch(/UPDATE OF name, archived, owner_user_id ON public\.exercises/);
  });

  it("name lookups see global plus the caller's own", () => {
    expect(sql).toMatch(/FUNCTION public\.resolve_exercise_id[\s\S]*e\.owner_user_id IS NULL OR e\.owner_user_id = me/);
  });
});

describe("app wiring", () => {
  it("everyone's new exercise goes to My exercises (0061); an admin's to the global library", () => {
    const form = readFileSync("src/components/exercises/exercise-quick-create-form.tsx", "utf8");
    expect(form).toContain('const ownLibrary = role !== "admin";');
    expect(form).toContain("if (ownLibrary && user?.id) payload.owner_user_id = user.id;");
    expect(form).toContain("pickableExercises((existingRows ?? [])");
  });

  it("the AI's shared library caches the global library only, and adds the caller's own per call", () => {
    const lib = readFileSync("src/lib/exercise-search-library.server.ts", "utf8");
    expect(lib).toContain('base.is("owner_user_id", null)');
    expect(readFileSync("src/lib/cleo-program.server.ts", "utf8")).toContain("searchableLibrary(db, { mine: true })");
  });

  it("pickers filter through the ownership rule and list the pickable pool before typing", () => {
    expect(readFileSync("src/hooks/use-exercise-search.ts", "utf8")).toContain("pickableExercises(fullPool, user?.id, staff)");
    expect(readFileSync("src/components/program-builder.tsx", "utf8")).toContain("searchExercises(search.pickable,");
  });

  it("only an admin promotes; a coach archives only their own", () => {
    const fns = readFileSync("src/lib/exercise-admin.functions.ts", "utf8");
    expect(fns).toMatch(/export const promoteExerciseToGlobal[\s\S]*await assertAdmin\(context as any\)/);
    expect(fns).toMatch(/export const setExerciseArchived[\s\S]*assertAdminOrOwner/);
  });
});

describe("0061 My exercises for everyone (database)", () => {
  const sql = readFileSync("drizzle/migrations/0061_member_exercises.sql", "utf8");
  it("anyone adds and edits their own, coach or not", () => {
    expect(sql).toContain('DROP POLICY IF EXISTS "Coach add own exercises"');
    expect(sql).toMatch(/CREATE POLICY "Add own exercises"[\s\S]*WITH CHECK \(owner_user_id = \(SELECT auth\.uid\(\)\)\);/);
    expect(sql).toMatch(/CREATE POLICY "Edit own exercises"[\s\S]*USING \(owner_user_id = \(SELECT auth\.uid\(\)\)\)/);
    expect(sql).not.toMatch(/"(Add|Edit) own exercises"[^;]*is_active_coach/);
  });
  it("deleting your own never breaks history", () => {
    expect(sql).toContain("IF public.exercise_in_use(_exercise) THEN");
    expect(sql).toContain("RETURN 'archived';");
    expect(sql).toMatch(/e\.owner_user_id IS NULL OR e\.owner_user_id IS DISTINCT FROM auth\.uid\(\)/);
  });
});
