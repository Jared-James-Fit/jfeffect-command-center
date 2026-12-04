import type { DirectoryRow } from "@/lib/clients-directory.functions";
import { billingOf, buildEntitlements, type Entitlements } from "@/lib/entitlements/entitlements";
import { SALE_COLUMNS, winnipegToday } from "@/lib/entitlements/entitlements.server";
import {
  classifyServices,
  isCurrentHandling,
  type HandlingArrangement,
  type OrganizationFacts,
  type OrganizationSettings,
} from "./client-service-organization";
import { organizationEvents, type SettingsEvent } from "./client-service-settings.server";
import { handlingMeetFromCompetitions, type UpcomingHandlingMeet } from "./clients-directory-services";
import type { HandlingStatus } from "@/lib/competition/handling";

type Db = any;
export type OrganizationClient = OrganizationFacts["client"] & {
  id: string;
  full_name: string | null;
  email: string | null;
  profile_picture_url: string | null;
  timezone: string | null;
  assigned_coach_id: string | null;
  account_status: string | null;
  created_at: string;
  updated_at: string;
  last_active_at: string | null;
  last_signed_in_at: string | null;
};
export const ORGANIZATION_CLIENT_COLUMNS =
  "id, full_name, email, profile_picture_url, service_tier, status, archived, payment_status, timezone, user_id, coaching_type, coaching_package, billing_source, start_date, package_tracking_enabled, sessions_purchased, sessions_used, assigned_coach_id, account_status, created_at, updated_at, last_active_at, last_signed_in_at";

export type HandlingDirectoryItem = {
  status: HandlingStatus | null;
  meet: string | null;
  date: string | null;
  active: boolean;
};
type HandlingRow = Omit<HandlingArrangement, "competition_status"> & {
  id: string;
  client_id: string;
  sale_id: string | null;
  competitions: { name: string; meet_date: string; status: string } | null;
};
type Scoped<T> = T & { client_id: string };
type Member = NonNullable<OrganizationFacts["member"]> & {
  id: string;
  user_id: string | null;
  email: string | null;
};
export type DirectoryServiceClassification = ReturnType<typeof classifyServices> & {
  client: OrganizationClient;
  label: string;
  assignments: HandlingDirectoryItem[];
  handlingMeet?: HandlingDirectoryItem;
  revision: string | null;
  billing: Entitlements["billing"];
};

export async function readOrganizationRows<T>(make: () => any, order = "id"): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await make()
      .order(order)
      .range(offset, offset + 499);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 500) return rows;
  }
}

async function batch<T>(ids: string[], make: (ids: string[]) => any, order = "id"): Promise<T[]> {
  const rows: T[] = [];
  for (let start = 0; start < ids.length; start += 125) {
    const part = ids.slice(start, start + 125);
    rows.push(...(await readOrganizationRows<T>(() => make(part), order)));
  }
  return rows;
}

function ifLegacyOrganizationTableMissing(error: { code?: string }) {
  if (["42P01", "PGRST205"].includes(error?.code ?? "")) return [];
  throw error;
}

/** Candidate IDs only. The latest override and effective service still decide placement. */
export async function handlingOverrideClientIds(db: Db) {
  const included = { overrides: { handling: true } };
  const [events, legacy] = await Promise.all([
    readOrganizationRows<{ client_id: string }>(() => organizationEvents(db)
      .select("client_id").contains("details", { settings: included })),
    readOrganizationRows<{ client_id: string }>(() => db.from("client_service_organization")
      .select("client_id").contains("settings", included), "client_id")
      .catch(ifLegacyOrganizationTableMissing),
  ]);
  return new Set([...events, ...legacy].map((r) => r.client_id));
}

function group<T>(rows: T[], key: (r: T) => string | null) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    if (id) {
      const previous = map.get(id);
      if (previous) previous.push(row);
      else map.set(id, [row]);
    }
  }
  return map;
}

