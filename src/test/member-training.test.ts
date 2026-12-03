import { describe, expect, it } from "vitest";
import { selectMemberBlocks, memberDirectoryRow, canShowMemberTraining, type MemberBlock, type MemberTrainingFacts } from "@/lib/accounts/member-training";
import type { AccountRow } from "@/lib/accounts/account-directory";
const block = (id: string, start: string, end: string | null, status = "Active"): MemberBlock =>
  ({ id, client_id: "client", name: id, start_date: start, end_date: end, status });
const account: AccountRow = {
  user_id: "user", client_id: "client", member_id: "member", name: "Member", email: null,
  phone: null, avatar_url: null, username: null, created_at: "2026-11-01", last_sign_in_at: "2026-12-02T12:00:00Z",
  last_seen_at: "2026-12-02T13:00:00Z", last_workout_at: null, workouts_30d: 0, kind: "member",
  plan_key: "free", plan_label: "Free", badge: "free", account_class: "real", lifecycle: "active",
  subscription_status: "Free", billing_issue: false, confirmed: true, starred: false, issues: [],
};
const facts: MemberTrainingFacts = {
  id: "client", assigned_coach_id: null, coachName: null, serviceLabel: null,
  created_at: "2026-11-01", updated_at: "2026-12-02", status: "Member", account_status: "Account Created",
  last_active_at: null, last_signed_in_at: null, current: null, next: null, pendingReviews: 0, missedWorkouts: 0, today: "2026-12-02",
};
describe("member training cards", () => {
  it("selects the current and earliest next block like the coaching directory", () => {
    const result = selectMemberBlocks([
      block("ended", "2026-11-01", "2026-11-30"), block("current", "2026-12-01", "2026-12-10"),
      block("draft", "2026-12-02", "2026-12-12", "Draft"), block("archived", "2026-12-02", null, "Archived"),
      block("later", "2026-12-20", null), block("next", "2026-12-11", null),
    ], facts.today);
    expect(result.current?.id).toBe("current");
    expect(result.next?.id).toBe("next");
  });
  it("does not flag a free member for missing coaching obligations", () => {
    const row = memberDirectoryRow(account, facts);
    expect(row.service_label).toBe("Free");
    expect(row.last_active_at).toBe(account.last_seen_at);
    expect(row.f_missing_program).toBe(false);
    expect(row.f_no_payment).toBe(false);
    expect(row.f_no_contract).toBeUndefined();
  });
  it("surfaces actual program, review and missed-workout data", () => {
    const row = memberDirectoryRow(account, { ...facts, current: block("running", "2026-11-20", "2026-12-05"), pendingReviews: 2, missedWorkouts: 3 });
    expect(row.block_name).toBe("running");
    expect(row.f_program_ending).toBe(true);
    expect(row.f_needs_review).toBe(true);
    expect(row.f_missed_workouts).toBe(true);
  });
  it("preserves special-account fallbacks", () => {
    expect(canShowMemberTraining(account)).toBe(true);
    expect(canShowMemberTraining({ ...account, client_id: null })).toBe(false);
    expect(canShowMemberTraining({ ...account, account_class: "virtual" })).toBe(false);
    expect(canShowMemberTraining({ ...account, lifecycle: "archived" })).toBe(false);
  });
});
