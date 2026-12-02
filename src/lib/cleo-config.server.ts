/**
 * Cleo's Control Center on the server: the business's settings for every
 * Cleo (cleo_config, every version kept), the long-term memory
 * (cleo_memories), and the admin check every write goes through.
 *
 * Reads and writes use the service role, always after `assertCleoAdmin` (the
 * caller's own login asks has_role, so a two-step sign-in is required like
 * every staff rule) or inside a Cleo card that already checked its requester.
 *
 * Server only.
 */
import { CLEO_ACTION_INFO, CLEO_ACTION_KINDS, isCleoActionKind } from "@/lib/cleo-actions";
import { RUN_NOW_KINDS } from "@/lib/cleo-action-meta";
import { DEFAULT_CLEO_CONFIG, describeConfigChanges, normalizeCleoConfig, sanitizeKinds, type CleoConfig, type CleoMemoryLine } from "@/lib/cleo-config";

async function service(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

const missingTable = (e: any) => e?.code === "42P01" || e?.code === "PGRST205" || /does not exist|could not find the table/i.test(String(e?.message ?? ""));

export const NOT_MIGRATED = "Cleo's Control Center needs today's database update. Until it runs, Cleo uses the recommended settings.";

/** The caller is an admin (their own login asks, so RLS's two-step rule applies). */
export async function assertCleoAdmin(ctx: { supabase: any; userId: string }): Promise<void> {
  const { data, error } = await ctx.supabase.rpc("has_role", { _user_id: ctx.userId, _role: "admin" });
  if (error) throw new Error(`Couldn't check your role: ${error.message}`);
  if (data !== true) throw new Error("Only an admin can manage Cleo's settings.");
}

export const kindTitle = (k: string) => (isCleoActionKind(k) ? CLEO_ACTION_INFO[k].title : k);

export function cleanConfig(raw: unknown): CleoConfig {
  return sanitizeKinds(normalizeCleoConfig(raw), CLEO_ACTION_KINDS, RUN_NOW_KINDS);
}

export type StoredConfig = { config: CleoConfig; version: number; updatedAt: string | null; updatedBy: string | null; migrated: boolean };

let cache: { at: number; value: StoredConfig } | null = null;
/** The last settings this instance read or saved, kept past the cache's life: what gating falls back to when a read fails. */
let lastGood: CleoConfig | null = null;
let lastGoodAt = 0;
/** Older than this, a fallback could be from before the admin switched something off on another server: refused instead. */
const LAST_GOOD_MAX_MS = 10 * 60_000;
const CACHE_MS = 30_000;

export function clearCleoConfigCache(opts: { all?: boolean } = {}) {
  cache = null;
  if (opts.all) {
    lastGood = null;
    lastGoodAt = 0;
  }
}

/** The settings now (cached for half a minute per server instance; a save clears it). */
export async function loadCleoConfig(opts: { fresh?: boolean } = {}): Promise<StoredConfig> {
  if (!opts.fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  const admin = await service();
  const { data, error } = await admin.from("cleo_config").select("config, version, updated_at, updated_by").eq("id", "main").maybeSingle();
  if (error && !missingTable(error)) throw new Error(error.message);
  const value: StoredConfig = data
    ? { config: cleanConfig(data.config), version: Number(data.version ?? 0), updatedAt: data.updated_at ?? null, updatedBy: data.updated_by ?? null, migrated: true }
    : { config: DEFAULT_CLEO_CONFIG, version: 0, updatedAt: null, updatedBy: null, migrated: !error };
  cache = { at: Date.now(), value };
  lastGood = value.config;
  lastGoodAt = Date.now();
  return value;
}

/** Never fails an answer: the recommended settings when the row can't be read. */
export async function cleoConfigOrDefault(): Promise<CleoConfig> {
  try {
    return (await loadCleoConfig()).config;
  } catch {
    return DEFAULT_CLEO_CONFIG;
  }
}

export const SETTINGS_UNREADABLE = "Couldn't read Cleo's settings just now, so nothing is set up or run. Try again in a moment.";

/**
 * The settings a card is gated by, failing closed. When the row can't be read
 * (anything but "not migrated yet"): the last settings this instance read,
 * with nothing running without a tap; with none, `ok: false`, and the caller
 * sets up and runs nothing (a switched-off capability is never let through by
 * an error). `fresh` for the moment a card is confirmed, approved or about to
 * run without a tap.
 */
export async function cleoGate(opts: { fresh?: boolean } = {}): Promise<{ config: CleoConfig; ok: boolean }> {
  try {
    return { config: (await loadCleoConfig(opts)).config, ok: true };
  } catch (e) {
    console.warn("[cleo] reading the Control Center failed; falling back to the last settings read, every card waits for a tap", e);
    const restrictive = (c: CleoConfig): CleoConfig => ({ ...c, approvals: { runRoutineNow: false, alwaysConfirm: [] } });
    const recent = lastGood && Date.now() - lastGoodAt < LAST_GOOD_MAX_MS;
    return recent ? { config: restrictive(lastGood!), ok: true } : { config: restrictive(DEFAULT_CLEO_CONFIG), ok: false };
  }
}

/** The gate's settings, refusing outright when they can't be known. */
export async function cleoConfigForGating(opts: { fresh?: boolean } = {}): Promise<CleoConfig> {
  const g = await cleoGate(opts);
  if (!g.ok) throw new Error(SETTINGS_UNREADABLE);
  return g.config;
}

export type SaveInput = {
  next: unknown;
  by: string;
  source: "admin" | "cleo" | "reset" | "restore";
  note?: string | null;
  actionId?: string | null;
  restoredFrom?: number | null;
  /** The version the screen read; another save in between refuses this one. */
  expected?: number | null;
};

/** Saves a new version. Returns it and what changed in words (nothing changed: no new version). */
export async function saveCleoConfig(input: SaveInput): Promise<{ version: number; changes: string[]; previousVersion: number; config: CleoConfig }> {
  const cur = await loadCleoConfig({ fresh: true });
  if (!cur.migrated) throw new Error(NOT_MIGRATED);
  const next = cleanConfig(input.next);
  const changes = describeConfigChanges(cur.config, next, kindTitle);
  if (!changes.length) return { version: cur.version, changes, previousVersion: cur.version, config: cur.config };
  const admin = await service();
  const { data, error } = await admin.rpc("cleo_config_save", {
    _config: next,
    _changes: changes,
    _note: input.note ?? null,
    _source: input.source,
    _by: input.by,
    _action: input.actionId ?? null,
    _restored_from: input.restoredFrom ?? null,
    _expected: input.expected ?? null,
  });
  clearCleoConfigCache();
  if (!error) {
    // what was just saved is the newest known, never the settings from before it
    lastGood = next;
    lastGoodAt = Date.now();
  }
  if (error) {
    if (/stale/i.test(String(error.message))) throw new Error("These settings changed since you opened them. Reload to see the latest, then save again.");
    throw new Error(error.message);
  }
  return { version: Number(data), changes, previousVersion: cur.version, config: next };
}

export async function listConfigVersions(limit = 50) {
  const admin = await service();
  const { data, error } = await admin
    .from("cleo_config_versions")
    .select("id, version, changes, note, source, changed_by, cleo_action_id, restored_from, created_at")
    .order("version", { ascending: false })
    .limit(limit);
  if (error) {
    if (missingTable(error)) return [];
    throw new Error(error.message);
  }
  return (data ?? []) as Array<{ id: string; version: number; changes: string[]; note: string | null; source: string; changed_by: string | null; cleo_action_id: string | null; restored_from: number | null; created_at: string }>;
}

/** Restores an earlier version as a new one (history only grows). */
export async function restoreConfigVersion(input: { version: number; by: string; expected?: number | null; note?: string | null }) {
  const admin = await service();
  if (input.version === 0) {
    return saveCleoConfig({ next: DEFAULT_CLEO_CONFIG, by: input.by, source: "restore", restoredFrom: 0, expected: input.expected, note: input.note ?? "Back to the recommended settings" });
  }
  const { data, error } = await admin.from("cleo_config_versions").select("config, version").eq("version", input.version).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error(`There's no version ${input.version}.`);
  return saveCleoConfig({ next: data.config, by: input.by, source: "restore", restoredFrom: input.version, expected: input.expected, note: input.note ?? `Restored version ${input.version}` });
}

// ---------------------------------------------------------------------------
// Long-term memory

export type CleoMemory = { id: string; body: string; kind: string; status: string; source: string; created_by: string | null; created_at: string; updated_at: string; archived_at: string | null };

export async function listMemories(status: "active" | "archived" | "all" = "all", limit = 200): Promise<CleoMemory[]> {
  const admin = await service();
  let q = admin.from("cleo_memories").select("id, body, kind, status, source, created_by, created_at, updated_at, archived_at").order("created_at", { ascending: false }).limit(limit);
  if (status !== "all") q = q.eq("status", status);
  const { data, error } = await q;
  if (error) {
    if (missingTable(error)) return [];
    throw new Error(error.message);
  }
  return (data ?? []) as CleoMemory[];
}

/** What an admin's Cleo reads: the newest active memories, at most 40. */
export async function memoriesForPrompt(): Promise<CleoMemoryLine[]> {
  try {
    const rows = await listMemories("active", 40);
    return rows.map((m) => ({ id: m.id, body: m.body, kind: m.kind, created_at: m.created_at }));
  } catch {
    return [];
  }
}

export async function addMemory(input: { body: string; kind: string; source: "admin" | "cleo"; by: string; actionId?: string | null }): Promise<CleoMemory> {
  const admin = await service();
  const body = input.body.trim();
  // The same memory twice is one: an active one with the same words comes back.
  const { data: dupe } = await admin.from("cleo_memories").select("*").eq("status", "active").eq("body", body).limit(1);
  if (dupe?.[0]) return dupe[0] as CleoMemory;
  const { data, error } = await admin
    .from("cleo_memories")
    .insert({ body, kind: input.kind, status: "active", source: input.source, created_by: input.by, cleo_action_id: input.actionId ?? null })
    .select("*")
    .single();
  if (error) throw new Error(missingTable(error) ? NOT_MIGRATED : error.message);
  return data as CleoMemory;
}

export async function updateMemory(id: string, patch: { body?: string; kind?: string }): Promise<void> {
  const admin = await service();
  const { data, error } = await admin
    .from("cleo_memories")
    .update({ ...(patch.body !== undefined ? { body: patch.body.trim() } : {}), ...(patch.kind ? { kind: patch.kind } : {}), updated_at: new Date().toISOString() })
    .eq("id", id)
    .select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("That memory is gone.");
}

export async function setMemoryStatus(id: string, status: "active" | "archived", by: string): Promise<void> {
  const admin = await service();
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from("cleo_memories")
    .update(status === "archived" ? { status, archived_at: now, archived_by: by, updated_at: now } : { status, archived_at: null, archived_by: null, updated_at: now })
    .eq("id", id)
    .select("id");
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error("That memory is gone.");
}
