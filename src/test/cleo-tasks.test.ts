import { describe, expect, it } from "vitest";
import {
  cleoTaskStatus, durationWords, etaFor, etaWords, stepProgress, stepsAt, stepsFinished, typicalDuration, verificationFrom, verificationWord,
} from "@/lib/tasks/task-model";
import { actionRisk, canAutoRun, isAutoRunKind } from "@/lib/cleo-risk";
import { capChanges, checkDayEdit, checkFields, checkTargets, diffDays, diffFields, diffTargets, mismatchedFields } from "@/lib/cleo-verify";
import { activityLink, activityText, activityTitle, filterArgs, groupByDay, statusWord, viaWord, type ActivityRow } from "@/lib/activity/activity";

const STEPS = [
  { key: "check", label: "Checking access" },
  { key: "apply", label: "Saving the change" },
  { key: "verify", label: "Checking it saved" },
];

describe("task model", () => {
  it("steps move one at a time and keep when each started", () => {
    const a = stepsAt(STEPS, 0, "2026-12-02T10:00:00.000Z");
    expect(a.map((s) => s.state)).toEqual(["working", "pending", "pending"]);
    const b = stepsAt(STEPS, 2, "2026-12-02T10:00:02.000Z", a);
    expect(b.map((s) => s.state)).toEqual(["done", "done", "working"]);
    expect(b[0].startedAt).toBe("2026-12-02T10:00:00.000Z");
    expect(stepProgress(b)).toMatchObject({ done: 2, total: 3, position: 3, current: { key: "verify" } });
    const done = stepsFinished(b, "done");
    expect(done.every((s) => s.state === "done")).toBe(true);
    const failed = stepsFinished(b, "failed");
    expect(failed.map((s) => s.state)).toEqual(["done", "done", "failed"]);
    expect(stepProgress(failed).current?.key).toBe("verify");
  });

  it("a time left is only ever from enough measured runs", () => {
    expect(typicalDuration([1000, 2000])).toBeNull();
    expect(typicalDuration([1000, 3000, 2000])).toBe(2000);
    expect(typicalDuration([1000, 3000, 2000, 4000])).toBe(2500);
    expect(etaFor({ startedAt: "2026-12-02T10:00:00Z", typicalMs: null })).toEqual({ kind: "none" });
    const now = Date.parse("2026-12-02T10:00:10Z");
    expect(etaFor({ startedAt: "2026-12-02T10:00:00Z", typicalMs: 30_000, now })).toEqual({ kind: "left", ms: 20_000 });
    // past 1.5× the usual: how long it's been, never a made-up time left
    expect(etaFor({ startedAt: "2026-12-02T10:00:00Z", typicalMs: 5_000, now })).toEqual({ kind: "slow", elapsedMs: 10_000 });
    expect(etaWords({ kind: "left", ms: 20_000 })).toBe("about 20 s left");
    expect(etaWords({ kind: "none" })).toBeNull();
    expect(durationWords(150_000)).toBe("about 3 min");
  });

  it("verification follows its checks; something sent elsewhere is never called delivered", () => {
    expect(verificationFrom([{ label: "a", ok: true }]).status).toBe("verified");
    expect(verificationFrom([{ label: "a", ok: true }, { label: "b", ok: false }]).status).toBe("partial");
    expect(verificationFrom([{ label: "a", ok: false }]).status).toBe("failed");
    expect(verificationFrom([]).status).toBe("unverifiable");
    expect(verificationFrom([{ label: "sent", ok: true }], undefined, { external: true }).status).toBe("unverifiable");
    expect(verificationWord(verificationFrom([{ label: "a", ok: true }, { label: "b", ok: false }]))).toBe("Checked: 1 of 2 saved");
  });

  it("card statuses read as task statuses", () => {
    expect(cleoTaskStatus("proposed")).toBe("pending");
    expect(cleoTaskStatus("running")).toBe("working");
    expect(cleoTaskStatus("done")).toBe("completed");
    expect(cleoTaskStatus("partial")).toBe("partial");
    expect(cleoTaskStatus("done", true)).toBe("undone");
  });
});

