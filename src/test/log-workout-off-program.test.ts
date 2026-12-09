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
  filterPrimaryProgramBlocks,
  isLoggedWorkout,
  isPrimaryProgramBlock,
} from "@/lib/at-home-backup";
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
  const fn = src.slice(src.indexOf("export const startLoggedWorkout"), src.indexOf("/** Client-safe state for an instantiated backup."));

  it("is open to any client the caller can reach, not only the backup rollout", () => {
    expect(fn).toContain("authorize(context as any, data.clientId, { backup: false })");
    expect(src).toMatch(/opts\.backup !== false && !isAtHomeBackupClient/);
  });

  it("writes into the reserved sessions block, never a program block", () => {
    expect(fn).toContain("ensureSessionsWeek(db, data.clientId, LOGGED_WORKOUTS_BLOCK_NAME)");
    expect(src).toContain('.eq("source_template_block_key", AT_HOME_BACKUP_SESSIONS_KEY)');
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
