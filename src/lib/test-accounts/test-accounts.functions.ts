/**
 * Test accounts, admin only: create clients, members, coaches, team owners and
 * whole test teams, convert the AI-created virtual accounts, archive. Logins
 * are made through the Auth admin API (a random password nobody sees, an
 * address that takes no mail); everything else goes through the admin-checked
 * database functions with the admin's own login.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { spread, testEmail, type TestKind } from "@/lib/test-accounts/test-accounts";

async function assertAdmin(sb: any, userId: string) {
  const { data } = await sb.rpc("has_role", { _user_id: userId, _role: "admin" });
  if (data !== true) throw new Error("Admin only");
}

async function admin() {
  return (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
}

/** A natural name (the virtual-name generator) and a login for it. */
async function newLogin(name?: string | null): Promise<{ userId: string; fullName: string }> {
  const db = await admin();
  let first = "";
  let last = "";
  if (name?.trim()) {
    [first, ...last] = name.trim().split(/\s+/) as any;
    last = (last as unknown as string[]).join(" ");
  } else {
    const { data } = await db.rpc("virtual_name_generate", { _count: 1, _gender: null, _exclude: null });
    const row = Array.isArray(data) ? data[0] : null;
    first = row?.first_name ?? "Test";
    last = row?.last_name ?? "Account";
  }
  const fullName = `${first} ${last}`.trim();
  const { randomBytes } = await import("node:crypto");
  const email = testEmail(first, last, randomBytes(3).toString("hex"));
  const { data: created, error } = await db.auth.admin.createUser({
    email,
    email_confirm: true,
    password: randomBytes(32).toString("base64url"),
    user_metadata: { full_name: fullName },
  });
  if (error || !created?.user) throw new Error(error?.message ?? "Couldn't create the login.");
  return { userId: created.user.id, fullName };
}

async function newCoach(sb: any, userId: string, fullName: string, orgId: string | null): Promise<string> {
  const db = await admin();
  const { data: u } = await db.auth.admin.getUserById(userId);
  const row: Record<string, unknown> = { user_id: userId, full_name: fullName, email: u?.user?.email ?? null, status: "Active", onboarded_at: null };
  if (orgId) row.org_id = orgId;
  const { data, error } = await sb.from("coaches").insert(row).select("id").single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

async function setup(sb: any, userId: string, kind: TestKind, coachId?: string | null, orgId?: string | null) {
  const { error } = await sb.rpc("admin_test_account_setup", { _uid: userId, _kind: kind, _coach: coachId ?? null, _org: orgId ?? null });
  if (error) throw new Error(error.message);
}

/** One test account of a kind. A team owner gets their own test business; a coach joins one (or JF Effect's test setup). */
async function createOne(sb: any, input: { kind: TestKind; name?: string | null; coachId?: string | null; businessId?: string | null; businessName?: string | null }) {
  const { userId, fullName } = await newLogin(input.name);
  let orgId = input.businessId ?? null;
  if (input.kind === "team_owner") {
    const { data, error } = await sb.rpc("admin_business_create", { _name: input.businessName || `${fullName.split(" ")[0]}'s Coaching`, _owner: userId, _is_test: true });
    if (error) throw new Error(error.message);
    orgId = data as string;
  }
  let coachId: string | null = null;
  if (input.kind === "coach" || input.kind === "team_owner") {
    if (!orgId) throw new Error("Pick the test business this coach joins.");
    coachId = await newCoach(sb, userId, fullName, orgId);
  }
  await setup(sb, userId, input.kind, input.kind === "client" ? input.coachId : null, orgId);
  return { userId, coachId, orgId, fullName };
}

export const listTestAccountsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const sb = (context as any).supabase;
    await assertAdmin(sb, (context as any).userId);
    const [{ data: rows, error }, { data: unconverted }, { data: coaches }, { data: orgs }] = await Promise.all([
      sb.rpc("admin_test_accounts"),
      sb.from("virtual_accounts").select("user_id").is("converted_at", null),
      sb.from("coaches").select("id, full_name, user_id, org_id").eq("status", "Active"),
      sb.from("organizations").select("id, name, is_test").eq("is_test", true),
    ]);
    if (error) throw new Error(error.message);
    const testUsers = new Set((rows ?? []).map((r: any) => r.user_id));
    return {
      accounts: (rows ?? []) as Array<{ user_id: string; name: string; email: string; kind: TestKind; origin: "ai" | "admin"; business: string | null; coach: string | null; client_id: string | null; created_at: string; seeded_at: string | null; archived_at: string | null; last_operated: string | null }>,
      unconvertedVirtual: (unconverted ?? []).length,
      testCoaches: (coaches ?? []).filter((c: any) => testUsers.has(c.user_id)).map((c: any) => ({ id: c.id as string, name: c.full_name as string, orgId: c.org_id as string })),
      testBusinesses: (orgs ?? []).map((o: any) => ({ id: o.id as string, name: o.name as string })),
    };
  });

export const createTestAccountFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({
      kind: z.enum(["client", "member", "coach", "team_owner"]),
      name: z.string().trim().max(80).optional(),
      coachId: z.string().uuid().optional(),
      businessId: z.string().uuid().optional(),
    }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const sb = (context as any).supabase;
    await assertAdmin(sb, (context as any).userId);
    if (data.kind === "client" && !data.coachId) throw new Error("Pick a test coach for this client.");
    if (data.kind === "coach" && !data.businessId) throw new Error("Pick the test business this coach joins.");
    return createOne(sb, data);
  });

/** A whole test team: an owner (with their test business), coaches, and clients spread across them. */
export const createTestTeamFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ name: z.string().trim().min(2).max(80), coaches: z.number().int().min(0).max(5), clients: z.number().int().min(0).max(20) }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = (context as any).supabase;
    await assertAdmin(sb, (context as any).userId);
    const owner = await createOne(sb, { kind: "team_owner", businessName: data.name });
    const coachIds = [owner.coachId!];
    for (let i = 0; i < data.coaches; i++) coachIds.push((await createOne(sb, { kind: "coach", businessId: owner.orgId })).coachId!);
    for (const coachId of spread(data.clients, coachIds)) await createOne(sb, { kind: "client", coachId });
    return { orgId: owner.orgId, coaches: coachIds.length, clients: data.clients };
  });

/** Turn the AI-created virtual accounts into test accounts (half members, half a test coach's clients). */
export const convertVirtualAccountsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const sb = (context as any).supabase;
    await assertAdmin(sb, (context as any).userId);
    // a test coach in a test business for the converted clients
    const team = await createOne(sb, { kind: "team_owner", businessName: "Test Coaching Co" });
    const { data, error } = await sb.rpc("admin_test_accounts_convert_virtual", { _coach: team.coachId });
    if (error) throw new Error(error.message);
    return { converted: (data as any)?.converted ?? 0, coach: team.fullName };
  });

export const archiveTestAccountFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ userId: z.string().uuid(), archive: z.boolean() }).parse(d))
  .handler(async ({ data, context }) => {
    const sb = (context as any).supabase;
    await assertAdmin(sb, (context as any).userId);
    const { error } = await sb.rpc("admin_test_account_archive", { _uid: data.userId, _archive: data.archive });
    if (error) throw new Error(error.message);
    return { ok: true };
  });
