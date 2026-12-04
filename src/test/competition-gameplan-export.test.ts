import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildTimeline } from "@/lib/competition/event-timeline";
import { buildGameplanPdf, type GameplanPdfInput } from "@/lib/competition/gameplan-pdf";
import { attemptCondition, attemptOptions, draftGameplan, emptyGameplan, gameplanRefreshChoices, LIFTS, nextGameplanAttempt, projectedTotals, projectionDetails, type GameplanDoc } from "@/lib/competition/gameplan";
import { reportedPrepSingles } from "@/lib/competition/final-meet-prep";
import { rulesFor } from "@/lib/competition/rules";
import { cleanSportApplies, cleanSportForMeet } from "@/lib/competition/clean-sport";
import { meetDayView } from "@/lib/competition/meet-day-mode";
import type { PrepItem } from "@/lib/competition/prep-checklist";

const plan = emptyGameplan();
const weights = [[207.5, 227.5, 237.5], [120, 132.5, 140], [230, 252.5, 267.5]];
for (const [index, lift] of LIFTS.entries()) {
  const [opener, second, third] = weights[index];
  plan.attempts[lift] = {
    opener, second, third, openerAlternative: opener - 5, secondRange: [second - 5, second + 2.5], thirdRange: [third - 5, third + 2.5],
    source: "coach", status: "confirmed",
  };
  plan.warmups[lift] = {
    source: "coach", status: "confirmed",
    rows: [20, 60, opener - 50, opener - 25, opener - 10].map((kg, i) => ({ kg, reps: [8, 5, 3, 1, 1][i], minutesBefore: 28 - i * 6 })),
  };
}
plan.equipment.racks = { squat: { height: "14", safety: "5" }, bench: { height: "8", safety: "3" } };
plan.instructions = ["Keep the same belt position and setup you used in your last two singles. If the schedule moves, use the minutes-before-opener column to shift the warm-up. Confirm changes with your handler before walking to the platform."];
plan.day.afterWeighIn = ["Bring the meal you used in your rehearsal and have it after weigh-in. Keep a second portion in your bag for after bench."];
const known = <T>(value: T) => ({ value, confirmed: true });
const timeline = buildTimeline({
  meetDate: "2026-12-05", weighInHours: 2, rulesConfirmed: true, liftingStart: known("10:00"), weighIn: known("08:00"),
  flight: known(2), flights: known(2), lifters: known(12), travelMinutes: known(25),
  warmups: Object.fromEntries(LIFTS.map(lift => [lift, plan.warmups[lift]!.rows.map(row => ({ ...row, minutesBefore: row.minutesBefore ?? 0 }))])),
});
const checklist: PrepItem[] = [
  { key: "registration", label: "Registration and membership confirmed", stage: "early", priority: "critical", owner: "athlete", due: "2026-12-04", auto: true, state: "done", remind: [] },
  { key: "documents", label: "Pack photo ID and membership", stage: "travel", priority: "critical", owner: "athlete", due: "2026-12-04", auto: false, state: "open", remind: [] },
  { key: "md_handed_in", label: "Submit openers and rack heights", stage: "meet_day", priority: "critical", owner: "coach", due: "2026-12-05", auto: false, state: "open", remind: [] },
];
const sample: GameplanPdfInput = {
  athlete: "Alexandra-María Del Rosario Montgomery-Sutherland", meet: "Total Fortification Winter Championships",
  date: "2026-12-05", location: "Winnipeg, Manitoba", zone: "Central Time", version: 2, status: "approved",
  approvedAt: "2026-12-01T12:00:00Z", updatedAt: null, generatedAt: "2026-12-01T12:00:00Z",
  weightClass: "76", category: "Open", session: "Morning", flight: "B", sessionStart: "10:00", sessionConfirmed: true,
  plan, timeline, checklist,
};

