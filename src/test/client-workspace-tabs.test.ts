import { describe, expect, it } from "vitest";
import {
  CLIENT_WORKSPACE_MORE_TABS,
  CLIENT_WORKSPACE_PRIMARY_TABS,
  LEGACY_WORKSPACE_TABS,
} from "@/components/clients/client-workspace-tab-model";

const ALL_CLIENT_WORKSPACE_TABS = [
  "summary",
  "training",
  "nutrition",
  "cardio",
  "competition",
  "meetings",
  "metrics",
  "documents",
  "sessions",
  "purchases",
  "info",
  "goals-setup",
  "coaching",
  "notes",
  "account",
] as const;

describe("client workspace tabs", () => {
  it("keeps every client workspace tab reachable exactly once", () => {
    const tabValues = [
      ...CLIENT_WORKSPACE_PRIMARY_TABS.map((tab) => tab.value),
      ...CLIENT_WORKSPACE_MORE_TABS.map((tab) => tab.value),
    ];
    expect(tabValues).toHaveLength(ALL_CLIENT_WORKSPACE_TABS.length);
    expect(new Set(tabValues)).toEqual(new Set(ALL_CLIENT_WORKSPACE_TABS));
  });

  it("keeps the coaching workflows in the primary tab bar, profile/setup under More", () => {
    expect(CLIENT_WORKSPACE_PRIMARY_TABS.map((tab) => tab.value)).toEqual([
      "summary",
      "training",
      "nutrition",
      "cardio",
      "competition",
      "meetings",
      "metrics",
      "documents",
      "sessions",
      "purchases",
    ]);
    expect(CLIENT_WORKSPACE_MORE_TABS.map((tab) => tab.value)).toEqual(["info", "goals-setup", "coaching", "notes", "account"]);
  });

  it("redirects merged tabs to where their content lives now", () => {
    expect(LEGACY_WORKSPACE_TABS["program-setup"]).toBe("training");
    expect(LEGACY_WORKSPACE_TABS.analytics).toBe("metrics");
    // a check-in push (?tab=check-ins) and old ?tab=forms links open the Forms tab
    expect(LEGACY_WORKSPACE_TABS["check-ins"]).toBe("documents");
    expect(LEGACY_WORKSPACE_TABS.forms).toBe("documents");
    expect(LEGACY_WORKSPACE_TABS.files).toBe("documents");
    expect(LEGACY_WORKSPACE_TABS["lift-videos"]).toBe("metrics");
    expect(LEGACY_WORKSPACE_TABS.agreements).toBe("documents");
    expect(LEGACY_WORKSPACE_TABS.billing).toBe("purchases");
    for (const target of Object.values(LEGACY_WORKSPACE_TABS)) {
      expect(ALL_CLIENT_WORKSPACE_TABS).toContain(target);
    }
  });

  it("no longer exposes a messages tab (messaging lives in the inbox)", () => {
    const tabValues = [
      ...CLIENT_WORKSPACE_PRIMARY_TABS.map((tab) => tab.value),
      ...CLIENT_WORKSPACE_MORE_TABS.map((tab) => tab.value),
    ];
    expect(tabValues).not.toContain("messages");
  });
});

import { memberWorkspaceTab } from "@/lib/member-workspace-routing";
it("preserves legacy member links in the shared workspace", () => {
  expect(["summary", "subscription", "access", "setup", "sms", "notes"].map(memberWorkspaceTab)).toEqual(["summary", "purchases", "account", "info", "account", "notes"]);
  expect(memberWorkspaceTab("constructor")).toBe("summary");
});