describe("risk", () => {
  it("money, identity and outside records are sensitive", () => {
    expect(actionRisk("record_payment", {})).toBe("sensitive");
    expect(actionRisk("send_payment_link", {})).toBe("sensitive");
    expect(actionRisk("update_client_identity", {})).toBe("sensitive");
    expect(actionRisk("link_openipf", {})).toBe("sensitive");
  });

  it("a small edit of one day that takes nothing away is routine; anything bigger isn't", () => {
    const one = { scope: "this", changes: [{ op: "update" }, { op: "add" }] };
    expect(actionRisk("edit_program_day", one)).toBe("routine");
    expect(actionRisk("edit_program_day", { ...one, scope: "future" })).toBe("significant");
    expect(actionRisk("edit_program_day", { scope: "this", changes: [{ op: "remove" }] })).toBe("significant");
    expect(actionRisk("edit_program_day", { scope: "this", changes: Array(7).fill({ op: "update" }) })).toBe("significant");
    expect(actionRisk("send_message", {})).toBe("significant");
    expect(actionRisk("set_nutrition_targets", {})).toBe("significant");
    expect(actionRisk("build_program", {})).toBe("significant");
  });

  it("only runs without a tap when asked for, theirs to do, routine and runnable from a Cleo turn", () => {
    const edit = { scope: "this", changes: [{ op: "update" }] };
    expect(canAutoRun({ kind: "edit_program_day", params: edit, route: "run", requested: true })).toBe(true);
    expect(canAutoRun({ kind: "edit_program_day", params: edit, route: "run", requested: false })).toBe(false);
    // a coach's card waits for the owner: never on its own
    expect(canAutoRun({ kind: "edit_program_day", params: edit, route: "ask_owner", requested: true })).toBe(false);
    expect(canAutoRun({ kind: "edit_program_day", params: edit, route: "run", requested: true, allowed: false })).toBe(false);
    // routine, but runs through a request-bound server function: always a tap
    expect(isAutoRunKind("move_workout")).toBe(false);
    expect(canAutoRun({ kind: "move_workout", params: {}, route: "run", requested: true })).toBe(false);
    expect(canAutoRun({ kind: "record_payment", params: {}, route: "run", requested: true })).toBe(false);
    expect(canAutoRun({ kind: "create_task", params: {}, route: "run", requested: true })).toBe(true);
  });
});

