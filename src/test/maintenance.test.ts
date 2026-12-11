import { describe, expect, it } from "vitest";
import { maintenanceResponse } from "@/lib/maintenance";

const req = (path: string, init: RequestInit = {}) =>
  new Request(`https://jfeffect.com${path}`, init);

describe("maintenance mode", () => {
  it("does nothing unless the flag is exactly 'on'", () => {
    expect(maintenanceResponse(req("/"), undefined)).toBeNull();
    expect(maintenanceResponse(req("/"), "")).toBeNull();
    expect(maintenanceResponse(req("/"), "off")).toBeNull();
    expect(maintenanceResponse(req("/"), "true")).toBeNull();
  });

  it("serves a 503 page to browsers, with Retry-After and no caching", async () => {
    const r = maintenanceResponse(req("/workouts", { headers: { accept: "text/html" } }), "on")!;
    expect(r.status).toBe(503);
    expect(r.headers.get("retry-after")).toBe("600");
    expect(r.headers.get("cache-control")).toBe("no-store");
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(await r.text()).toContain("back");
  });

  it("answers server calls and webhooks with a JSON 503 so senders retry", async () => {
    const r = maintenanceResponse(
      req("/api/public/stripe-webhook", { method: "POST", body: "{}" }),
      "on",
    )!;
    expect(r.status).toBe(503);
    expect(r.headers.get("content-type")).toBe("application/json");
    expect(await r.json()).toEqual({ error: "maintenance", retryAfter: 600 });
    expect(maintenanceResponse(req("/_serverFn/x", { method: "POST" }), "on")!.status).toBe(503);
    expect(
      maintenanceResponse(req("/api/public/hooks/cron-tick", { method: "POST" }), "on")!.status,
    ).toBe(503);
  });

  it("lets the move's own hooks through, and nothing that only starts like them", () => {
    expect(
      maintenanceResponse(req("/api/public/hooks/backend-export", { method: "POST" }), "on"),
    ).toBeNull();
    expect(
      maintenanceResponse(req("/api/public/hooks/auth-email", { method: "POST" }), "on"),
    ).toBeNull();
    for (const hook of ["storage-mirror", "storage-verify"])
      expect(
        maintenanceResponse(req(`/api/public/hooks/${hook}`, { method: "POST" }), "on"),
      ).toBeNull();
    expect(
      maintenanceResponse(req("/api/public/hooks/backend-exportx", { method: "POST" }), "on")!
        .status,
    ).toBe(503);
  });

  it("names the build it came from, so a deploy during maintenance can be health-checked", async () => {
    const rev = "a".repeat(40);
    const page = maintenanceResponse(req("/", { headers: { accept: "text/html" } }), "on", rev)!;
    expect(page.headers.get("x-jf-release-revision")).toBe(rev);
    expect(await page.text()).toContain(`name="jf-release-revision" content="${rev}"`);
    const odd = maintenanceResponse(
      req("/", { headers: { accept: "text/html" } }),
      "on",
      '"><script>',
    )!;
    expect(await odd.text()).toContain('content="unknown"');
  });
});
