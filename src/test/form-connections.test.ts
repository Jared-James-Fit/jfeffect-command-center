import { describe, expect, it } from "vitest";
import { ATTEMPT_CONFIRMATION_FORM } from "@/lib/competition/attempt-confirmation";
import { copyFormBehavior, formConnections, hasProtectedMapping, matchesFormConnection } from "@/lib/form-connections";

describe("form connections", () => {
  it("uses native workflow identity instead of recurrence or title", () => {
    const recurring = formConnections({ id: "custom", kind: "native", recurrence: "weekly" }, { verified: true });
    expect(recurring.status).toBe("standalone");
    const review = formConnections({ id: ATTEMPT_CONFIRMATION_FORM, kind: "native", active: true });
    expect(review.connections[0]?.label).toBe("Competition · Gameplan");
    expect(review.protect).toBe(true);
    expect(matchesFormConnection(review, "system:Competition")).toBe(true);
    expect(matchesFormConnection(review, "standalone")).toBe(false);
  });

  it("distinguishes archived connections and verified provider imports", () => {
    const external = { id: "external", kind: "external", external_url: "https://forms.fillout.com/t/provider-form" };
    expect(formConnections(external, { verified: true }).status).toBe("unverified");
    expect(formConnections(external, { fillout: true }).connections[0]?.label).toBe("Forms · Fillout");
    expect(formConnections({ ...external, archived: true }, { fillout: true }).status).toBe("inactive");
  });

  it("protects an archived form referenced by a real schedule", () => {
    const linked = formConnections({ id: "archived-form", archived: true }, { schedule: "Weekly Check-In" });
    expect(linked.status).toBe("inactive");
    expect(linked.protect).toBe(true);
    expect(linked.connections[0]?.location).toBe("/admin/forms?tab=schedules");
  });

  it("lists multiple evidenced connections and strips privileged behavior from copies", () => {
    const source = { id: "calendar", form_type: "competition_strategy", settings: { reminders: true, custom: true } };
    const info = formConnections(source, { meeting: true });
    expect(info.connections.map(connection => connection.system)).toEqual(["Competition", "Training", "Coaching"]);
    expect(copyFormBehavior(source)).toEqual({ form_type: "check_in", settings: { custom: true } });
    expect(hasProtectedMapping({ validation: { session_key: "questions" } })).toBe(true);
  });
});
