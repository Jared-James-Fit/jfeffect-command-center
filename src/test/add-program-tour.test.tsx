import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ADD_PROGRAM_BEATS, AddProgramTour, addProgramSteps } from "@/components/athlete-programs/add-program-tour";

describe("How to add a program", () => {
  it("a member gets browse, days, build, import and switching; a coaching client never a plan to start", () => {
    expect(addProgramSteps(true).map((s) => s.key)).toEqual(["ways", "browse", "days", "build", "import", "change"]);
    expect(addProgramSteps(false).map((s) => s.key)).toEqual(["ways", "build", "import", "crew"]);
    for (const s of [...addProgramSteps(true), ...addProgramSteps(false)]) {
      expect(ADD_PROGRAM_BEATS[s.key].length).toBeGreaterThan(0);
      expect(s.body.length).toBeLessThan(140);
    }
  });

  it("opens on the three ways, with Next and no Back", () => {
    const html = renderToStaticMarkup(<AddProgramTour selfServe onClose={() => {}} />);
    expect(html).toContain("3 ways to add a program");
    expect(html).toContain("Browse");
    expect(html).toContain(">Next<");
    expect(html).not.toContain(">Back<");
    const coached = renderToStaticMarkup(<AddProgramTour selfServe={false} onClose={() => {}} />);
    expect(coached).toContain("Your coach writes your training");
  });
});
