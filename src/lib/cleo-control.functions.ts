/**
 * Cleo's Control Center (Admin → Settings → Cleo): the server functions behind
 * the page, the card Undo, "Run all" and the empty chat's "Worth a look".
 *
 * Settings, versions, memories and the activity log are the admin's: each
 * function asks has_role with the caller's own login first (two-step sign-in
 * required, like every staff rule) and only then reads or writes with the
 * service role (cleo-config.server.ts). Undo, Run all and the briefing are for
 * whoever has Cleo, each acting only as the person who asked.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

type Ctx = { supabase: any; userId: string };
const ctxOf = (context: unknown) => context as Ctx;

async function adminCtx(context: unknown): Promise<Ctx> {
  const ctx = ctxOf(context);
  const { assertCleoAdmin } = await import("@/lib/cleo-config.server");
  await assertCleoAdmin(ctx);
  return ctx;
}

async function service(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

/** What Cleo cost: this month and the last 30 days (ai_call_log, task "assistant"). */
async function cleoUsage() {
  const admin = await service();
  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const from = monthStart.toISOString() < since30 ? monthStart.toISOString() : since30;
  const { data, error } = await admin.from("ai_call_log").select("at, ok, cost_usd, ms, model, failure, error").eq("task", "assistant").gte("at", from).order("at", { ascending: false }).limit(5000);
  if (error) return null;
  const rows = (data ?? []) as Array<{ at: string; ok: boolean; cost_usd: number | null; ms: number | null; model: string; failure: string | null; error: string | null }>;
  const sum = (list: typeof rows) => ({
    calls: list.length,
    failed: list.filter((r) => !r.ok).length,
    costUsd: Math.round(list.reduce((n, r) => n + Number(r.cost_usd ?? 0), 0) * 100) / 100,
    medianMs: (() => {
      const ms = list.filter((r) => r.ok && r.ms).map((r) => Number(r.ms)).sort((a, b) => a - b);
      return ms.length ? ms[Math.floor(ms.length / 2)] : null;
    })(),
  });
  const month = rows.filter((r) => r.at >= monthStart.toISOString());
  const last30 = rows.filter((r) => r.at >= since30);
  const byModel = new Map<string, number>();
  for (const r of last30) byModel.set(r.model, (byModel.get(r.model) ?? 0) + 1);
  return {
    month: sum(month),
    last30: sum(last30),
    models: [...byModel.entries()].map(([model, calls]) => ({ model, calls })).sort((a, b) => b.calls - a.calls),
    recentErrors: rows.filter((r) => !r.ok).slice(0, 8).map((r) => ({ at: r.at, model: r.model, failure: r.failure, error: (r.error ?? "").slice(0, 200) })),
  };
}

/** Everything the Control Center shows. Admin only. */
export const getCleoControlFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ctx = await adminCtx(context);
    const m = await import("@/lib/cleo-config.server");
    const { DEFAULT_CLEO_CONFIG, CLEO_MODELS } = await import("@/lib/cleo-config");
    const { capabilityList } = await import("@/lib/cleo-action-meta");
    const { resolveRoute } = await import("@/lib/ai/routing");
    const [stored, versions, memories, usage, persona] = await Promise.all([
      m.loadCleoConfig({ fresh: true }),
      m.listConfigVersions(60),
      m.listMemories("all", 300),
      cleoUsage().catch(() => null),
      ctx.supabase.from("summer_profiles").select("tone, instructions").eq("user_id", ctx.userId).maybeSingle().then((r: any) => r.data ?? null),
    ]);
    const ids = [...new Set([stored.updatedBy, ...versions.map((v) => v.changed_by), ...memories.map((x) => x.created_by)].filter(Boolean) as string[])];
    const names = new Map<string, string>();
    if (ids.length) {
      const { data } = await (await service()).from("profiles").select("id, full_name").in("id", ids);
      for (const p of (data ?? []) as any[]) names.set(p.id, String(p.full_name ?? "").trim() || "Someone");
    }
    const nameOf = (id: string | null) => (id ? names.get(id) ?? "Someone" : null);
    return {
      migrated: stored.migrated,
      config: stored.config,
      version: stored.version,
      updatedAt: stored.updatedAt,
      updatedBy: nameOf(stored.updatedBy),
      defaults: DEFAULT_CLEO_CONFIG,
      capabilities: capabilityList(),
      versions: versions.map((v) => ({ ...v, changedByName: nameOf(v.changed_by) })),
      memories: memories.map((x) => ({ ...x, createdByName: nameOf(x.created_by) })),
      models: CLEO_MODELS,
      fallbacks: resolveRoute("assistant", null, { openaiOnly: true }).models,
      usage,
      persona: { tone: persona?.tone ?? null, instructions: persona?.instructions ?? null },
    };
  });

