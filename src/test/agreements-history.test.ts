import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeDb } from "./helpers/fake-supabase";
import { accountRecords, type Caller } from "@/lib/requirements/requirements.server";

class HistoryDb extends FakeDb {
  override from(table: string) {
    const q = super.from(table);
    return Object.assign(q, {
      like: (column: string, pattern: string) => {
        const matching = this.rows(table).map(row => row[column]).filter(value => String(value).startsWith(pattern.slice(0, -1)));
        return q.in(column, matching);
      },
    });
  }
}

let db: HistoryDb;
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() { return db; },
}));

const at = "2026-12-06T10:04:58.123Z";
const previous = "2026-11-05T09:32:06.512Z";
const person = { userId: "member", clientId: "client" };
const staff: Caller = { userId: "admin", admin: true, coach: false, viewer: false, coachedClientIds: new Set() };

beforeEach(() => {
  db = new HistoryDb({
    legal_acceptances: [{ id: "terms", user_id: "member", document_id: "t", accepted_at: previous, version: {version_number: 3}, document: {title: "Terms"}, signature_method: "checkbox" }],
    coaching_agreement_signatures: [{ id: "signed", client_id: "client", signed_at: previous, signature_method: "drawn", coaching_agreement_versions: {version: 2} }],
    ai_data_consent_events: [
      { id: 1, user_id: "member", at: previous, granted: true, text_version: 1 },
      { id: 2, user_id: "member", at, granted: false, text_version: 1 },
    ],
    feature_announcement_views: [
      { feature_key: "membership-personal-use:v1:1", user_id: "member", seen_at: previous },
      { feature_key: "membership-personal-use:v1:2", user_id: "member", seen_at: at },
      { feature_key: "membership-personal-use:v1:3", user_id: "admin", seen_at: at },
      { feature_key: "intro-tour", user_id: "member", seen_at: at },
    ],
  });
});
describe("personal-use acknowledgement history", () => {
  it.each([null, staff])("resolves each event for the selected account with its original timestamp", async (caller) => {
    const records = await accountRecords(caller, person, true);
    expect(records.filter(r => r.kind === "monthly_reminder").map(r => [r.id, r.at])).toEqual([
      ["membership-personal-use:v1:2", at], ["membership-personal-use:v1:1", previous],
    ]);
    expect(records.filter(r => r.kind === "ai_consent").map(r => r.detail)).toEqual(["Declined or withdrawn · Version 1", "Allowed · Version 1"]);
    expect(records.filter(r => r.kind === "legal_acceptance").map(r => r.id)).toEqual(["terms"]);
    expect(records.filter(r => r.kind === "coaching_signature").map(r => r.id)).toEqual(["signed"]);
  });
  it.each([{ ...staff, admin: false, coach: true }, { ...staff, admin: false, viewer: true }])("keeps private audit entries out of non-admin staff reads", async (caller) => {
    const kinds = (await accountRecords(caller, person, true)).map(r => r.kind);
    expect(kinds).toContain("legal_acceptance");
    expect(kinds).not.toContain("monthly_reminder");
    expect(kinds).not.toContain("ai_consent");
  });
});
