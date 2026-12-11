import { describe, expect, it } from "vitest";
import { highlightSegments, searchEligibleExercises } from "@/lib/exercise-search";

function marked(text: string, terms: string[]) {
  const segments = highlightSegments(text, terms);
  expect(segments.map((part) => part.text).join("")).toBe(text);
  return segments.filter((part) => part.match).map((part) => part.text);
}

function matchedName(name: string, query: string, aliases?: string[]) {
  const { results } = searchEligibleExercises([{ id: "ex", name, aliases }], query);
  expect(results[0]?.complete).toBe(true);
  return marked(name, results[0].highlights);
}

describe("inline exercise search highlights", () => {
  it("marks the typed prefix and expanded abbreviation in display order", () => {
    expect(matchedName("Incline Dumbbell Press", "press incl db")).toEqual(["Incl", "Dumbbell", "Press"]);
  });

  it("keeps the printed punctuation in a compound's matched prefix", () => {
    expect(matchedName("Lat Pull-Down", "pulld")).toEqual(["Pull-D"]);
  });

  it("shows matching title words even when an alias wins", () => {
    expect(matchedName("American Deadlift", "american hinge", ["American Hinge"])).toEqual(["American"]);
  });

  it("marks a word start without colouring letters inside another word", () => {
    expect(marked("Flat Lat Raise", ["lat"])).toEqual(["Lat"]);
    expect(marked("Y Raise", ["y"])).toEqual(["Y"]);
  });

  it("keeps original accents, whitespace and punctuation as typed characters overlap", () => {
    expect(marked("Développé  couché", ["dev", "devel", "cou"])).toEqual(["Dével", "cou"]);
    expect(marked("De\u0301veloppe\u0301", ["de"])).toEqual(["De\u0301"]);
    expect(marked("Leg Press", ["(", "+", ""])).toEqual([]);
    expect(marked("Leg Press", [])).toEqual([]);
  });
});