/** All caller-visible clients have already been scoped by the existing directory or profile permission check. */
export async function loadServiceOrganizations(
  db: Db,
  ids: string[],
  directoryRows: DirectoryRow[] = [],
  knownClients: OrganizationClient[] = [],
): Promise<Map<string, DirectoryServiceClassification>> {
  if (!ids.length) return new Map();
  const clientIds = [...new Set(ids)];
  const now = new Date().toISOString();
  const known = new Set(knownClients.map((c) => c.id));
  const agreementByClient = new Map(
    directoryRows.map((r) => [
      r.id,
      r.coaching_agreement_exempt_kind === "offline_signed"
        ? "offline_signed"
        : (r.coaching_agreement_status ?? null),
    ]),
  );
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const [
    clients,
    sales,
    packages,
    sessions,
    handling,
    access,
    complimentary,
    settingsEvents,
    priorOverrides,
    agreements,
    preps,
  ] = await Promise.all([
    batch<OrganizationClient>(
      clientIds.filter((id) => !known.has(id)),
      (p) => db.from("clients").select(ORGANIZATION_CLIENT_COLUMNS).in("id", p),
    ),
    batch<Scoped<OrganizationFacts["sales"][number]>>(clientIds, (p) =>
      db
        .from("purchase_records")
        .select(
          `client_id, ${SALE_COLUMNS}, service_start_date, session_fulfillment, sessions_used`,
        )
        .in("client_id", p)
        .is("archived_at", null),
    ),
    batch<Scoped<NonNullable<OrganizationFacts["enrollment"]> & { status: "active" | "ended" }>>(
      clientIds,
      (p) =>
        db
          .from("coaching_package_enrollments")
          .select(
            "id, client_id, sale_id, status, starts_on, ends_on, contracted_price_cents, package:coaching_packages(slug, name, kind, features, included_calls, price_cents)",
          )
          .in("client_id", p),
    ),
    batch<{ client_id: string }>(clientIds, (p) =>
      db
        .from("pt_sessions")
        .select("id, client_id")
        .in("client_id", p)
        .eq("status", "Scheduled")
        .gte("starts_at", now)
        .or("session_type.eq.Personal Training Session,session_type.eq.Semi-Private Session"),
    ),
    batch<HandlingRow>(clientIds, (p) =>
      db
        .from("competition_handling")
        .select(
          "id, client_id, sale_id, status, cancelled_at, completed_at, access_starts_on, access_ends_on, competitions(name, meet_date, status)",
        )
        .in("client_id", p),
    ),
    batch<Scoped<OrganizationFacts["access"][number]>>(clientIds, (p) =>
      db
        .from("client_access_entitlements")
        .select(
          "id, client_id, access_source, access_tier, billing_source, status, effective_start, effective_end",
        )
        .in("client_id", p),
    ),
    batch<Scoped<NonNullable<OrganizationFacts["override"]>>>(clientIds, (p) =>
      db
        .from("client_access_overrides")
        .select("id, client_id, mode, reason, ends_on, created_at")
        .in("client_id", p)
        .is("revoked_at", null),
    ),
    batch<SettingsEvent>(clientIds, (p) => organizationEvents(db).in("client_id", p)),
    batch<Scoped<{ settings: OrganizationSettings }>>(
      clientIds,
      (p) =>
        db.from("client_service_organization").select("client_id, settings").in("client_id", p),
      "client_id",
    ).catch(ifLegacyOrganizationTableMissing),
    batch<Scoped<{ status: string; exempt_kind: string | null }>>(
      clientIds.filter((id) => !agreementByClient.has(id)),
      (p) =>
        supabaseAdmin
          .from("coaching_agreement_client_status")
          .select("client_id, status, exempt_kind")
          .in("client_id", p),
      "client_id",
    ),
    batch<Scoped<OrganizationFacts["prep"][number]>>(clientIds, (p) =>
      db
        .from("pl_preps")
        .select("id, client_id, status, start_date, end_date, event_date")
        .in("client_id", p)
        .eq("archived", false)
        .eq("goal_type", "competition")
        .ilike("status", "active"),
    ),
  ]);
  const allClients = [...knownClients, ...clients];
  // Membership reads in the existing entitlement loader are unavailable to coaches under member RLS.
  // The IDs below come exclusively from the already-scoped client records.
  const memberFields =
    "id, user_id, email, account_type, status, subscription_status, access_start_date, access_end_date, current_period_end, grace_period_ends_at, cancel_at, in_grace, manual_access_override, manual_access_disabled";
  const memberRows = () =>
    supabaseAdmin.from("app_members").select(memberFields).eq("is_admin_sandbox", false);
  const [linkedMembers, invitedMembers] = await Promise.all([
    batch<Member>([...new Set(allClients.flatMap((c) => (c.user_id ? [c.user_id] : [])))], (p) =>
      memberRows().in("user_id", p),
    ),
    batch<Member>(
      [
        ...new Set(
          allClients.flatMap((c) => (!c.user_id && c.email ? [c.email.toLowerCase()] : [])),
        ),
      ],
      (p) => memberRows().is("user_id", null).in("email", p).eq("account_type", "jf_member"),
    ),
  ]);
  const memberByUser = group(linkedMembers, (m) => m.user_id);
  const memberByEmail = group(invitedMembers, (m) => m.email?.toLowerCase() ?? null);
  const premium = new Set(
    (
      await batch<{ member_id: string }>(
        [...linkedMembers, ...invitedMembers].map((m) => m.id),
        (p) =>
          supabaseAdmin
            .from("member_access")
            .select("id, member_id")
            .in("member_id", p)
            .eq("access_level_key", "jf_premium")
            .eq("active", true)
            .or(`expires_at.is.null,expires_at.gt.${now}`),
      )
    ).map((r) => r.member_id),
  );

  const byClient = <T extends { client_id: string }>(rows: T[]) => group(rows, (r) => r.client_id);
  const salesByClient = byClient(sales);
  const prepByClient = byClient(preps);
  const packageByClient = byClient(packages);
  const handlingByClient = byClient(handling);
  const accessByClient = byClient(access);
  const compByClient = byClient(complimentary);
  const settingsByClient = byClient(settingsEvents);
  const priorOverridesByClient = byClient(priorOverrides);
  const sessionClients = new Set(sessions.map((s) => s.client_id));
  for (const a of agreements)
    agreementByClient.set(
      a.client_id,
      a.exempt_kind === "offline_signed" ? "offline_signed" : a.status,
    );
  const records = new Map<string, DirectoryServiceClassification>(
    allClients.map((client) => {
      const today = winnipegToday(client.timezone ?? undefined);
      const rows = handlingByClient.get(client.id) ?? [];
      const handling = rows.map((h) => ({
        ...h,
        competition_status: h.competitions?.status ?? null,
      }));
      const members = client.user_id
        ? memberByUser.get(client.user_id)
        : memberByEmail.get(client.email?.toLowerCase() ?? "");
      const member = members?.find((m) => m.account_type === "jf_member") ?? members?.[0] ?? null;
      const handlingSales = new Set(
        handling.filter((h) => isCurrentHandling(h, today)).map((h) => h.sale_id),
      );
      const enrollments = packageByClient.get(client.id) ?? [];
      const facts: OrganizationFacts = {
        today,
        now,
        client,
        enrollment: enrollments.find((row) => row.status === "active") ?? null,
        endedPackages: enrollments.flatMap((row) =>
          row.status === "ended" && row.package ? [row.package] : [],
        ),
        sales: (salesByClient.get(client.id) ?? []).map((s) =>
          handlingSales.has(s.id) ? { ...s, handlingSale: true } : s,
        ),
        prep: prepByClient.get(client.id) ?? [],
        bookedTraining: sessionClients.has(client.id),
        handling,
        access: accessByClient.get(client.id) ?? [],
        agreement: agreementByClient.get(client.id) ?? null,
        override: compByClient.get(client.id)?.[0] ?? null,
        member,
        premium: !!member && premium.has(member.id),
      };
      const saved = settingsByClient.get(client.id)?.[0];
      const classified = classifyServices(
        facts,
        saved?.details.settings ?? priorOverridesByClient.get(client.id)?.[0]?.settings,
      );
      const ent = buildEntitlements({
        ...facts,
        futureSessions: Number(facts.bookedTraining),
        handling: [],
        enrollment: classified.package,
        sales: classified.currentSales,
      });
      const assignments = handling.map((h) => ({
        status: (h.cancelled_at || h.competition_status === "cancelled"
          ? "cancelled"
          : h.completed_at || h.competition_status === "completed"
            ? "completed"
            : (h.status ?? "invited")) as HandlingStatus,
        meet: h.competitions?.name ?? null,
        date: h.competitions?.meet_date ?? null,
        active: isCurrentHandling(h, today),
      }));
      const label = ent.serviceLabel;
      return [
        client.id,
        {
          ...classified,
          client,
          label,
          assignments,
          revision: saved?.id ?? null,
          billing: billingOf(facts.sales, ent.grants, today),
        },
      ];
    }),
  );
  const needsMeet = [...records.values()].filter((r) =>
    r.organization.services.includes("handling") &&
    !r.assignments.some((h) => h.active && h.meet && h.date));
  if (needsMeet.length) {
    const meets = await batch<Scoped<UpcomingHandlingMeet>>(needsMeet.map((r) => r.client.id), (p) =>
      db.from("competitions")
        .select("id, client_id, name, meet_date, is_primary, prep:pl_preps!competitions_prep_id_fkey(status, archived, start_date, end_date)")
        .in("client_id", p)
        .eq("status", "upcoming")
        .eq("internal_test", false)
        .order("meet_date"));
    const byAthlete = byClient(meets);
    for (const r of needsMeet) {
      r.handlingMeet = handlingMeetFromCompetitions(
        byAthlete.get(r.client.id) ?? [], winnipegToday(r.client.timezone ?? undefined),
      );
    }
  }
  return records;
}
