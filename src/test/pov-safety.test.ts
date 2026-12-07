import { describe, expect, it } from "vitest";
import fs from "node:fs";

const read = (p: string) => fs.readFileSync(p, "utf8");

describe("Client POV safety", () => {
  it("draws a red frame around the portal while viewing as a client", () => {
    const banner = read("src/components/client-pov-banner.tsx");
    expect(banner).toContain("export function PovFrame");
    expect(banner).toContain("<AccountPovFrame />");
    const chrome = read("src/components/pov/account-pov-chrome.tsx");
    expect(chrome).toContain("pointer-events-none");
    expect(chrome).toContain("var(--destructive)");
    expect(read("src/routes/_authenticated/portal/route.tsx")).toContain("<PovFrame />");
  });

  it("shows the coach and group composers without sending as the member", () => {
    const dm = read("src/components/message-thread.tsx");
    expect(dm).toContain("inert={povClient}");
    expect(dm).toContain("if (!user || povClient) return null;");
    const group = read("src/components/group-message-thread.tsx");
    expect(group).toContain("inert={memberPreview}");
    expect(group).toContain("if (!user || memberPreview) return Promise.resolve(false);");
  });
});
