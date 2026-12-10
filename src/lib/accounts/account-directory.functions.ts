/**
 * Member Management's server calls. Every read and write is a database function that checks the
 * caller itself (admins; the view-only admin login reads), run with the caller's own session, never
 * the service role. See 20270601090000_accounts_directory_badges_pov_virtual.sql.
 */
import { createServerFn } from "@tanstack/react-start";
import { optionalStep, retryRead, unwrap } from "@/lib/clients-directory-resilience";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertAdminView, readClientFor, rpcRead } from "@/lib/permissions.server";
import { selectMemberBlocks, type MemberBlock, type MemberTrainingFacts } from "./member-training";
import { format, parseISO, subDays } from "date-fns";
import type { AccountRow, SyncIssueRow } from "@/lib/accounts/account-directory";

export type SyncRun = {
  ran_at: string;
  applied: boolean;
  accounts: number;
  issues: SyncIssueRow[];
  fixed: Array<{ issue: string; client_id?: string; member_id?: string; user_id?: string }>;
};

/** Every non-staff account, classified (admin_account_directory). */
export const listAccountDirectoryFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ rows: AccountRow[] }> => {
    const { db, viewOnly } = await readClientFor(context as any);
    // Tried once more when the database is busy; a refusal fails at once.
    const data = await retryRead(async () => unwrap<unknown>(viewOnly
      ? await rpcRead(db, "admin_account_directory", {})
      : await (context.supabase as any).rpc("admin_account_directory")));
    const rows = ((data ?? []) as any[]).map((r) => ({
      ...r,
      workouts_30d: Number(r.workouts_30d ?? 0),
      issues: Array.isArray(r.issues) ? r.issues : [],
    })) as AccountRow[];
    const { fillStaffAvatars } = await import("@/lib/staff-avatar-fallback.server");
    // Photos only decorate the list: a failure returns the accounts without them.
    return { rows: await optionalStep("photos", () => fillStaffAvatars(db, rows), rows) };
  });

/** The last check (what the sync status shows when nothing's been run on this visit). */
export const lastAccountSyncFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<SyncRun | null> => {
    const { db } = await readClientFor(context as any);
    const { data, error } = await db
      .from("account_sync_runs")
      .select("ran_at, applied, accounts, issues, fixed")
      .order("ran_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return (data as SyncRun | null) ?? null;
  });

/** Check every account (and with `apply`, make the safe fixes). Admins only. */
export const reconcileAccountsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ apply: z.boolean().default(false) }).parse(i ?? {}))
  .handler(async ({ data, context }) => {
    const { data: out, error } = await (context.supabase as any).rpc("admin_account_reconcile", { _apply: data.apply });
    if (error) throw new Error(error.message);
    return out as { checked_at: string; accounts: number; issues: SyncIssueRow[]; fixed: SyncRun["fixed"] };
  });

/** A login with no athlete record, made a free member by the admin's decision. */
export const makeFreeMemberFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ userId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { data: out, error } = await (context.supabase as any).rpc("admin_account_make_free_member", { _uid: data.userId });
    if (error) throw new Error(error.message);
    const status = (out as any)?.status as string;
    if (status !== "member") {
      const why: Record<string, string> = {
        unconfirmed: "Their email was never confirmed, so the login can't be used yet.",
        staff: "That's a team login.",
        virtual: "That's a virtual account.",
        athlete: "They already have an athlete record.",
        no_user: "That login no longer exists.",
      };
      throw new Error(why[status] ?? "Couldn't make them a member.");
    }
    return out as { status: "member"; member_id: string; client_id: string };
  });

