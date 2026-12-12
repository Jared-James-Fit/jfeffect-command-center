/**
 * Cleo on the coaching program library (manage_program_template): rename,
 * copy, archive (Cleo's delete, restorable), restore and sharing, each read
 * back and undoable, run with the asker's own session so RLS decides what
 * they may change.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return h.db;
  },
}));

import { CLEO_ACTION_PARAMS, CLEO_ACTION_RULES, notAllowedReason, routeFor } from "@/lib/cleo-actions";
import { CLEO_ACTION_META, canUndo } from "@/lib/cleo-action-meta";
import { actionRisk } from "@/lib/cleo-risk";
import { describeTemplateAction, executeTemplateAction, undoTemplateAction } from "@/lib/cleo-library.server";
import { readBefore, verifyAction } from "@/lib/cleo-verify.server";

const T = "88888888-8888-4888-8888-888888888888";
const COACH = "coach-user";

function seed() {
  return new FakeDb({
    pl_templates: [{ id: T, name: "Peak 6", archived: false, visibility: "private", owner_user_id: COACH, owner_role: "coach", template_type: "block", training_style: "powerlifting", payload: { weeks_data: [] }, payload_revision: 3, created_at: "2026-12-01", updated_at: "2026-12-01" }],
    user_roles: [{ user_id: COACH, role: "coach" }],
  });
}

beforeEach(() => {
  h.db = seed();
});

async function run(raw: any) {
  const p: any = CLEO_ACTION_PARAMS.manage_program_template.parse(raw);
  const startedAt = new Date(Date.now() - 1000).toISOString();
  const before = await readBefore("manage_program_template", raw, h.db);
  const out = await executeTemplateAction(h.db, COACH, p);
  const v = await verifyAction("manage_program_template", { ...raw, ...(out.made ? { _made: out.made } : {}) }, before, { userId: COACH, startedAt }, h.db);
  return { out, v };
}

describe("manage_program_template", () => {
  it("is a coach's or the admin's own to run, never a client's or a finance login's", () => {
    expect(CLEO_ACTION_RULES.manage_program_template.need).toBe("library");
    expect(routeFor("manage_program_template", { isAdmin: false, isCoach: true, permissions: [] } as any)).toBe("run");
    expect(routeFor("manage_program_template", { isAdmin: true, isCoach: false, permissions: [] } as any)).toBe("run");
    expect(routeFor("manage_program_template", { isAdmin: false, isCoach: false, permissions: ["payments.record"] } as any)).toBe("not_allowed");
    expect(notAllowedReason("manage_program_template", "Jared")).toMatch(/program library/);
    expect(actionRisk("manage_program_template", { op: "share" })).toBe("significant");
    expect(CLEO_ACTION_META.manage_program_template.area).toBe("Programs & nutrition");
    expect(canUndo("manage_program_template")).toBe(true);
  });

  it("needs a name to rename and a level to share", () => {
    expect(CLEO_ACTION_PARAMS.manage_program_template.safeParse({ template_id: T, op: "rename" }).success).toBe(false);
    expect(CLEO_ACTION_PARAMS.manage_program_template.safeParse({ template_id: T, op: "share" }).success).toBe(false);
    expect(CLEO_ACTION_PARAMS.manage_program_template.safeParse({ template_id: T, op: "share", sharing: "community" }).success).toBe(true);
  });

  it("the card says what changes for other coaches, and refuses a change that's already true", async () => {
    await expect(describeTemplateAction(h.db, { template_id: T, op: "share", sharing: "community" })).resolves.toBe(
      `Sharing for "Peak 6": Only me → Coaches can preview and copy. Client programs and copies other coaches made don't change.`,
    );
    await expect(describeTemplateAction(h.db, { template_id: T, op: "share", sharing: "private" })).rejects.toThrow(/already/);
    await expect(describeTemplateAction(h.db, { template_id: T, op: "restore" })).rejects.toThrow(/isn't archived/);
  });

  it("shares, reads it back, and undo puts the sharing back", async () => {
    const { out, v } = await run({ template_id: T, op: "share", sharing: "team" });
    expect(out.result).toBe("Sharing: Coaches can edit.");
    expect(v.verification.status).toBe("verified");
    expect(v.changes).toEqual([{ kind: "changed", label: "Sharing", before: "Only me", after: "Coaches can edit" }]);
    await expect(undoTemplateAction(h.db, v.undo as any)).resolves.toBe("Program put back the way it was.");
    expect(h.db.rows("pl_templates")[0].visibility).toBe("private");
  });

  it("archives (Cleo's delete) and undo restores it, but never over a later change", async () => {
    const { v } = await run({ template_id: T, op: "archive" });
    expect(h.db.rows("pl_templates")[0].archived).toBe(true);
    expect(v.verification.status).toBe("verified");
    h.db.rows("pl_templates")[0].name = "Peak 6 v2";
    await expect(undoTemplateAction(h.db, v.undo as any)).rejects.toThrow(/changed again since/);
    expect(h.db.rows("pl_templates")[0].archived).toBe(true);
  });

  it("copies it private to the asker, leaving the original and its sharing alone; undo archives the copy", async () => {
    h.db.rows("pl_templates")[0].visibility = "community";
    const { out, v } = await run({ template_id: T, op: "duplicate", name: "Peak 6 for Ariana" });
    const copy = h.db.rows("pl_templates").find((t: any) => t.id === out.made?.template_id);
    expect(copy).toMatchObject({ name: "Peak 6 for Ariana", visibility: "private", owner_user_id: COACH, archived: false, payload: { weeks_data: [] } });
    expect(h.db.rows("pl_templates").find((t: any) => t.id === T).visibility).toBe("community");
    expect(out.link?.href).toBe(`/admin/program-library/${copy.id}`);
    expect(v.verification.status).toBe("verified");
    await undoTemplateAction(h.db, v.undo as any);
    expect(copy.archived).toBe(true);
  });

  it("says plainly when RLS kept them from changing it", async () => {
    const real = h.db.from.bind(h.db);
    vi.spyOn(h.db, "from").mockImplementation(((t: string) => {
      const q = real(t);
      if (t !== "pl_templates") return q;
      const update = q.update.bind(q);
      q.update = (patch: any) => update(patch).eq("id", "nobody");
      return q;
    }) as any);
    await expect(executeTemplateAction(h.db, COACH, { template_id: T, op: "archive" })).rejects.toThrow(/Only its owner or the admin/);
  });
});