describe("verification checks and change lines", () => {
  const names = new Map([
    ["ex-bench", "Bench Press"],
    ["ex-db", "DB Incline Press"],
    ["ex-calf", "Calf Raise"],
  ]);
  const before = {
    id: "d1",
    rows: [
      { id: "r1", exercise_id: "ex-bench", sets: 3, reps_text: "8", rpe: "7", load_unit: "lb", load_kg: null, load_lb: null, percentage: null, percentage_basis: null, rest_seconds: 120, tempo: null, notes: null },
      { id: "r2", exercise_id: "ex-db", sets: 3, reps_text: "10", rpe: "8", load_unit: "lb", load_kg: null, load_lb: null, percentage: null, percentage_basis: null, rest_seconds: 90, tempo: null, notes: null },
    ],
  };

  it("an update that saved checks out; one that didn't says which field", () => {
    const after = { id: "d1", rows: [{ ...before.rows[0], sets: 4, reps_text: "6" }, before.rows[1]] };
    const ok = checkDayEdit([{ op: "update", row_id: "r1", sets: 4, reps: "6" }], before, after, names);
    expect(ok).toHaveLength(1);
    expect(ok[0].ok).toBe(true);
    const bad = checkDayEdit([{ op: "update", row_id: "r1", sets: 5, reps: "6" }], before, after, names);
    expect(bad[0].ok).toBe(false);
    expect(bad[0].detail).toContain("sets");
  });

  it("numbers stored as text or numbers compare as the same value", () => {
    expect(mismatchedFields({ sets: 4, rpe: "8" }, { sets: "4", rpe: 8 })).toEqual([]);
    expect(mismatchedFields({ load: 100, load_unit: "kg" }, { load_unit: "kg", load_kg: 100, load_lb: null, percentage: null, percentage_basis: "manual" })).toEqual([]);
  });

  it("adds, swaps and removes are each checked against the day as it is now", () => {
    const after = {
      id: "d1",
      rows: [
        { ...before.rows[0], exercise_id: "ex-db" },
        { id: "r9", exercise_id: "ex-calf", sets: 3, reps_text: "15" },
      ],
    };
    const checks = checkDayEdit(
      [
        { op: "swap", row_id: "r1", exercise_id: "ex-db" },
        { op: "remove", row_id: "r2" },
        { op: "add", exercise_id: "ex-calf", sets: 3, reps: "15" },
      ],
      before,
      after,
      names,
    );
    expect(checks.map((c) => c.ok)).toEqual([true, true, true]);
    expect(checks[0].label).toBe("Bench Press swapped for DB Incline Press");
    // the add didn't land
    const missing = checkDayEdit([{ op: "add", exercise_id: "ex-calf" }], before, before, names);
    expect(missing[0].ok).toBe(false);
    expect(verificationFrom([...checks, ...missing]).status).toBe("partial");
  });

  it("the change lines say what moved, row by row", () => {
    const after = {
      id: "d1",
      label: "Wk 1 · Upper",
      rows: [{ ...before.rows[0], sets: 4, reps_text: "6" }, { id: "r9", exercise_id: "ex-calf", sets: 3, reps_text: "15" }],
    };
    const lines = diffDays([before], [after], names);
    expect(lines).toEqual([
      { kind: "changed", label: "Bench Press", before: "3 x 8 @RPE 7, rest 2:00", after: "4 x 6 @RPE 7, rest 2:00" },
      { kind: "added", label: "Calf Raise", after: "3 x 15" },
      { kind: "removed", label: "DB Incline Press", before: "3 x 10 @RPE 8, rest 1:30" },
    ]);
  });

  it("nutrition targets are checked per day type, and a missing or extra day type is said", () => {
    const wanted = [{ day_label: "Training Day", calories: 2500, protein: 190, carbs: 280, fats: 70 }];
    expect(checkTargets(wanted, [{ day_label: "training day", calories: 2500, protein: 190, carbs: 280, fats: 70 }]).every((c) => c.ok)).toBe(true);
    const off = checkTargets(wanted, [{ day_label: "Training Day", calories: 2400, protein: 190, carbs: 280, fats: 70 }, { day_label: "Rest Day", calories: 2000 }]);
    expect(off.map((c) => c.ok)).toEqual([false, false]);
    expect(checkTargets(wanted, null)[0].ok).toBe(false);
    expect(diffTargets([{ day_label: "Training Day", calories: 2400, protein: 180 }], [{ day_label: "Training Day", calories: 2500, protein: 190 }], { before: "Maintenance", after: "Fat Loss" })).toEqual([
      { kind: "changed", label: "Phase", before: "Maintenance", after: "Fat Loss" },
      { kind: "changed", label: "Training Day", before: "2,400 kcal · P 180", after: "2,500 kcal · P 190" },
    ]);
  });

  it("fields read back against what was asked", () => {
    expect(checkFields({ first_name: "Marc" }, { first_name: "Marc" })[0].ok).toBe(true);
    expect(checkFields({ first_name: "Marc" }, { first_name: "Mark" })[0]).toMatchObject({ ok: false, detail: "Now: Mark" });
    expect(diffFields({ first_name: "Mark", x: 1 }, { first_name: "Marc", x: 2 }, { first_name: "First name" })).toEqual([{ kind: "changed", label: "First name", before: "Mark", after: "Marc" }]);
    expect(capChanges(Array.from({ length: 45 }, (_, i) => ({ label: String(i) })), 40)).toHaveLength(41);
  });
});

