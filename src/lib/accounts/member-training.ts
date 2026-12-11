import type { AccountRow } from "./account-directory";
import { planWords } from "./account-directory";
import type { DirectoryRow } from "@/lib/clients-directory.functions";

export type MemberBlock = {
  id: string; client_id: string; name: string | null;
  start_date: string | null; end_date: string | null; status: string | null;
};
export type MemberTrainingFacts = {
  id: string; assigned_coach_id: string | null; coachName: string | null;
  serviceLabel: string | null; created_at: string; updated_at: string;
  status: string | null; account_status: string | null;
  last_active_at: string | null; last_signed_in_at: string | null;
  current: MemberBlock | null; next: MemberBlock | null;
  pendingReviews: number; missedWorkouts: number; today: string;
};

const daysBetween = (a: string, b: string) =>
  Math.round((Date.parse(a.slice(0, 10)) - Date.parse(b.slice(0, 10))) / 86_400_000);

// Match admin_clients_directory: running block first, then one ended within 7 days;
// earliest queued block next. Archived blocks are excluded by the read and here.
export function selectMemberBlocks(blocks: MemberBlock[], today: string) {
  const valid = blocks.filter((b) => b.start_date && b.status !== "Archived");
  const active = (b: MemberBlock) => b.status === "Active" ? 0 : 1;
  const running = (b: MemberBlock) => !b.end_date || b.end_date >= today ? 0 : 1;
  const current = valid.filter((b) => b.start_date! <= today && (!b.end_date || daysBetween(today, b.end_date) <= 7))
    .sort((a, b) => running(a) - running(b) || active(a) - active(b) || b.start_date!.localeCompare(a.start_date!))[0] ?? null;
  const next = valid.filter((b) => b.start_date! > today)
    .sort((a, b) => a.start_date!.localeCompare(b.start_date!) || active(a) - active(b))[0] ?? null;
  return { current, next };
}
const latest = (a: string | null, b: string | null) =>
  !a ? b : !b ? a : Date.parse(a) >= Date.parse(b) ? a : b;

// Actual member billing and account status come from the account directory.
// Self-serve access never implies missing coaching payment, contract or program.
type MemberDirectoryAccount = Pick<AccountRow, "name" | "avatar_url" | "email" | "last_seen_at" |
  "last_sign_in_at" | "lifecycle" | "billing_issue"> & Partial<Pick<AccountRow, "account_class" | "plan_label">>;

export function memberDirectoryRow(account: MemberDirectoryAccount, facts: MemberTrainingFacts): DirectoryRow {
  const { current, next, today } = facts;
  const plan = planWords(account);
  const label = facts.serviceLabel && facts.serviceLabel !== plan ? plan + " · " + facts.serviceLabel : plan;
  const seen = latest(account.last_seen_at, facts.last_active_at);
  const login = latest(account.last_sign_in_at, facts.last_signed_in_at);
  const activity = latest(seen, login);
  const inactiveDays = activity ? Math.max(0, daysBetween(today, activity)) : null;
  const untilEnd = current?.end_date ? daysBetween(current.end_date, today) : null;
  return {
    id: facts.id, full_name: account.name, email: account.email, profile_picture_url: account.avatar_url,
    service_label: label, coaching_type: null, assigned_coach_id: facts.assigned_coach_id, coach_name: facts.coachName,
    client_status: facts.status, account_status: facts.account_status, payment_status: null, needs_admin_help: null,
    created_at: facts.created_at, updated_at: facts.updated_at, next_program_update: null,
    block_id: current?.id ?? null, block_name: current?.name ?? null, block_start: current?.start_date ?? null,
    block_end: current?.end_date ?? null, block_status: current?.status ?? null,
    next_block_id: next?.id ?? null, next_block_name: next?.name ?? null, next_block_start: next?.start_date ?? null,
    next_block_end: next?.end_date ?? null, next_block_status: next?.status ?? null,
    nut_end: null, card_end: null, pending_reviews: facts.pendingReviews,
    f_needs_setup: account.lifecycle === "not_set_up", f_needs_review: facts.pendingReviews > 0,
    f_program_ending: !!current && !next && untilEnd !== null && untilEnd >= 0 && untilEnd <= 14,
    f_missing_program: !!current && !next && untilEnd !== null && untilEnd < 0,
    f_payment_issue: account.billing_issue, payment_state: account.billing_issue ? "past_due" : "ok",
    f_no_payment: false, f_payment_pending: false, f_new_client: false, f_missing_nutrition: false, f_missing_cardio: false,
    priority: 0, next_action: { kind: "open", label: "Open client" },
    last_active_at: seen, last_login_at: login, missed_workouts_count: facts.missedWorkouts,
    days_inactive: inactiveDays, f_missed_workouts: facts.missedWorkouts >= 2,
    f_inactive: !!current && (untilEnd === null || untilEnd >= 0) && inactiveDays !== null && inactiveDays >= 7,
  };
}
export function canShowMemberTraining(r: AccountRow): r is AccountRow & { client_id: string } {
  return !!r.client_id && r.account_class !== "virtual" && r.account_class !== "sandbox" &&
    r.kind === "member" && !["archived", "deactivated", "pending_deletion"].includes(r.lifecycle);
}
