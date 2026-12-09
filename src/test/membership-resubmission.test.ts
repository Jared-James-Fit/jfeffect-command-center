import { describe, expect, it } from "vitest";
import { savePendingMemberApplication } from "@/lib/membership-applications.server";

const submitted = {
  full_name: "Example Applicant",
  email: "applicant@example.test",
  instagram: "@corrected",
  phone: "2045550123",
  contact_method: "instagram",
  goal: "build_muscle",
  experience: "new",
  coaching_interest: null,
  contact_consent_at: "2026-12-08T23:00:00.000Z",
};
const original = { ...submitted, id: "one", status: "pending", instagram: "@old", contact_consent_at: "2026-12-08T22:00:00.000Z" };

function database(initial: any, options: { collide?: boolean; failWrite?: boolean; noMatch?: boolean; corrupt?: boolean; corruptPhone?: boolean } = {}) {
  let row = initial;
  let collide = !!options.collide;
  const history: any[] = [];
  const sb = {
    from(table: string) {
      if (table === "admin_audit_log") return { insert: async (entry: any) => { history.push(entry); return { error: null }; } };
      let operation = "read";
      let patch: any;
      const filters: Array<[string, any]> = [];
      const query: any = {
        select: () => query,
        eq: (key: string, value: any) => { filters.push([key, value]); return query; },
        is: (key: string, value: any) => { filters.push([key, value]); return query; },
        update: (value: any) => { operation = "update"; patch = value; return query; },
        insert: (value: any) => { operation = "insert"; patch = value; return query; },
        maybeSingle: async () => {
          const matches = row && filters.every(([k, v]) => row[k] === v);
          if (!matches) return { data: null, error: null };
          if (operation === "update") {
            if (options.failWrite) return { data: null, error: { code: "test" } };
            if (options.noMatch) { row = { ...row, status: "approved" }; return { data: null, error: null }; }
            row = { ...row, ...patch };
          }
          return { data: operation === "update" && options.corrupt ? { ...row, instagram: "@stale" } : operation === "update" && options.corruptPhone ? { ...row, phone: null } : { ...row }, error: null };
        },
        single: async () => {
          if (collide) { collide = false; row = { ...original }; return { data: null, error: { code: "23505" } }; }
          if (options.failWrite) return { data: null, error: { code: "test" } };
          row = { ...patch, id: "one", status: "pending" };
          return { data: options.corruptPhone ? { ...row, phone: null } : { ...row }, error: null };
        },
      };
      return query;
    },
  };
  return { sb, row: () => row, history };
}

describe("persisted membership application resubmissions", () => {
  it("creates and confirms one new application", async () => {
    const db = database(null);
    expect(await savePendingMemberApplication(db.sb, submitted)).toEqual({ id: "one", status: "received" });
    expect(db.row()).toMatchObject({ instagram: "@corrected", phone: submitted.phone, contact_method: "instagram" });
  });
  it("keeps phone optional for email applicants and saves it when supplied", async () => {
    const noPhone = database(null);
    await expect(savePendingMemberApplication(noPhone.sb, { ...submitted, contact_method: "email", phone: null, instagram: null })).resolves.toMatchObject({ status: "received" });
    expect(noPhone.row()).toMatchObject({ phone: null, instagram: null, contact_method: "email" });
    const backup = database(null);
    await expect(savePendingMemberApplication(backup.sb, { ...submitted, contact_method: "email" })).resolves.toMatchObject({ status: "received" });
    expect(backup.row().phone).toBe(submitted.phone);
  });
  it("saves corrected contact details on the existing application and audits the previous values", async () => {
    const db = database({ ...original });
    expect(await savePendingMemberApplication(db.sb, submitted)).toEqual({ id: "one", status: "updated" });
    expect(db.row()).toMatchObject({ instagram: "@corrected", phone: submitted.phone, contact_consent_at: submitted.contact_consent_at });
    expect(db.history).toHaveLength(1);
    expect(db.history[0]).toMatchObject({ action: "membership_resubmitted", before: { instagram: "@old" }, after: { instagram: "@corrected" } });
  });
  it("retries a competing insert and persists the actual correction rather than returning a false success", async () => {
    const db = database(null, { collide: true });
    expect(await savePendingMemberApplication(db.sb, submitted)).toEqual({ id: "one", status: "updated" });
    expect(db.row().instagram).toBe("@corrected");
  });
  it("never confirms a failed write or a mismatched database receipt", async () => {
    await expect(savePendingMemberApplication(database({ ...original }, { failWrite: true }).sb, submitted)).rejects.toThrow("tap Send again");
    await expect(savePendingMemberApplication(database({ ...original }, { corrupt: true }).sb, submitted)).rejects.toThrow("tap Send again");
    await expect(savePendingMemberApplication(database(null, { failWrite: true }).sb, submitted)).rejects.toThrow("tap Send again");
    await expect(savePendingMemberApplication(database(null, { corruptPhone: true }).sb, submitted)).rejects.toThrow("tap Send again");
    await expect(savePendingMemberApplication(database({ ...original }, { corruptPhone: true }).sb, submitted)).rejects.toThrow("tap Send again");
  });
  it("doesn't overwrite a concurrent approval or create a duplicate", async () => {
    const db = database({ ...original }, { noMatch: true });
    await expect(savePendingMemberApplication(db.sb, submitted)).rejects.toThrow("tap Send again");
    expect(db.row()).toMatchObject({ id: "one", status: "approved", instagram: "@old" });
  });
});
