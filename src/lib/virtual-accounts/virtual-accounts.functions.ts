/**
 * Virtual Crew accounts, admin only. Every read and write is a database function that checks the
 * caller (admin_virtual_*), run with the caller's own session. No function here can set a photo,
 * post, comment, follow or message: there is none.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { readClientFor, rpcRead } from "@/lib/permissions.server";
import { STARTER_PERSONAS } from "@/lib/virtual-accounts/personas";
import { BIO_POOL, pickBio } from "@/lib/virtual-accounts/bios";

export type VirtualAccount = {
  user_id: string;
  slug: string;
  username: string | null;
  first_name: string;
  last_name: string | null;
  bio: string | null;
  background: string | null;
  notes: string | null;
  disciplines: string[];
  active: boolean;
  likes_enabled: boolean;
  daily_like_limit: number;
  quiet_start: number;
  quiet_end: number;
  created_at: string;
  likes_24h: number;
  likes_total: number;
  followers: number;
  last_like_at: string | null;
  /** The person's gender the name was made for ('u' when the pool uses it for both), its surname's origin. */
  name_gender: "f" | "m" | "u" | null;
  name_origin: string | null;
  /** How it got its name: a starter, generated, typed by an admin, or a placeholder replaced automatically. */
  name_source: "starter" | "generated" | "admin" | "corrected" | null;
  name_set_at: string | null;
  /** What's wrong with the name now (a member who joined since goes by it, say), else null. Never fixed on its own. */
  name_problem: string | null;
  /** When it started liking (switched on by hand or by the gradual start), else null. */
  likes_started_at: string | null;
  /** Its place in the gradual start's queue (1 = next), else null. */
  rollout_position: number | null;
};

/** A generated name: never a placeholder, a member's, a famous person's or another virtual account's. */
export type SuggestedName = {
  first_name: string;
  last_name: string;
  gender: "f" | "m";
  origin: string;
  username: string;
};

export type NameCheck = {
  problem: string | null;
  username: string | null;
  gender: "f" | "m" | "u" | null;
  origin: string | null;
};

export type VirtualSettings = {
  automation_enabled: boolean;
  per_post_max: number;
  max_post_age_hours: number;
  min_post_age_minutes: number;
  include_coach_posts: boolean;
  /** The gradual start: queued accounts start one at a time. */
  rollout_enabled: boolean;
  /** At least this many days between one account starting and the next. */
  rollout_gap_days: number;
};

/** When the next queued account starts, or why it's waiting (the tick's own rule). */
export type RolloutState = {
  enabled: boolean;
  gap_days: number;
  next_user_id: string | null;
  queued: number;
  last_started_at: string | null;
  /** The gap has passed after this. */
  due_after: string | null;
  /** No automated like since the last start yet: the next one waits for real activity. */
  needs_like: boolean;
};

export const listVirtualAccountsFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ accounts: VirtualAccount[]; settings: VirtualSettings; rollout: RolloutState | null }> => {
    const { db, viewOnly } = await readClientFor(context as any);
    const call = (fn: string) => (viewOnly ? rpcRead(db, fn, {}) : (context.supabase as any).rpc(fn));
    const [a, s, r] = await Promise.all([call("admin_virtual_accounts"), call("admin_virtual_settings"), call("admin_virtual_rollout_state")]);
    if (a.error) throw new Error(a.error.message);
    if (s.error) throw new Error(s.error.message);
    return {
      accounts: (a.data ?? []) as VirtualAccount[],
      settings: s.data as VirtualSettings,
      // the rollout read is extra: an older database without it still lists the accounts
      rollout: r.error ? null : (r.data as RolloutState),
    };
  });

export const virtualActivityFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ userId: z.string().uuid().optional(), limit: z.number().int().min(1).max(200).default(50) }).parse(i ?? {}))
  .handler(async ({ data, context }) => {
    const { db } = await readClientFor(context as any);
    let q = db
      .from("virtual_account_activity")
      .select("id, user_id, action, post_id, actor_user_id, detail, created_at")
      .order("created_at", { ascending: false })
      .limit(data.limit);
    if (data.userId) q = q.eq("user_id", data.userId);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return (rows ?? []) as Array<{ id: number; user_id: string; action: string; post_id: string | null; actor_user_id: string | null; detail: any; created_at: string }>;
  });

/** Creates the starter accounts that don't exist yet (by username), words only. */
export const createStarterVirtualAccountsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const sb = context.supabase as any;
    const { data: existing, error } = await sb.rpc("admin_virtual_accounts");
    if (error) throw new Error(error.message);
    const have = new Set(((existing ?? []) as VirtualAccount[]).map((a) => a.slug));
    let made = 0;
    const skipped: string[] = [];
    for (const p of STARTER_PERSONAS) {
      if (have.has(p.slug)) continue;
      const { error: e } = await sb.rpc("admin_virtual_account_create", {
        _slug: p.slug,
        _first: p.first,
        _last: p.last,
        _bio: p.bio,
        _background: p.background,
        _disciplines: p.disciplines,
        _name_source: "starter",
      });
      if (e) skipped.push(`${p.slug}: ${e.message}`);
      else made++;
    }
    return { made, skipped };
  });

