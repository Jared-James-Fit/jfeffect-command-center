import { describe, expect, it } from "vitest";
import { goalsEquipment, missingEquipment } from "./equipment";
import type { RawGoals } from "./types";
const goals = (patch: Partial<RawGoals>): RawGoals => ({
  main_goal:null,main_goal_other:null,goal_target:null,training_days_per_week:null,workout_length_minutes:null,training_experience:null,training_styles:null,training_location:null,equipment:null,injuries_has:null,injuries_details:null,final_notes:null,...patch,
});
describe("onboarding equipment resolution", () => {
  it("uses saved per-location equipment without mixing gyms", () => {
    const result = goalsEquipment(goals({training_location:"Multiple locations",equipment:["Barbell"],equipment_by_location:{Home:["Dumbbells","Bench"],Gym:["Dumbbells","Cable station"]}}));
    expect(result.items).toEqual(["dumbbells"]);
    expect(result.known).toBe(true);
    expect(result.evidence).toHaveLength(2);
  });
  it("reads a single location in the multiple-location flow", () => {
    expect(goalsEquipment(goals({training_location:"Multiple locations",equipment_by_location:{Home:["Barbell","Squat rack"]}})).items).toEqual(["barbell","rack"]);
  });
  it("distinguishes a deliberate bodyweight setup from missing data", () => {
    const result=goalsEquipment(goals({equipment:["Bodyweight only"]}));
    expect(result.known).toBe(true);
    expect(result.items).toEqual([]);
    expect(missingEquipment({name:"Competition Squat"},{items:result.items,confidence:"stated"}).length).toBeGreaterThan(0);
    expect(goalsEquipment(goals({equipment:[]})).known).toBe(false);
  });
  it("ignores stale location data when a single gym is selected", () => {
    expect(goalsEquipment(goals({training_location:"Home gym",equipment:["Resistance bands"],equipment_by_location:{Gym:["Barbell"]}})).items).toEqual(["bands"]);
  });
  it("expands the legacy all-equipment answer", () => {
    expect(goalsEquipment(goals({equipment:["All of it"]})).items).toContain("barbell");
  });
});