/** Save the whole config as a new version. `expected`: the version the screen read. */
export const saveCleoConfigFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ config: z.unknown(), expected: z.number().int().min(0), note: z.string().trim().max(300).optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const ctx = await adminCtx(context);
    const { saveCleoConfig } = await import("@/lib/cleo-config.server");
    const { cleoConfigSchema } = await import("@/lib/cleo-config");
    const parsed = cleoConfigSchema.safeParse(data.config);
    if (!parsed.success) throw new Error(`That doesn't read as Cleo settings: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    return saveCleoConfig({ next: parsed.data, by: ctx.userId, source: "admin", note: data.note ?? null, expected: data.expected });
  });

/** One section (or everything) back to the recommended settings, as a new version. */
export const resetCleoConfigFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ section: z.string().max(32), expected: z.number().int().min(0) }).parse(d))
  .handler(async ({ data, context }) => {
    const ctx = await adminCtx(context);
    const { loadCleoConfig, saveCleoConfig } = await import("@/lib/cleo-config.server");
    const { DEFAULT_CLEO_CONFIG, resetSection, CLEO_SECTIONS } = await import("@/lib/cleo-config");
    const cur = await loadCleoConfig({ fresh: true });
    if (data.section === "all") return saveCleoConfig({ next: DEFAULT_CLEO_CONFIG, by: ctx.userId, source: "reset", note: "Everything back to the recommended settings", expected: data.expected });
    const sec = CLEO_SECTIONS.find((x) => x.id === data.section && x.resettable);
    if (!sec) throw new Error("That section can't be reset.");
    return saveCleoConfig({ next: resetSection(cur.config, sec.id), by: ctx.userId, source: "reset", note: `${sec.title} back to the recommended settings`, expected: data.expected });
  });

/** An earlier version, whole, and what restoring it would change. */
export const getCleoConfigVersionFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ version: z.number().int().min(0) }).parse(d))
  .handler(async ({ data, context }) => {
    await adminCtx(context);
    const { loadCleoConfig, cleanConfig, kindTitle } = await import("@/lib/cleo-config.server");
    const { DEFAULT_CLEO_CONFIG, describeConfigChanges } = await import("@/lib/cleo-config");
    const cur = await loadCleoConfig({ fresh: true });
    let then = DEFAULT_CLEO_CONFIG;
    if (data.version > 0) {
      const { data: row, error } = await (await service()).from("cleo_config_versions").select("config").eq("version", data.version).maybeSingle();
      if (error) throw new Error(error.message);
      if (!row) throw new Error(`There's no version ${data.version}.`);
      then = cleanConfig(row.config);
    }
    return { config: then, restoring: describeConfigChanges(cur.config, then, kindTitle) };
  });

export const restoreCleoConfigFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ version: z.number().int().min(0), expected: z.number().int().min(0) }).parse(d))
  .handler(async ({ data, context }) => {
    const ctx = await adminCtx(context);
    const { restoreConfigVersion } = await import("@/lib/cleo-config.server");
    return restoreConfigVersion({ version: data.version, by: ctx.userId, expected: data.expected });
  });

const MEMORY_KIND = z.enum(["decision", "preference", "rule", "fact"]);

export const addCleoMemoryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ body: z.string().trim().min(3).max(600), kind: MEMORY_KIND }).parse(d))
  .handler(async ({ data, context }) => {
    const ctx = await adminCtx(context);
    const { addMemory } = await import("@/lib/cleo-config.server");
    return addMemory({ body: data.body, kind: data.kind, source: "admin", by: ctx.userId });
  });

export const updateCleoMemoryFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid(), body: z.string().trim().min(3).max(600).optional(), kind: MEMORY_KIND.optional() }).parse(d))
  .handler(async ({ data, context }) => {
    await adminCtx(context);
    const { updateMemory } = await import("@/lib/cleo-config.server");
    await updateMemory(data.id, { body: data.body, kind: data.kind });
    return { ok: true };
  });

export const setCleoMemoryStatusFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid(), status: z.enum(["active", "archived"]) }).parse(d))
  .handler(async ({ data, context }) => {
    const ctx = await adminCtx(context);
    const { setMemoryStatus } = await import("@/lib/cleo-config.server");
    await setMemoryStatus(data.id, data.status, ctx.userId);
    return { ok: true };
  });

/** Activity & errors: every card anyone's Cleo set up or ran. Admin only. */
export const listCleoActivityFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        status: z.enum(["all", "done", "failed", "waiting", "cancelled"]).default("all"),
        kind: z.string().max(64).nullable().optional(),
        q: z.string().max(120).nullable().optional(),
        offset: z.number().int().min(0).max(5000).default(0),
      })
      .parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    await adminCtx(context);
    const { listActivity } = await import("@/lib/cleo-actions.server");
    return listActivity({ ...data, limit: 40 });
  });

async function cleoActor(context: unknown) {
  const { assertCleo } = await import("@/lib/cleo-access.server");
  const { db } = await assertCleo(context as any);
  const ctx = ctxOf(context);
  return { supabase: ctx.supabase, db, userId: ctx.userId };
}

/** The card's Undo, for every kind that has one (program history or a direct undo). */
export const undoCleoActionFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { undoAction } = await import("@/lib/cleo-actions.server");
    return undoAction(await cleoActor(context), data.id);
  });

/** "Run all": the cards of one plan, in order, stopping at the first that doesn't finish. */
export const runCleoActionsFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ ids: z.array(z.string().uuid()).min(1).max(8) }).parse(d))
  .handler(async ({ data, context }) => {
    const { runActions } = await import("@/lib/cleo-actions.server");
    return runActions(await cleoActor(context), [...new Set(data.ids)]);
  });

/** "Worth a look" on an empty chat, from what's on file, by the admin's Proactive switches. */
export const getCleoBriefingFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertCleo } = await import("@/lib/cleo-access.server");
    const who = await assertCleo(context as any);
    const [{ cleoConfigOrDefault }, { loadAppSnapshot }, { buildBriefing }, { businessToday }] = await Promise.all([
      import("@/lib/cleo-config.server"),
      import("@/lib/summer.server"),
      import("@/lib/cleo-briefing"),
      import("@/lib/billing-schedule"),
    ]);
    const cfg = await cleoConfigOrDefault();
    if (!cfg.proactive.briefing) return { items: [] };
    const app = await loadAppSnapshot(who.db);
    return { items: buildBriefing(app, cfg.proactive, { today: businessToday(), staff: who.coach ? "coach" : who.viewOnly ? "finance" : "admin" }) };
  });
