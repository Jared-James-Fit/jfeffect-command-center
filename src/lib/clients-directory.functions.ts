/**
 * Clients directory server function — wraps `admin_clients_directory`
 * RPC. Scoping (admin vs assigned-coach) is enforced inside the RPC.
 */
import { optionalStep, readCompleteRoster, retryRead, unwrap } from "@/lib/clients-directory-resilience";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  DIRECTORY_FILTER_KEYS,
  emptyCounts,
  type DirectoryCounts,
} from "@/lib/clients-directory-filters";
import type { ExemptKind, RosterStatus } from "@/lib/coaching-agreement/rules";
import { readClientFor, rpcRead } from "@/lib/permissions.server";
import { organizeDirectoryServices } from "@/lib/clients-directory-services";
import { SERVICE_FILTERS } from "@/lib/client-service-organization";
import { HANDLING_STATUSES } from "@/lib/competition/handling";
import type { HandlingDirectoryItem } from "@/lib/client-service-organization.server";
import { readWholeDirectory } from "@/lib/clients-directory-starred";

export type { DirectoryCounts };

export type DirectoryNextAction = {
  kind:
    | "payment"
    | "setup"
    | "review"
    | "assign"
    | "next_phase"
    | "nutrition"
    | "cardio"
    | "open";
  label: string;
};

export type DirectoryRow = {
  id: string;
  service_kind?: "nutrition";
  directory_group?: "nutrition";
  program_expected?: boolean;
  handling?: HandlingDirectoryItem[];
  handling_effective?: boolean;
  handling_setup_required?: boolean;
  in_regular_directory?: boolean;
  /** Primary directory classification, with the existing package or session label where applicable. */
  service_label?: string | null;
  full_name: string | null;
  email: string | null;
  profile_picture_url: string | null;
  coaching_type: string | null;
  assigned_coach_id: string | null;
  coach_name: string | null;
  client_status: string | null;
  account_status: string | null;
  payment_status: string | null;
  needs_admin_help: boolean | null;
  created_at: string;
  updated_at: string;
  next_program_update: string | null;
  block_id: string | null;
  block_name: string | null;
  block_start: string | null;
  block_end: string | null;
  block_status: string | null;
  next_block_id: string | null;
  next_block_name: string | null;
  next_block_start: string | null;
  next_block_end: string | null;
  next_block_status: string | null;
  nut_end: string | null;
  card_end: string | null;
  pending_reviews: number;
  f_needs_setup: boolean;
  f_needs_review: boolean;
  f_program_ending: boolean;
  f_missing_program: boolean;
  f_payment_issue: boolean;
  /** Derived from the client's purchases: ok | pending | not_set_up | past_due | exempt. */
  payment_state: "ok" | "pending" | "not_set_up" | "past_due" | "exempt";
  f_no_payment: boolean;
  f_payment_pending: boolean;
  f_new_client: boolean;
  f_missing_nutrition: boolean;
  f_missing_cardio: boolean;
  priority: number;
  next_action: DirectoryNextAction;
  last_active_at: string | null;
  last_login_at: string | null;
  missed_workouts_count: number;
  days_inactive: number | null;
  f_missed_workouts: boolean;
  f_inactive: boolean;
  /**
   * Coaching Agreement status, decided in the database exactly as the admin Agreements roster
   * decides it. Optional so a row from a database that predates it simply shows no chip.
   */
  coaching_agreement_status?: RosterStatus | null;
  coaching_agreement_signed_at?: string | null;
  coaching_agreement_version?: string | null;
  coaching_agreement_requested_at?: string | null;
  coaching_agreement_exempt_kind?: ExemptKind | null;
  coaching_agreement_reminded_at?: string | null;
  /** Hasn't signed (or must sign again) and isn't exempt. */
  f_no_contract?: boolean;
};

export type DirectoryResult = {
  rows: DirectoryRow[];
  total: number;
  matchingTotal?: number;
  counts: DirectoryCounts;
  nutritionRows?: DirectoryRow[];
  handlingRows?: DirectoryRow[];
};

const InputSchema = z.object({
  search: z.string().optional().default(""),
  separateNutrition: z.boolean().optional().default(false),
  service: z.enum(SERVICE_FILTERS).default("all"),
  handlingView: z.enum(["active", ...HANDLING_STATUSES]).default("active"),
  // The filters picked; `match` says whether a client needs any of them or all of them.
  flags: z
    .array(z.enum(DIRECTORY_FILTER_KEYS))
    .max(DIRECTORY_FILTER_KEYS.length)
    .optional()
    .default([]),
  match: z.enum(["any", "all"]).optional().default("any"),
  coachingType: z.string().optional().default("all"),
  coachId: z.string().uuid().optional().nullable(),
  sort: z
    .enum(["attention", "recent", "name", "ending", "activity"])
    .optional()
    .default("attention"),
  page: z.number().int().min(1).optional().default(1),
  size: z.number().int().min(5).max(100).optional().default(15),
  lifecycle: z
    .enum(["active", "archived", "deactivated"])
    .optional()
    .default("active"),
});

