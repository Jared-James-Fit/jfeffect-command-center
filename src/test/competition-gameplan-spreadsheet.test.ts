import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { emptyGameplan } from "@/lib/competition/gameplan";
import { buildGameplanSpreadsheet } from "@/lib/competition/gameplan-spreadsheet";

describe("competition gameplan workbook", () => {
  it("keeps saved options, blanks, selected weights, warm-ups and rack settings editable", async () => {
    const plan = emptyGameplan();
    plan.attempts.squat = {
      opener: 100, openerAlternative: 95, openerHigher: 102.5,
      second: 110, secondRange: [105, 105],
      third: 115, selectedWeights: { opener: 95 },
      source: "coach", status: "confirmed",
    };
    plan.equipment.racks.squat = { height: "14", safety: "7" };
    plan.warmups.squat = { source: "coach", status: "confirmed", rows: [{ kg: 70, reps: 2, minutesBefore: 12, note: "=2+2 & <brace>" }] };
    plan.coachNotes = ["Private coaching note"];
    plan.cues.squat = ["Brace", "Drive"];
    const file = buildGameplanSpreadsheet({
      athlete: "Test Athlete", meet: "Test Meet", date: "2026-12-05", plan, version: 3, status: "shared",
    });
    expect(file.name).toBe("Test-Athlete_Test-Meet_2026-12-05_Gameplan-v3.xlsx");
    expect(file.type).toContain("spreadsheetml.sheet");

    const parts = unzipSync(new Uint8Array(await file.arrayBuffer()));
    const sheet = strFromU8(parts["xl/worksheets/sheet1.xml"]);
    const styles = strFromU8(parts["xl/styles.xml"]);
    expect(sheet).toContain('<c r="C5" s="2"><v>95</v></c>');
    expect(sheet).toContain('<c r="D5" s="3"><v>100</v></c>');
    expect(sheet).toContain('<c r="E5" s="4"><v>102.5</v></c>');
    expect(sheet).toContain('<c r="F5" s="5"><v>95</v></c>');
    expect(sheet).toContain('<c r="C6" s="2"><v>105</v></c>');
    expect(sheet).toContain('<c r="E6" s="4"><v>105</v></c>');
    expect(sheet).toContain('<c r="E7" s="4"/>');
    expect(sheet).toContain('<c r="C16"><v>70</v></c>');
    expect(sheet).toContain('<c r="E16"><v>12</v></c>');
    expect(sheet).toContain('<c r="F16" t="inlineStr"><is><t xml:space="preserve">14</t>');
    expect(sheet).toContain("=2+2 &amp; &lt;brace&gt;");
    expect(sheet).toContain("Brace\nDrive");
    expect(sheet).not.toMatch(/<f[ >]|Private coaching note/);
    for (const tint of ["FFFCE9EA", "FFFAF5C6", "FFE6F4EE"]) expect(styles).toContain(tint);
  });
});