describe("competition plan decisions", () => {
  it("does not turn goals or ambiguous form notes into recorded lifts", () => {
    const output = draftGameplan({ rules: rulesFor("CPU"), athlete: { name: "Athlete" }, info: { targets: { bench: 150 } } });
    expect(output.attempts.bench?.opener).toBeNull();
    expect(reportedPrepSingles("Squat 150 kg x 1 @ 8\nBench 300 lb x 2\nDeadlift 210 x 1")).toEqual({ squat: 150 });
  });

  it("excludes invalid alternatives and projects legal sequences only", () => {
    const line = { ...plan.attempts.squat!, secondRange: [200, 235] as [number, number] };
    expect(attemptOptions(line, 2.5)[1]).toEqual({ conservative: null, preferred: 227.5, aggressive: 235 });
    expect(projectedTotals(plan, 2.5)).toEqual({ opening: 557.5, conservative: 630, preferred: 645, aggressive: 652.5 });
    expect(nextGameplanAttempt(line, [{ kg: 235, result: "good" }], 7, 2.5).kg).toBeNull();
    expect(nextGameplanAttempt(line, [{ kg: 230, result: "no_lift" }], null, 2.5).kg).toBe(230);
    expect(nextGameplanAttempt(line, [{ kg: 210, result: "good" }], 7, 2.5).kg).toBe(235);
  });

  it("shows conditional ceilings and excludes an invalid all-aggressive path", () => {
    const changed = structuredClone(plan);
    changed.attempts.squat!.secondRange = [222.5, 240];
    const rows = attemptOptions(changed.attempts.squat, 2.5);
    expect(attemptCondition(rows, 2, rows[2].preferred, 2.5)).toBe("After making ≤ 235 kg");
    expect(projectionDetails(changed, 2.5).aggressive.kg).toBeNull();
    expect(nextGameplanAttempt(changed.attempts.squat, [{ kg: 227.5, result: "no_lift", note: "Equipment: bar loaded incorrectly" }], null, 2.5).why).toMatch(/referee/);
  });

  it("keeps the schedule available without starting execution", () => {
    const preview = meetDayView({ timeline, plan, active: false, now: { date: "2026-12-05", minutes: 540 } });
    expect(preview.stage).toBe("preview");
    expect(preview.lift).toBeNull();
    expect(preview.next).not.toBeNull();
  });

  it("uses one Clean Sport requirement and checks expiry on the meet date", () => {
    const file = { id: "certificate", client_id: "athlete", title: "CCES True Sport Clean", clean_sport: {
      completedOn: "2026-02-02", validThrough: "2027-02-02", confirmedAt: "2026-02-04",
    } };
    expect(cleanSportApplies("CanPL / Manitoba Powerlifting Association")).toBe(true);
    expect(cleanSportApplies("British Powerlifting")).toBe(false);
    expect(cleanSportForMeet([file], "2027-02-02").status).toBe("confirmed");
    expect(cleanSportForMeet([file], "2027-02-03").status).toBe("expired");
    expect(cleanSportForMeet([{ ...file, clean_sport: null }], "2026-12-05").status).toBe("unconfirmed");
  });

  it("previews selective changes while protecting coach warm-ups and other lifts", () => {
    const latest = structuredClone(plan);
    latest.attempts.squat!.opener = 210;
    latest.attempts.deadlift!.opener = 225;
    latest.warmups.squat!.rows = [];
    const chosen = gameplanRefreshChoices(plan, latest).find(row => row.key === "squat")!;
    const edited = chosen.apply(plan);
    expect(edited.attempts.squat?.opener).toBe(210);
    expect(edited.attempts.deadlift?.opener).toBe(230);
    expect(edited.warmups.squat).toEqual(plan.warmups.squat);
    expect(plan.attempts.squat?.opener).toBe(207.5);
  });
});

describe("offline gameplan PDF", () => {
  for (const paper of ["letter", "a4"] as const) {
    it(`renders ${paper} and preserves form input on save`, async () => {
      const short = paper === "a4";
      const alternate: GameplanDoc = short ? { ...plan, warmups: { ...plan.warmups, deadlift: undefined }, attempts: { ...plan.attempts, deadlift: undefined }, equipment: { gear: [], racks: {}, status: "unconfirmed" } } : plan;
      const input = { ...sample, paper, plan: alternate, checklist: short ? checklist.slice(0, 2) : checklist, status: short ? "draft" as const : sample.status };
      const file = await buildGameplanPdf(input);
      expect(file.name).toBe("Alexandra-María-Del-Rosario-Montgomery-Sutherland_Total-Fortification-Winter-Championships_2026-12-05_Gameplan-v2.pdf");
      const bytes = await file.arrayBuffer();
      if (process.env.JF_GAMEPLAN_PDF_SAMPLES) {
        const path = resolve(process.env.JF_GAMEPLAN_PDF_SAMPLES);
        await mkdir(path, { recursive: true });
        await writeFile(resolve(path, `Gameplan-${paper}.pdf`), new Uint8Array(bytes));
      }
      const pdf = await PDFDocument.load(bytes);
      expect(pdf.getPageCount()).toBeLessThanOrEqual(2);
      expect(pdf.getPage(0).getWidth()).toBeCloseTo(short ? 595.28 : 612);
      expect(pdf.getPage(0).getHeight()).toBeCloseTo(short ? 841.89 : 792);
      const form = pdf.getForm();
      expect(form.getCheckBox("checklist_registration").isChecked()).toBe(true);
      expect(form.getTextField("actual_squat_1").getMaxLength()).toBe(22);
      form.getCheckBox("warmup_squat_1").check();
      form.getTextField("adjustments_and_notes").setText("Move the final warm-up two minutes earlier.");
      const reopened = (await PDFDocument.load(await pdf.save())).getForm();
      expect(reopened.getCheckBox("warmup_squat_1").isChecked()).toBe(true);
      expect(reopened.getTextField("adjustments_and_notes").getText()).toContain("two minutes earlier");

    });
  }
});
