import { describe, expect, it } from "vitest";
import { matchImportedMeet, parseResultSource } from "@/lib/competition/result-import";
const head = "Name,Date,MeetName,Event,Division,WeightClassKg,BodyweightKg,Best3SquatKg,Best3BenchKg,Best3DeadliftKg,TotalKg,Place,Squat1Kg,Squat2Kg,Squat3Kg";
const row = "Sample Athlete,2026-12-05,Sample Meet,SBD,Open,57,56.5,100,60,120,280,1,90,-97.5,100";
const csv = head + "\n" + row;
const meet = { name: "Sample Meet 2026", meet_date: "2026-12-05", weight_class: "57 kg", division: "F-O-U" };
describe("official competition result import", () => {
  it("normalizes an allowed profile URL", () => {
    expect(parseResultSource("https://openipf.org/u/sampleathlete")).toEqual({ slug: "sampleathlete", url: "https://www.openpowerlifting.org/u/sampleathlete" });
    expect(() => parseResultSource("https://openpowerlifting.org.evil.example/u/sampleathlete")).toThrow();
    expect(() => parseResultSource("http://openpowerlifting.org/u/sampleathlete")).toThrow();
  });
  it("preserves successful and missed attempts", () => {
    expect(matchImportedMeet(csv, "Sample Athlete", meet)).toMatchObject({ total: 280, bodyweight: 56.5, attempts: { s: [90, -97.5, 100] } });
  });
  it("refuses wrong athlete, date, class, or ambiguous results", () => {
    expect(() => matchImportedMeet(csv, "Different Athlete", meet)).toThrow();
    expect(() => matchImportedMeet(csv, "Sample Athlete", { ...meet, meet_date: "2026-12-06" })).toThrow();
    expect(() => matchImportedMeet(csv, "Sample Athlete", { ...meet, weight_class: "63" })).toThrow();
    expect(() => matchImportedMeet(csv + "\n" + row, "Sample Athlete", meet)).toThrow();
  });
});