export const updateVirtualAccountFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) =>
    z
      .object({
        userId: z.string().uuid(),
        patch: z
          .object({
            first_name: z.string().min(1).max(40),
            last_name: z.string().max(40),
            bio: z.string().max(150),
            background: z.string().max(600),
            notes: z.string().max(600),
            disciplines: z.array(z.enum(["powerlifting", "bodybuilding", "strength", "glutes", "fitness"])).max(3),
            active: z.boolean(),
            likes_enabled: z.boolean(),
            daily_like_limit: z.number().int().min(0).max(20),
            quiet_start: z.number().int().min(0).max(23),
            quiet_end: z.number().int().min(0).max(23),
          })
          .partial(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any).rpc("admin_virtual_account_update", { _uid: data.userId, _patch: data.patch });
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

export const clearVirtualLikesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ userId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { data: n, error } = await (context.supabase as any).rpc("admin_virtual_account_clear_likes", { _uid: data.userId });
    if (error) throw new Error(error.message);
    return { removed: Number(n ?? 0) };
  });

export const setVirtualSettingsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) =>
    z
      .object({
        automation_enabled: z.boolean(),
        per_post_max: z.number().int().min(1).max(5),
        max_post_age_hours: z.number().int().min(6).max(96),
        min_post_age_minutes: z.number().int().min(5).max(240),
        include_coach_posts: z.boolean(),
        rollout_enabled: z.boolean(),
        rollout_gap_days: z.number().int().min(1).max(14),
      })
      .partial()
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const { data: s, error } = await (context.supabase as any).rpc("admin_virtual_settings_set", { _patch: data });
    if (error) throw new Error(error.message);
    return s as VirtualSettings;
  });

/** The gradual start's queue: these accounts, in this order; any other account not liking yet leaves it. */
export const setVirtualRolloutFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => z.object({ order: z.array(z.string().uuid()).max(100) }).parse(i))
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any).rpc("admin_virtual_rollout_set", { _order: data.order });
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

const genderSchema = z.enum(["f", "m"]).nullable().optional();

/** Fresh names from the database's one generator (for a new account, or to rename `userId`). */
export const suggestVirtualNamesFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) =>
    z.object({ count: z.number().int().min(1).max(12).default(3), gender: genderSchema, userId: z.string().uuid().nullable().optional() }).parse(i ?? {}),
  )
  .handler(async ({ data, context }): Promise<SuggestedName[]> => {
    const { data: rows, error } = await (context.supabase as any).rpc("admin_virtual_name_suggestions", {
      _count: data.count,
      _gender: data.gender ?? null,
      _uid: data.userId ?? null,
    });
    if (error) throw new Error(error.message);
    return (rows ?? []) as SuggestedName[];
  });

/** The database's check of a typed name, and a free username for it. */
export const checkVirtualNameFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) =>
    z.object({ first: z.string().max(80), last: z.string().max(80), userId: z.string().uuid().nullable().optional() }).parse(i),
  )
  .handler(async ({ data, context }): Promise<NameCheck> => {
    const { data: r, error } = await (context.supabase as any).rpc("admin_virtual_name_check", {
      _first: data.first,
      _last: data.last,
      _uid: data.userId ?? null,
    });
    if (error) throw new Error(error.message);
    return r as NameCheck;
  });

const nameInput = z.object({
  first: z.string().trim().min(1).max(40),
  last: z.string().trim().min(1).max(40),
  username: z.string().trim().toLowerCase().max(24).nullable().optional(),
  gender: z.enum(["f", "m", "u"]).nullable().optional(),
  origin: z.string().max(40).nullable().optional(),
  source: z.enum(["generated", "admin"]).default("admin"),
});

/** Rename a virtual account (checked by the database), optionally with a new username. Keeps its id and history. */
export const renameVirtualAccountFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => nameInput.extend({ userId: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { error } = await (context.supabase as any).rpc("admin_virtual_account_rename", {
      _uid: data.userId,
      _first: data.first,
      _last: data.last,
      _username: data.username ?? null,
      _gender: data.gender ?? null,
      _origin: data.origin ?? null,
      _source: data.source,
    });
    if (error) throw new Error(error.message);
    return { ok: true as const };
  });

/** Add one virtual account with a generated (or typed) name and a natural bio. Words only: no photo or media. */
export const addVirtualAccountFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => nameInput.extend({ username: z.string().trim().toLowerCase().min(3).max(24) }).parse(i))
  .handler(async ({ data, context }) => {
    const sb = context.supabase as any;
    const { data: existing } = await sb.rpc("admin_virtual_accounts");
    const bio = pickBio(((existing ?? []) as VirtualAccount[]).map((a) => a.bio), Math.floor(Math.random() * BIO_POOL.length));
    const { data: id, error } = await sb.rpc("admin_virtual_account_create", {
      _slug: data.username,
      _first: data.first,
      _last: data.last,
      _bio: bio,
      _background: null,
      _disciplines: [],
      _name_source: data.source,
      _name_gender: data.gender ?? null,
    });
    if (error) throw new Error(error.message);
    return { userId: id as string };
  });