describe("activity", () => {
  const base: ActivityRow = {
    id: "cleo:1", at: "2026-12-02T15:00:00Z", client_id: "c1", client_name: "Marc Asugui", area: "training", kind: "cleo:edit_program_day",
    detail: "Bench 4 x 6", via: "cleo", actor_id: "u1", actor_name: "Jared McIntyre", status: "done", verification: "verified",
    changes: [{ label: "Bench Press", before: "3 x 8", after: "4 x 6" }], link: null, source: "cleo_actions", record_id: "1",
  };

  it("titles, who and status read for a person", () => {
    expect(activityTitle(base)).toBe("Workout edited");
    expect(activityTitle({ ...base, kind: "program_version:ai_edit" })).toBe("Program adjusted");
    expect(activityTitle({ ...base, kind: "goal:approved" })).toBe("Goal approved");
    expect(viaWord(base)).toBe("Cleo for Jared McIntyre");
    expect(viaWord({ ...base, via: "client", actor_name: "Marc" })).toBe("Marc (client)");
    expect(statusWord(base)).toBe("Verified");
    expect(statusWord({ ...base, status: "partial" })).toBe("Partly done");
  });

  it("links go to the record, else the client's tab for its area", () => {
    expect(activityLink({ ...base, link: "/admin/blocks/b1" })).toEqual({ href: "/admin/blocks/b1", label: "Open" });
    expect(activityLink(base)?.href).toBe("/admin/clients/c1?tab=training");
    expect(activityLink({ ...base, area: "billing" })?.href).toBe("/admin/clients/c1?tab=purchases");
    expect(activityLink({ ...base, client_id: null })).toBeNull();
    // never an outside address
    expect(activityLink({ ...base, link: "https://evil.example" })?.href).toBe("/admin/clients/c1?tab=training");
  });

  it("filters become the function's arguments", () => {
    expect(filterArgs("cleo")).toEqual({ areas: null, via: "cleo" });
    expect(filterArgs("training")).toEqual({ areas: ["training", "schedule"], via: null });
  });

  it("groups by the business's day, and Cleo's text is labelled history", () => {
    const g = groupByDay([base, { ...base, id: "x", at: "2026-12-01T20:00:00Z" }, { ...base, id: "y", at: "2026-11-20T20:00:00Z" }], "America/Winnipeg", new Date("2026-12-02T18:00:00Z"));
    expect(g.map((x) => x.label)).toEqual(["Today", "Yesterday", "Fri, Nov 20"]);
    const text = activityText([base]);
    expect(text).toContain("Workout edited · Cleo for Jared McIntyre · Verified");
    expect(text).toContain("Bench Press: 3 x 8 → 4 x 6");
  });
});

import { nutritionRun } from "@/lib/nutrition-run-progress";

describe("nutrition plan progress", () => {
  it("says the step from the run's own record; nothing while it isn't being written", () => {
    expect(nutritionRun("ready", null)).toBeNull();
    const queued = nutritionRun("pending", null)!;
    expect(queued.steps[0]).toMatchObject({ state: "working", label: "Waiting to start" });
    const t0 = Date.parse("2026-12-02T10:00:00Z");
    const targets = nutritionRun("generating", { kind: "plan", targetsPrompt: "x", calls: {}, pending: { targets: { at: t0 } } })!;
    expect(targets.steps.map((s) => s.state)).toEqual(["done", "working", "pending", "pending"]);
    expect(targets.startedAt).toBe("2026-12-02T10:00:00.000Z");
    // no measured runs: no time left, never a guess
    expect(targets.typicalMs).toBeNull();
    const meals = nutritionRun("generating", { kind: "plan", targetsPrompt: "x", calls: { targets: {} }, pending: { meals: { at: t0 } } }, { meals: [60_000, 80_000, 70_000] })!;
    expect(meals.steps.map((s) => s.state)).toEqual(["done", "done", "working", "pending"]);
    expect(meals.typicalMs).toBe(70_000);
    // what's left includes every model step still to come, only when each is measured
    const both = nutritionRun("generating", { kind: "plan", targetsPrompt: "x", calls: {}, pending: { targets: { at: t0 } } }, { targets: [100_000, 120_000, 110_000], meals: [60_000, 80_000, 70_000] })!;
    expect(both.typicalMs).toBe(180_000);
    const checking = nutritionRun("generating", { kind: "plan", targetsPrompt: "x", calls: { targets: {}, meals: {} }, pending: {} })!;
    expect(checking.steps[3]).toMatchObject({ state: "working", key: "check" });
    expect(checking.typicalMs).toBeNull();
  });

  it("a coach's update that only changes the meals skips the targets step", () => {
    const r = nutritionRun("generating", { kind: "update", calls: {}, pending: { update_meals: { at: Date.now() } } }, {}, true)!;
    expect(r.steps.map((s) => s.state)).toEqual(["done", "done", "working", "pending"]);
    expect(r.steps[2].label).toBe("Updating the meal plan");
  });
});
