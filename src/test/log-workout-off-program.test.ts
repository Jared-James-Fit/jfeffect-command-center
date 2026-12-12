/**
 * "Log a workout": a workout that isn't on a program, made on the spot and
 * logged in the existing logger. It reuses the off-program sessions block
 * (at-home-backup.ts) so every program surface and SQL job already leaves it
 * out, while Workouts, history and analytics read it like any workout.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  AT_HOME_BACKUP_SESSIONS_KEY,
  LOGGED_WORKOUT_NAME_MAX,
  LOGGED_WORKOUT_TITLE,
  filterPrimaryProgramBlocks,
  isLoggedWorkout,
  isPrimaryProgramBlock,
  loggedWorkoutOwnName,
  normalizeLoggedWorkoutName,
} from "@/lib/at-home-backup";
import { itemDisplayTitle, workoutDisplayTitle } from "@/lib/workouts/workout-title";
import { canLogWorkoutOn } from "@/components/workouts/log-workout";

const read = (p: string) => readFileSync(p, "utf8");
const sess = { source_template_block_key: AT_HOME_BACKUP_SESSIONS_KEY };

describe("a logged workout", () => {
  it("is a session day with no backup key, and stays out of the program", () => {
    expect(isLoggedWorkout(sess, { at_home_backup_session_key: null })).toBe(true);
    expect(isLoggedWorkout(sess, { at_home_backup_session_key: "def:2026-12-09" })).toBe(false);
    expect(isLoggedWorkout({ source_template_block_key: null }, { at_home_backup_session_key: null })).toBe(false);
    expect(isLoggedWorkout(sess, null)).toBe(false);
    expect(isPrimaryProgramBlock(sess)).toBe(false);
    expect(filterPrimaryProgramBlocks([sess])).toEqual([]);
  });

  it("is only ever today or a day that's passed", () => {
    const today = new Date(2026, 11, 9, 18);
    expect(canLogWorkoutOn(new Date(2026, 11, 9, 6), today)).toBe(true);
    expect(canLogWorkoutOn(new Date(2026, 11, 1), today)).toBe(true);
    expect(canLogWorkoutOn(new Date(2026, 11, 10), today)).toBe(false);
  });
});

describe("startLoggedWorkout", () => {
  const src = read("src/lib/at-home-backup.functions.ts");
  const fn = src.slice(src.indexOf("export const startLoggedWorkout"), src.indexOf("export const renameLoggedWorkout"));

  it("is open to any client the caller can reach, not only the backup rollout", () => {
    expect(fn).toContain("authorize(context as any, data.clientId, { backup: false })");
    expect(src).toMatch(/opts\.backup !== false && !isAtHomeBackupClient/);
  });

  it("writes into the reserved sessions block, never a program block", () => {
    expect(fn).toContain("ensureSessionsWeek(db, data.clientId, LOGGED_WORKOUTS_BLOCK_NAME)");
    expect(src).toContain('.eq("source_template_block_key", AT_HOME_BACKUP_SESSIONS_KEY)');
  });

  it("one a day: a workout already logged that date is opened again, never a second (Dec 12 2026)", () => {
    expect(fn).toContain("existing.find((id) => !finished.has(id)) ?? existing[0]");
    expect(fn).toContain('.is("deleted_at", null)');
    // the day's card hides the row once the day has one
    const w = read("src/components/workouts/WorkoutsExperience.tsx");
    expect(w).toContain("const hasLogged = backupItems.length > realBackups.length;");
    expect(w).toContain('mode === "self" && !readonly && !hasLogged && canLogWorkoutOn(date)');
  });

  it("the days already split up are merged back into one, every set kept (0056)", () => {
    const m = read("drizzle/migrations/0056_one_logged_workout_a_day.sql");
    expect(m).toContain("at_home_backup_sessions_v1");
    expect(m).toContain("d.at_home_backup_session_key IS NULL");
    expect(m).toContain("UPDATE public.pl_days SET archived = true, archived_at = now() WHERE id = o.id;");
    expect(m).not.toMatch(/DELETE FROM public\.(pl_days|pl_exercise_rows|pl_row_results)\b/);
    expect(m).toContain("RAISE EXCEPTION 'set counts changed");
    expect(m).toContain("RAISE EXCEPTION 'posts");
    const journal = JSON.parse(read("drizzle/migrations/meta/_journal.json"));
    // recorded right after 0055 (later migrations may follow it)
    const tags = journal.entries.map((e: { tag: string }) => e.tag);
    expect(tags.indexOf("0056_one_logged_workout_a_day")).toBe(tags.indexOf("0055_manage_account") + 1);
  });

  it("is optional (never a missed workout), placed by hand, and reuses an empty one", () => {
    expect(fn).toContain("is_optional: true");
    expect(fn).toContain("schedule_locked: true");
    expect(fn).toContain('.is("at_home_backup_session_key", null)');
    expect(fn).toContain("reused: true");
    expect(fn).toMatch(/data\.date > latest/);
  });
});

describe("where it shows", () => {
  it("the shared workouts read includes sessions for everyone; other readers take primaryWorkouts", () => {
    expect(read("src/lib/client-workouts-query.ts")).toContain("includeAtHomeBackupSessions: true");
    expect(read("src/lib/calendar-sources.ts")).toContain("select: primaryWorkouts");
  });

  it("Workouts offers it on a day and in both empty states, without backup words", () => {
    const w = read("src/components/workouts/WorkoutsExperience.tsx");
    expect(w).toContain("canLogWorkoutOn(date)");
    expect(w).toContain("<SelfEmptyState clientId={clientId} />");
    expect(w).toMatch(/CoachedEmptyState\(\{ clientId \}/);
    expect(w).toContain("isAtHomeBackupSessionBlock(item.block) && !isLogged");
    expect(w).toContain("realBackups.length === 0");
  });

  it("the logger offers Add exercise instead of 'notify your coach', and stays the list", () => {
    const v = read("src/components/workout-day/WorkoutDayView.tsx");
    expect(v).toContain("!(loggedWorkout && canEditWorkoutStructure && !readonly)");
    expect(v).toContain("if (loggedWorkout) { storyAutoDayRef.current = dayId; return; }");
  });
});

describe("its name", () => {
  const bench = { name: "Bench Press", family: "bench", sets: 4 };
  const squat = { name: "Back Squat", family: "squat", sets: 4 };

  it("unnamed and empty, it's a Custom workout, never 'Day N'", () => {
    expect(workoutDisplayTitle({ title: LOGGED_WORKOUT_TITLE, dayIndex: 7, logged: true })).toBe("Custom workout");
    expect(workoutDisplayTitle({ title: LOGGED_WORKOUT_TITLE, dayIndex: 7, logged: true, exercises: [] })).toBe("Custom workout");
    // a program day keeps its old fallback
    expect(workoutDisplayTitle({ title: "Workout", dayIndex: 3 })).toBe("Day 3");
  });

  it("unnamed with exercises, it's named for them", () => {
    expect(workoutDisplayTitle({ title: LOGGED_WORKOUT_TITLE, dayIndex: 1, logged: true, exercises: [squat, bench] })).toBe("Squat & Bench");
  });

  it("named, the athlete's name wins exactly as typed, even a 'generic' one", () => {
    expect(workoutDisplayTitle({ title: "Hotel gym", logged: true, exercises: [squat] })).toBe("Hotel gym");
    expect(workoutDisplayTitle({ title: "Workout 2", dayIndex: 2, logged: true, exercises: [bench] })).toBe("Workout 2");
  });

  it("the Workouts card falls back the same way when the list didn't name it", () => {
    const item = { day: { title: LOGGED_WORKOUT_TITLE, day_index: 4, at_home_backup_session_key: null }, block: sess };
    expect(itemDisplayTitle(item as any)).toBe("Custom workout");
  });

  it("a typed name is one tidy line, capped; blank or 'Workout' means automatic", () => {
    expect(normalizeLoggedWorkoutName("  Upper\n  pump  ")).toBe("Upper pump");
    expect(normalizeLoggedWorkoutName("x".repeat(80))).toHaveLength(LOGGED_WORKOUT_NAME_MAX);
    expect(loggedWorkoutOwnName("   ")).toBeNull();
    expect(loggedWorkoutOwnName(LOGGED_WORKOUT_TITLE)).toBeNull();
    expect(loggedWorkoutOwnName(" Arms ")).toBe("Arms");
  });

  it("renaming is the athlete's logged workouts only, and blank resets it", () => {
    const src = read("src/lib/at-home-backup.functions.ts");
    const fn = src.slice(src.indexOf("export const renameLoggedWorkout"), src.indexOf("/** Client-safe state for an instantiated backup."));
    expect(fn).toContain("authorize(context as any, data.clientId, { backup: false })");
    expect(fn).toContain("loadBackupSessionSnapshot(db, data.clientId, data.dayId)");
    expect(fn).toContain("day.at_home_backup_session_key");
    expect(fn).toContain("normalizeLoggedWorkoutName(data.name) || LOGGED_WORKOUT_TITLE");
  });
});

describe("deleting it", () => {
  const src = read("src/lib/at-home-backup.functions.ts");
  const fn = src.slice(src.indexOf("export const deleteLoggedWorkout"), src.indexOf("/** Archive a logged backup"));

  it("is the athlete's own logged workouts only, never a program day or a backup", () => {
    expect(fn).toContain("authorize(context as any, data.clientId, { backup: false })");
    expect(fn).toContain("loadBackupSessionSnapshot(db, data.clientId, data.dayId)");
    expect(fn).toContain("day.at_home_backup_session_key");
  });

  it("clears what the history guard checks before the day, so the guard still protects program days", () => {
    const sets = fn.indexOf('from("pl_row_results").delete()');
    const finish = fn.indexOf('from("pl_day_completions").delete()');
    const day = fn.indexOf('from("pl_days").delete()');
    expect(sets).toBeGreaterThan(-1);
    expect(sets).toBeLessThan(day);
    expect(finish).toBeLessThan(day);
    expect(fn).not.toContain("allow_history_delete");
  });

  it("is offered on every logged workout's menu, with a confirm that says what goes", () => {
    const w = read("src/components/workouts/WorkoutsExperience.tsx");
    expect(w).toContain("const canDelete = isLogged && canManageBackupLifecycle;");
    expect(w).toContain('setBackupAction("delete")');
    expect(w).toContain("This can't be undone.");
  });
});