/** Mark an account real, test or demo ('auto' goes back to the rules). */
export const setAccountClassFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) =>
    z
      .object({
        userId: z.string().uuid(),
        accountClass: z.enum(["real", "test", "demo", "auto"]),
        note: z.string().max(300).optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any).rpc("admin_account_set_class", {
      _uid: data.userId,
      _class: data.accountClass,
      _note: data.note ?? null,
    });
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

// Bounded, read-only batch for visible members. Reuse existing athlete records.
export const listMemberTrainingFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ clientIds: z.array(z.string().uuid()).max(30) }).parse(i))
  .handler(async ({ data, context }): Promise<MemberTrainingFacts[]> => {
    const { db } = await assertAdminView(context as any);
    const ids = [...new Set(data.clientIds)];
    if (!ids.length) return [];
    const { winnipegToday } = await import("@/lib/entitlements/entitlements.server");
    const { loadServiceOrganizations } = await import("@/lib/client-service-organization.server");
    const { directoryServiceLabel } = await import("@/lib/clients-directory-services");
    const today = winnipegToday();
    const since = (n: number) => format(subDays(parseISO(today), n), "yyyy-MM-dd");
    async function all<T>(make: () => any, order: string): Promise<T[]> {
      const result: T[] = [];
      for (let offset = 0; ; offset += 500) {
        const { data: rows, error } = await make().order(order).range(offset, offset + 499);
        if (error) throw new Error(error.message);
        result.push(...(rows ?? []));
        if ((rows ?? []).length < 500) return result;
      }
    }
    type Client = Pick<MemberTrainingFacts, "id" | "assigned_coach_id" | "created_at" | "updated_at" |
      "status" | "account_status" | "last_active_at" | "last_signed_in_at">;
    const [clients, blocks, reviews, workouts, organizations] = await Promise.all([
      all<Client>(() => db.from("clients").select("id,assigned_coach_id,created_at,updated_at,status,account_status,last_active_at,last_signed_in_at").in("id", ids), "id"),
      all<MemberBlock>(() => db.from("pl_blocks").select("id,client_id,name,start_date,end_date,status")
        .in("client_id", ids).eq("archived", false).not("start_date", "is", null)
        .or("end_date.is.null,end_date.gte." + since(7) + ",start_date.gt." + today), "id"),
      all<{ client_id: string }>(() => db.from("submission_reviews").select("client_id")
        .in("client_id", ids).in("review_status", ["pending", "needs_review", "submitted"]), "id"),
      all<{ id: string; client_id: string }>(() => db.from("pl_scheduled_workouts").select("id,client_id")
        .in("client_id", ids).gte("scheduled_date", since(14)).lte("scheduled_date", since(1)), "id"),
      loadServiceOrganizations(db, ids).catch(() => null),
    ]);
    const coachIds = [...new Set(clients.flatMap((c) => c.assigned_coach_id ? [c.assigned_coach_id] : []))];
    const coachRows = coachIds.length ? await all<{ id: string; full_name: string | null }>(
      () => db.from("coaches").select("id,full_name").in("id", coachIds), "id") : [];
    const coaches = new Map(coachRows.map((c) => [c.id, c.full_name]));
    const completed = new Set<string>();
    for (let i = 0; i < workouts.length; i += 100) {
      const workoutIds = workouts.slice(i, i + 100).map((w) => w.id);
      const done = await all<{ scheduled_workout_id: string }>(() => db.from("pl_day_completions")
        .select("scheduled_workout_id").in("scheduled_workout_id", workoutIds).not("completed_at", "is", null), "scheduled_workout_id");
      for (const d of done) completed.add(d.scheduled_workout_id);
    }
    return clients.map((c) => {
      const record = organizations?.get(c.id);
      const serviceLabel = record && (record.organization.primary || !record.organization.free)
        ? directoryServiceLabel(record) : null;
      return {
        ...c,
        ...selectMemberBlocks(blocks.filter((b) => b.client_id === c.id), today),
        coachName: c.assigned_coach_id ? coaches.get(c.assigned_coach_id) ?? null : null,
        serviceLabel,
        pendingReviews: reviews.filter((r) => r.client_id === c.id).length,
        missedWorkouts: workouts.filter((w) => w.client_id === c.id && !completed.has(w.id)).length,
        today,
      };
    });
  });
