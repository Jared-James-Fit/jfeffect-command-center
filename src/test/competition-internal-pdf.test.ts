import { jsPDF } from "jspdf";
import { describe, expect, it } from "vitest";
import { internalPdfText } from "@/lib/pdf/internal-text.server";
import { readInternalMeetReport } from "@/lib/athlete-intel/internal-report";

describe("internal competition report processing", () => {
  it("reads the original PDF and keeps qualification, priority, attempts and timed warm-ups grounded", async () => {
    const pdf = new jsPDF();
    const lines = [
      "Athlete Progress",
      "Competition gameplan. All weights in kg.",
      "Primary objective: 310 kg provincial qualifying total.",
      "Secondary objective: build confidence on bench.",
      "Bench press opener 60 kg, second 65 kg, third 70 kg.",
      "Bench warm-ups: 40 kg x 3 at 12 minutes, 52.5 kg x 1 at 5 minutes.",
      "Historical results",
      "Bench press opener 57.5 kg, second 62.5 kg, third 67.5 kg.",
    ];
    for (const [i, line] of lines.entries()) pdf.text(line, 12, 15 + i * 7);
    const text = await internalPdfText(new Uint8Array(pdf.output("arraybuffer")));
    expect(text).toContain(lines[2]);
    expect(text).toContain(lines[3]);
    const facts = readInternalMeetReport(text ?? "");
    expect(facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "instruction", scope: "meet", data: { text: lines[2] } }),
      expect.objectContaining({ kind: "instruction", scope: "meet", data: { text: lines[3] } }),
      expect.objectContaining({ kind: "warmup", lift: "bench", data: { rows: [
        { kg: 40, reps: 3, pct: null, minutesBefore: 12 }, { kg: 52.5, reps: 1, pct: null, minutesBefore: 5 },
      ] } }),
    ]));
    expect(facts.filter(fact => fact.kind === "attempt_plan")).toMatchObject([
      { kind: "attempt_plan", lift: "bench", data: { opener: 60, second: 65, third: 70 } },
    ]);
  });
});
