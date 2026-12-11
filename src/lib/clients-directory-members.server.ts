import type { DirectoryRow } from "./clients-directory.functions";
import {
  ORGANIZATION_CLIENT_COLUMNS,
  readOrganizationRows,
  type OrganizationClient,
} from "./client-service-organization.server";
import {
  memberDirectoryRow,
  selectMemberBlocks,
  type MemberBlock,
} from "@/lib/accounts/member-training";
import { winnipegToday } from "@/lib/entitlements/entitlements.server";
import type { AccountRow } from "@/lib/accounts/account-directory";

/** Self-serve clients enter a service filter or the handling section when their arrangement qualifies. */
export async function readAdditionalMemberRows(
  context: { supabase: any; userId: string },
  db: any,
  viewOnly: boolean,
  filter: { search: string; lifecycle: string; coachId?: string | null },
  exclude: ReadonlySet<string>,
  includeMembers: boolean,
  handlingCandidates?: ReadonlySet<string>,
) {
  let coachClientIds: Set<string> | undefined;
  if (!viewOnly) {
    const { data: roles, error } = await context.supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", context.userId);
    if (error) throw error;
    const assigned = (roles ?? []).map((r: { role: string }) => r.role);
    if (!assigned.includes("admin")) {
      if (!assigned.includes("coach")) return { rows: [], clients: [] };
      const { data: ids, error: scopeError } = await context.supabase.rpc("coached_client_ids");
      if (scopeError) throw scopeError;
      coachClientIds = new Set(ids ?? []);
      if (!coachClientIds.size) return { rows: [], clients: [] };
    }
  }
  const needle = filter.search.trim().toLowerCase();
  const clients = (
    await readOrganizationRows<OrganizationClient>(() => {
      let q = db.from("clients").select(ORGANIZATION_CLIENT_COLUMNS);
      if (includeMembers && handlingCandidates?.size) {
        q = q.or(`service_tier.eq.self_serve,id.in.(${[...handlingCandidates].join(",")})`);
      } else if (includeMembers) {
        q = q.eq("service_tier", "self_serve");
      } else {
        q = q.in("id", [...(handlingCandidates ?? [])]);
      }
      if (filter.coachId) q = q.eq("assigned_coach_id", filter.coachId);
      if (filter.lifecycle === "archived") return q.or("archived.eq.true,status.eq.Archived");
      if (filter.lifecycle === "deactivated") return q.eq("status", "Deactivated");
      return q
        .eq("archived", false)
        .or("status.is.null,status.not.in.(Archived,Deactivated,Deleted)");
    })
  ).filter(
    (c) =>
      !exclude.has(c.id) &&
      (!coachClientIds || coachClientIds.has(c.id)) &&
      (!needle || handlingCandidates?.has(c.id) || [c.full_name, c.email].some((v) => v?.toLowerCase().includes(needle))),
  );

  const today = winnipegToday();
  const weekAgo = new Date(Date.parse(today) - 7 * 86_400_000).toISOString().slice(0, 10);
  const blocks = new Map<string, MemberBlock[]>();
  for (let i = 0; i < clients.length; i += 125) {
    const ids = clients.slice(i, i + 125).map((c) => c.id);
    const batch = await readOrganizationRows<MemberBlock>(() =>
      db
        .from("pl_blocks")
        .select("id, client_id, name, start_date, end_date, status")
        .in("client_id", ids)
        .eq("archived", false)
        .not("start_date", "is", null)
        .or(`end_date.is.null,end_date.gte.${weekAgo},start_date.gt.${today}`),
    );
    for (const block of batch)
      blocks.set(block.client_id, [...(blocks.get(block.client_id) ?? []), block]);
  }
  const rows: DirectoryRow[] = clients.map((c) => {
    const account = {
      name: c.full_name ?? "",
      avatar_url: c.profile_picture_url,
      email: c.email,
      last_seen_at: c.last_active_at,
      last_sign_in_at: c.last_signed_in_at,
      lifecycle: c.user_id ? "active" : "not_set_up",
      billing_issue: false,
    } satisfies Pick<
      AccountRow,
      | "name"
      | "avatar_url"
      | "email"
      | "last_seen_at"
      | "last_sign_in_at"
      | "lifecycle"
      | "billing_issue"
    >;
    return memberDirectoryRow(account, {
      ...c,
      ...selectMemberBlocks(blocks.get(c.id) ?? [], today),
      coachName: null,
      serviceLabel: null,
      pendingReviews: 0,
      missedWorkouts: 0,
      today,
    });
  });
  return { rows, clients };
}
