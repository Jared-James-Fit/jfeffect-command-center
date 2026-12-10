import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { canAutoSaveHeadshot, recoverPendingHeadshot, submitCapture } from "@/lib/headshots/headshots.server";

const passedChecks = { blink: { confirmed: true }, turn: { confirmed: true }, deviceProblems: [] };
function fakeDb(status: string, method = "coach_assisted", commitError: string | null = null, flags: string[] = [], checks: any = null) {
  const display = "login/headshot-capture.jpg";
  const h = { id: "capture", client_id: "client", user_id: "actor", status, method, photo_path: "client/capture/photo.jpg", display_path: display, flags, server_checks: checks };
  const c = { id: "client", user_id: "login", profile_picture_url: status === "accepted" ? display : null };
  const upload = vi.fn(async () => ({ error: null }));
  const rpc = vi.fn(async () => {
    if (commitError) return { data: null, error: { message: commitError } };
    c.profile_picture_url = display;
    return { data: null, error: null };
  });
  const db = {
    from: (table: string) => {
      // a client without coaching is checked for competition handling (none here): `.is()` filters, the list awaited directly
      const query: any = { eq: () => query, is: () => query, order: () => query, limit: () => query, maybeSingle: async () => ({ data: table === "clients" ? c : h }),
        then: (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null }) };
      return { select: () => query };
    },
    storage: { from: () => ({ upload, download: async () => ({ data: new Blob(["photo"]), error: null }) }) },
    rpc,
  };
  return { db: db as any, rpc, upload, c };
}
const args = { headshotId: "capture", actor: "actor", device: null, staffAccepts: true };

describe("account headshot persistence", () => {
  it("resumes a coach-assisted capture that reached pending but did not finish saving", async () => {
    const { db, rpc, upload, c } = fakeDb("pending");
    expect(await submitCapture(db, args)).toMatchObject({ ok: true, status: "accepted" });
    expect(upload).toHaveBeenCalledWith("login/headshot-capture.jpg", expect.any(Blob), expect.objectContaining({ upsert: true }));
    expect(rpc).toHaveBeenCalledWith("commit_account_headshot", expect.objectContaining({ _headshot: "capture", _actor: "actor" }));
    expect(c.profile_picture_url).toBe("login/headshot-capture.jpg");
  });
  it("does not report success when the final database save fails", async () => {
    const { db, c } = fakeDb("pending", "coach_assisted", "temporary database error");
    await expect(submitCapture(db, args)).rejects.toThrow("temporary database error");
    expect(c.profile_picture_url).toBeNull();
  });
  it("keeps uncertain client captures waiting for review", async () => {
    const { db, rpc, upload } = fakeDb("pending", "guided");
    expect(await submitCapture(db, { ...args, staffAccepts: false })).toMatchObject({ ok: true, status: "pending" });
    expect(rpc).not.toHaveBeenCalled();
    expect(upload).not.toHaveBeenCalled();
  });
  it("automatically saves a guided capture with confirmed checks even with EXIF metadata", async () => {
    const { db, rpc } = fakeDb("pending", "guided", null, ["exif"], passedChecks);
    expect(await submitCapture(db, { ...args, staffAccepts: false })).toMatchObject({ ok: true, status: "accepted" });
    expect(rpc).toHaveBeenCalledWith("commit_account_headshot", expect.objectContaining({ _automatic: true }));
  });
  it("requires both server-confirmed challenges, consistent device evidence and no suspicious flags", () => {
    expect(canAutoSaveHeadshot("guided", ["exif", "same_as_before"], passedChecks)).toBe(true);
    for (const f of ["similar_other_account", "blink_unconfirmed", "device_inconsistent", "soft_focus", "unknown"]) {
      expect(canAutoSaveHeadshot("guided", [f], passedChecks)).toBe(false);
    }
    expect(canAutoSaveHeadshot("live", [], passedChecks)).toBe(false);
    expect(canAutoSaveHeadshot("guided", [], { ...passedChecks, turn: { confirmed: false } })).toBe(false);
    expect(canAutoSaveHeadshot("guided", [], { ...passedChecks, deviceProblems: ["faces"] })).toBe(false);
  });
  it("recovers an eligible old submission on account access, without waiting for a scheduled job", async () => {
    const { db, rpc, c } = fakeDb("pending", "guided", null, ["exif"], passedChecks);
    const client = { ...c, user_id: "actor", service_tier: "coaching", archived: false, status: "Active" } as any;
    expect(await recoverPendingHeadshot(db, client)).toBe(true);
    expect(rpc).toHaveBeenCalledWith("commit_account_headshot", expect.objectContaining({ _automatic: true }));
    expect(c.profile_picture_url).toBe("login/headshot-capture.jpg");
  });
  it("does not recover a pending capture from a different owner or with uncertain checks", async () => {
    const { db, rpc, c } = fakeDb("pending", "guided", null, ["exif"], passedChecks);
    expect(await recoverPendingHeadshot(db, { ...c, service_tier: "coaching", archived: false, status: "Active" } as any)).toBe(false);
    const unsafe = fakeDb("pending", "guided", null, ["device_inconsistent"], passedChecks);
    expect(await recoverPendingHeadshot(unsafe.db, { ...c, user_id: "actor", service_tier: "coaching", archived: false, status: "Active" } as any)).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
    expect(unsafe.rpc).not.toHaveBeenCalled();
  });
  it("recognizes an already saved capture after a lost response", async () => {
    const { db, rpc } = fakeDb("accepted");
    expect(await submitCapture(db, args)).toMatchObject({ ok: true, status: "accepted" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("never resumes a capture belonging to another actor", async () => {
    const { db, rpc } = fakeDb("pending");
    expect(await submitCapture(db, { ...args, actor: "other" })).toMatchObject({ ok: false, reason: "missing" });
    expect(rpc).not.toHaveBeenCalled();
  });
  it("keeps the camera mounted when the setup banner completes", () => {
    const source = readFileSync("src/components/portal/setup-checklist-banner.tsx", "utf8");
    expect(source).toContain("return <>{whenHidden}{camera.element}</>;");
  });
});