export const listClientsDirectoryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => InputSchema.parse(input))
  .handler(async ({ data, context:actorContext }): Promise<DirectoryResult> => {
    const {coachPovReadContext}=await import("@/lib/pov/coach-pov-read-context.server");
    const {context,grant}=await coachPovReadContext(actorContext,true);
    // The grant-bound roster includes assigned clients and active handling clients.
    // Confirm a genuinely empty roster before the optional service-classification reads.
    if (grant && grant.targetRole!=="finance") {
      const { data: roster, error } = await (actorContext.supabase as any).rpc("coach_pov_roster", { _session: grant.id });
      if (error || !Array.isArray(roster)) throw new Error("Couldn't verify the coach roster.");
      if (roster.length === 0) return { rows: [], total: 0, matchingTotal: 0, counts: emptyCounts(), nutritionRows: [], handlingRows: [] };
    }
    const { db, viewOnly } = await readClientFor(context);
    if (!grant && !viewOnly) {
      const roles = await retryRead(async () => unwrap(await context.supabase.from("user_roles").select("role").eq("user_id", context.userId)));
      if (roles?.some(r => r.role === "coach") && !roles.some(r => r.role === "admin")) {
        const ids = await retryRead(async () => unwrap(await context.supabase.rpc("coached_client_ids")));
        if (Array.isArray(ids) && ids.length === 0) return { rows: [], total: 0, matchingTotal: 0, counts: emptyCounts(), nutritionRows: [], handlingRows: [] };
      }
    }
    const { handlingOverrideClientIds, loadServiceOrganizations } = await import("@/lib/client-service-organization.server");
    const { readAdditionalMemberRows } = await import("@/lib/clients-directory-members.server");
    const call = (args: Record<string, unknown>) =>
      (viewOnly || grant) ? rpcRead(db, "admin_clients_directory", args) : context.supabase.rpc("admin_clients_directory", args as any);
    // The core read: tried once more when the database is busy, and read again (never refused)
    // when a client changed between page reads.
    const read = (coachingType: string, search: string) =>
      readCompleteRoster(() => readWholeDirectory<DirectoryRow, DirectoryCounts>(async (page, size) => {
        const rpc = await retryRead(async () => unwrap<unknown>(await call({
          p_search: search || null, p_coaching_type: coachingType, p_coach_id: data.coachId ?? null,
          p_sort: data.sort, p_limit: size, p_offset: (page - 1) * size,
          p_lifecycle: data.lifecycle, p_flags: [], p_match: "any",
        })));
        const payload = (rpc ?? {}) as Partial<DirectoryResult>;
        return { rows: payload.rows ?? [], total: Number(payload.total ?? 0), counts: { ...emptyCounts(), ...payload.counts } };
      }));
    const handlingType = "Competition Handling";
    const legacyHandlingFilter = data.coachingType === handlingType;
    const coachingType = legacyHandlingFilter ? "all" : data.coachingType;
    const service = legacyHandlingFilter && data.service === "all" ? "handling" : data.service;
    const [main, handling, manual] = await Promise.all([
      read(coachingType, data.search),
      coachingType === "all" ? read(handlingType, "") : Promise.resolve([]),
      coachingType === "all" && (service === "all" || data.search.trim()) ? optionalStep("handling overrides", () => handlingOverrideClientIds(db), undefined) : Promise.resolve(undefined),
    ]);
    const existing = new Map([...handling, ...main].map((r) => [r.id, r]));
    const extraIds = manual ? new Set([...manual].filter((id) => !existing.has(id))) : undefined;
    const memberScope = coachingType === "all" && (service !== "all" || extraIds?.size)
      ? await optionalStep<Awaited<ReturnType<typeof readAdditionalMemberRows>>>(
          "member rows",
          () => readAdditionalMemberRows(context, db, viewOnly, data, new Set(existing.keys()), service !== "all", extraIds),
          { rows: [], clients: [] },
        )
      : { rows: [], clients: [] };
    const originalRows = [...existing.values(), ...memberScope.rows];
    const { fillStaffAvatars } = await import("@/lib/staff-avatar-fallback.server");
    // Photos and service grouping only decorate the rows: read together, and a failure of either
    // returns the rows without it. A service filter can't be answered without the grouping, so
    // there (and only there) a grouping that fails twice fails the request rather than read "nobody".
    const classify = () => retryRead(() => loadServiceOrganizations(db, originalRows.map((r) => r.id), [...existing.values()], memberScope.clients));
    const needsGrouping = service !== "all" || legacyHandlingFilter;
    const [identities, classified] = await Promise.all([
      optionalStep<{ avatar_url?: string | null }[]>(
        "photos",
        () => fillStaffAvatars(db, originalRows.map(r => ({ client_id: r.id, avatar_url: r.profile_picture_url }))),
        [],
      ),
      needsGrouping ? classify() : optionalStep<Awaited<ReturnType<typeof loadServiceOrganizations>>>("service grouping", classify, new Map()),
    ]);
    const rows = originalRows.map((r, i) => ({ ...r, profile_picture_url: identities[i]?.avatar_url ?? r.profile_picture_url }));
    const needle = data.search.trim().toLowerCase();
    const mainIds = new Set(main.map((r) => r.id));
    const scoped = rows.filter((r) => mainIds.has(r.id) || !needle ||
      [r.full_name, r.email, classified.get(r.id)?.handlingMeet?.meet, ...(classified.get(r.id)?.assignments.map((h) => h.meet) ?? [])]
        .some((part) => part?.toLowerCase().includes(needle)));
    return organizeDirectoryServices(scoped, classified, { ...data, service, mainIds, onlyHandling: legacyHandlingFilter });
  });
