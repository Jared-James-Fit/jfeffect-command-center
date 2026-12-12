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
import { LOGGED_WORKOUT_LIMIT, isPlannedDay, logWorkoutLabel } from "@/components/workouts/log-workout";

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

  it("is logged on today or a day that's passed, planned on a day ahead (Dec 12 2026)", () => {
    const today = new Date(2026, 11, 9, 18);
    expect(isPlannedDay(new Date(2026, 11, 9, 6), today)).toBe(false);
    expect(isPlannedDay(new Date(2026, 11, 1), today)).toBe(false);
    expect(isPlannedDay(new Date(2026, 11, 10), today)).toBe(true);
    expect(logWorkoutLabel(new Date(2026, 11, 9, 6), today)).toBe("Log a workout");
    expect(logWorkoutLabel(new Date(2026, 11, 1), today)).toBe("Log a workout");
    expect(logWorkoutLabel(new Date(2026, 11, 10), today)).toBe("Plan a workout");
  });
});

describe("startLoggedWorkout", () => {
  const src = read("src/lib/at-home-backup.functions.ts");
  // the open-or-reuse core is shared with putting a pasted workout on a day (Dec 12 2026)
  const fn = src.slice(src.indexOf("async function openOwnWorkoutOnDate"), src.indexOf("export const addProgramWorkoutToDay"));

  it("is open to any client the caller can reach, not only the backup rollout", () => {
    expect(fn).toContain("authorize(context as any, data.clientId, { backup: false })");
    expect(src).toMatch(/opts\.backup !== false && !isAtHomeBackupClient/);
  });

  it("writes into the reserved sessions block, never a program block", () => {
    expect(fn).toContain("ensureSessionsWeek(db, clientId, LOGGED_WORKOUTS_BLOCK_NAME)");
    expect(src).toContain('.eq("source_template_block_key", AT_HOME_BACKUP_SESSIONS_KEY)');
  });

  it("one a day: a workout already logged that date is opened again, never a second (Dec 12 2026)", () => {
    expect(fn).toContain("existing.find((id) => !finished.has(id)) ?? existing[0]");
    expect(fn).toContain('.is("deleted_at", null)');
    // the day's card hides the row once the day has one
    const w = read("src/components/workouts/WorkoutsExperience.tsx");
    // one rule for the day card and the + menu (Dec 12 2026): a logged own workout on that day
    expect(w).toContain("const hasLogged = hasOwnLoggedWorkout(items);");
    expect(w).toMatch(/export function hasOwnLoggedWorkout[\s\S]*isAtHomeBackupSessionBlock\(item\.block\) && isLoggedWorkout\(item\.block, item\.day\)/);
    // ...and says why, instead of the row just vanishing; a second tap opens that day's one
    expect(w).toContain('hasLogged ? <LoggedWorkoutLimitRow /> : <LogWorkoutButton clientId={clientId} date={date} variant="row" />');
    const lw = read("src/components/workouts/log-workout.tsx");
    expect(LOGGED_WORKOUT_LIMIT).toMatch(/One workout of your own a day/);
    expect(lw).toContain("{LOGGED_WORKOUT_LIMIT}");
    expect(lw).toContain("if (res.reused)");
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
    expect(journal.entries.map((e: { tag: string }) => e.tag)).toContain("0056_one_logged_workout_a_day");
  });

  it("is optional (never a missed workout), placed by hand, and reuses an empty one", () => {
    expect(fn).toContain("is_optional: true");
    expect(fn).toContain("schedule_locked: true");
    expect(fn).toContain('.is("at_home_backup_session_key", null)');
    expect(fn).toContain("reused: true");
    expect(fn).toMatch(/data\.date > latest/);
    // planned ahead up to a year; no "today or past only" cut-off left
    expect(fn).toContain("366 * 86_400_000");
    expect(fn).not.toMatch(/36 \* 3_?600/);
  });
});

describe("where it shows", () => {
  it("the shared workouts read includes sessions for everyone; other readers take primaryWorkouts", () => {
    expect(read("src/lib/client-workouts-query.ts")).toContain("includeAtHomeBackupSessions: true");
    expect(read("src/lib/calendar-sources.ts")).toContain("select: primaryWorkouts");
  });

  it("Workouts offers it on every day's card for every client, program or not, without backup words", () => {
    const w = read("src/components/workouts/WorkoutsExperience.tsx");
    expect(w).toContain('const logRow = mode === "self" && !readonly');
    // never only inside an empty state that disappears after the first workout
    expect(w).not.toContain("SelfEmptyState");
    expect(w).not.toContain("canLogWorkoutOn");
    const start = w.slice(w.indexOf("function ProgramStartCard"), w.indexOf("function ProgramStartCard") + 800);
    expect(start).not.toContain("LogWorkoutButton");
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

describe("one planned ahead, before its day (Dec 2026)", () => {
  it("its card says Planned and its button is Edit Workout, never a second row", () => {
    const w = read("src/components/workouts/WorkoutsExperience.tsx");
    expect(w).toContain("isLogged && !isCompleted && isPlannedDay(date)");
    expect(w).toContain('data-testid="workout-planned"');
    expect(w).toMatch(/case "upcoming":[\s\S]{0,200}isLoggedWorkout\(item\.block, item\.day\)[\s\S]{0,80}"Edit Workout"/);
    expect(w).toContain("hasLogged ? <LoggedWorkoutLimitRow />");
  });

  it("the logger calls it a planned workout until the day, then logged", () => {
    const v = read("src/components/workout-day/WorkoutDayView.tsx");
    expect(v).toContain('scheduledDate.getTime() > today.getTime() && !completion?.completed_at ? "Planned" : "Logged"} workout · not on your program');
  });
});
