/**
 * System Health: reads the numbers (one database call, four tiny live probes,
 * and the backup records in R2) and, every 15 minutes, keeps a sample and
 * raises or closes support alerts (model.ts decides what's wrong).
 *
 * Light on purpose: the snapshot is one SQL call; the probes are one small
 * request each; R2 is read at most every 10 minutes; nothing here holds a
 * person's data, a file name or a secret in what it returns or logs.
 */
import { alertType, evaluate, overall, shouldPush, type Backups, type Check, type Probe, type Severity } from "./model";

type Db = any;

const SAMPLE_EVERY_MS = 15 * 60_000;
const KEEP_DAYS = 90;

async function timed(fn: () => Promise<{ ok: boolean; status?: number | null; error?: string | null }>, timeoutMs = 8000): Promise<Probe> {
  const t0 = Date.now();
  try {
    const r = await Promise.race([
      fn(),
      new Promise<{ ok: boolean; error: string }>((res) => setTimeout(() => res({ ok: false, error: "timed out" }), timeoutMs)),
    ]);
    const elapsed = Date.now() - t0;
    return { ok: r.ok, ms: elapsed, status: (r as any).status ?? null, error: r.ok ? null : ((r as any).error ?? "failed") };
  } catch (e: any) {
    return { ok: false, ms: Date.now() - t0, error: String(e?.message ?? e).slice(0, 80) };
  }
}

const median = (xs: number[]) => {
  const v = [...xs].sort((a, b) => a - b);
  return v[Math.floor(v.length / 2)];
};

export async function probeDatabase(db: Db): Promise<Probe> {
  // three tiny reads, the median (one slow read is noise, not a slow database)
  const runs: Probe[] = [];
  for (let i = 0; i < 3; i++) {
    runs.push(
      await timed(async () => {
        const { error } = await db.from("business_owners").select("user_id").limit(1);
        return error ? { ok: false, error: error.code ?? "error" } : { ok: true };
      }),
    );
  }
  const good = runs.filter((r) => r.ok);
  if (!good.length) return runs[runs.length - 1];
  return { ok: true, ms: median(good.map((r) => r.ms ?? 0)) };
}

function supabaseEnv(): { url: string; key: string } | null {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return url && key ? { url: url.replace(/\/$/, ""), key } : null;
}

export async function probeServices(db: Db): Promise<{ auth: Probe; storage: Probe; realtime: Probe }> {
  const env = supabaseEnv();
  const none: Probe = { ok: false, ms: null, error: "not configured" };
  if (!env) return { auth: none, storage: none, realtime: none };
  const headers = { apikey: env.key, Authorization: `Bearer ${env.key}` };
  const [auth, storage, realtime] = await Promise.all([
    timed(async () => {
      const r = await fetch(`${env.url}/auth/v1/health`, { headers });
      return { ok: r.ok, status: r.status, error: r.ok ? null : `HTTP ${r.status}` };
    }),
    timed(async () => {
      const { error } = await db.storage.listBuckets();
      return error ? { ok: false, error: "refused" } : { ok: true };
    }),
    // the gateway and the Realtime service answering at all (any answer under 500); a
    // socket's own health is the phones' to tell (failed requests).
    timed(async () => {
      const r = await fetch(`${env.url}/realtime/v1/api/ping`, { headers });
      return { ok: r.status < 500, status: r.status, error: r.status < 500 ? null : `HTTP ${r.status}` };
    }),
  ]);
  return { auth, storage, realtime };
}

let backupCache: { at: number; value: Backups } | null = null;

/** The newest complete nightly database backup (both files there) and how many files the file copy holds. */
export async function readBackups(storageFiles: number | null): Promise<Backups> {
  if (backupCache && Date.now() - backupCache.at < 10 * 60_000) {
    return { ...backupCache.value, storage: backupCache.value.storage ? { ...backupCache.value.storage, files: storageFiles } : null };
  }
  const { r2Config, r2List, r2GetText } = await import("@/lib/r2.server");
  const cfg = r2Config();
  if (!cfg) return { db: null, storage: null, error: "backup storage not configured" };
  const out: Backups = { db: null, storage: null, error: null };
  try {
    const { DB_BACKUP_PREFIX } = await import("@/lib/backup/db-backup.server");
    const objects = await r2List(cfg, DB_BACKUP_PREFIX);
    const byDay = new Map<string, Record<string, number>>();
    for (const o of objects) {
      const m = o.key.slice(DB_BACKUP_PREFIX.length).match(/^(\d{4}-\d{2}-\d{2})\/(.+)$/);
      if (!m) continue;
      const files = byDay.get(m[1]) ?? {};
      files[m[2]] = o.size;
      byDay.set(m[1], files);
    }
    const complete = [...byDay.entries()].filter(([, f]) => f["jfeffect.dump"] && f["manifest.json"]).map(([d]) => d).sort();
    const day = complete.at(-1) ?? null;
    let madeAt: string | null = null;
    let rowsTotal: number | null = null;
    let size: number | null = day ? byDay.get(day)!["jfeffect.dump"] : null;
    if (day) {
      try {
        const m = JSON.parse((await r2GetText(cfg, `${DB_BACKUP_PREFIX}${day}/manifest.json`)) ?? "{}");
        madeAt = typeof m.made_at === "string" ? m.made_at : null;
        rowsTotal = Number.isFinite(Number(m.rows_total)) ? Number(m.rows_total) : null;
        if (Number.isFinite(Number(m.bytes))) size = Number(m.bytes);
      } catch {
        /* the dump is there; its manifest is optional detail */
      }
    }
    out.db = { day, madeAt: madeAt ?? (day ? `${day}T08:00:00Z` : null), bytes: size, rowsTotal, kept: complete.length };
  } catch (e: any) {
    out.error = String(e?.message ?? e).replace(/https?:\/\/\S+/g, "").slice(0, 80);
  }
  try {
    const { MANIFEST_KEY } = await import("@/lib/storage-mirror.server");
    const raw = await r2GetText(cfg, MANIFEST_KEY);
    out.storage = { files: storageFiles, backedUp: raw ? Object.keys(JSON.parse(raw)).length : 0 };
  } catch {
    out.storage = null;
  }
  backupCache = { at: Date.now(), value: out };
  return out;
}

export type HealthRead = {
  at: string;
  overall: Severity;
  checks: Check[];
  snapshot: any;
  probes: { db: Probe; auth: Probe; storage: Probe; realtime: Probe };
  backups: Backups;
};

export async function readSystemHealth(db: Db): Promise<HealthRead> {
  const [snap, dbProbe, services] = await Promise.all([
    db.rpc("system_health_snapshot"),
    probeDatabase(db),
    probeServices(db),
  ]);
  const snapshot = snap.error ? { error: "snapshot unavailable" } : snap.data;
  const backups = await readBackups(Number(snapshot?.storage?.objects) || null);
  const probes = { db: dbProbe, ...services };
  const checks = evaluate({ snapshot, probes, backups });
  return { at: new Date().toISOString(), overall: overall(checks), checks, snapshot, probes, backups };
}

/** Opens, updates or closes one System Health alert (support_alerts, one open per type). */
async function raise(db: Db, c: Check, on: boolean): Promise<{ action: "opened" | "updated" | "resolved" | "quiet"; id?: string }> {
  const type = alertType(c);
  const { data: open } = await db
    .from("support_alerts")
    .select("id, details")
    .eq("error_type", type)
    .in("status", ["open", "in_progress"])
    .order("created_at", { ascending: false })
    .limit(1);
  const row = (open ?? [])[0];
  const now = new Date().toISOString();
  const details = { severity: c.severity, area: c.area, detail: c.detail, cause: c.cause ?? null, action: c.action ?? null, last_checked: now };
  if (on) {
    const message = `${c.title}: ${c.detail}`.slice(0, 300);
    if (row) {
      await db.from("support_alerts").update({ error_message: message, details: { ...(row.details ?? {}), ...details }, updated_at: now }).eq("id", row.id);
      return { action: "updated", id: row.id };
    }
    const { data } = await db
      .from("support_alerts")
      .insert({ error_type: type, error_message: message, page_route: "/admin/system-health", details, status: "open" })
      .select("id")
      .single();
    return { action: "opened", id: data?.id };
  }
  if (!row) return { action: "quiet" };
  await db
    .from("support_alerts")
    .update({ status: "resolved", resolved_at: now, details: { ...(row.details ?? {}), resolved: `Cleared on its own: ${c.detail}`, last_checked: now }, updated_at: now })
    .eq("id", row.id);
  return { action: "resolved", id: row.id };
}

async function pushOwners(db: Db, c: Check, alertId: string | undefined): Promise<void> {
  try {
    const { sendWebPushToUser } = await import("@/lib/push/push.server");
    const { data } = await db.from("business_owners").select("user_id");
    for (const r of (data ?? []) as any[]) {
      if (!r.user_id) continue;
      await sendWebPushToUser(
        db,
        r.user_id,
        { title: `System Health: ${c.title}`, body: `${c.detail}${c.action ? ` · ${c.action}` : ""}`.slice(0, 180), url: "/admin/system-health", tag: `system-${c.key}` },
        // once per incident, and never more than one per problem every 6 hours
        { category: "billing", eventKey: `system:${c.key}:${alertId ?? "x"}:${r.user_id}`, rateKey: `system:${c.key}:${r.user_id}`, rateWindowMinutes: 360, priority: "urgent" } as any,
      );
    }
  } catch (e: any) {
    console.error("[system-health] push failed", String(e?.message ?? e).slice(0, 120));
  }
}

export type TickResult = { skipped?: string; overall?: Severity; alerts?: Record<string, string> };

/**
 * Every 15 minutes (from the 5-minute ai-health-tick): one sample kept, an alert per warning or
 * critical check (updated while it lasts, closed when it clears; an unknown leaves it as it is),
 * and a push to the owners only when something turns critical.
 */
export async function runSystemHealthTick(db: Db, opts: { force?: boolean } = {}): Promise<TickResult> {
  if (!opts.force) {
    const { data: last } = await db.from("system_health_samples").select("at").order("at", { ascending: false }).limit(1);
    const lastAt = last?.[0]?.at ? new Date(last[0].at).getTime() : 0;
    if (Date.now() - lastAt < SAMPLE_EVERY_MS - 60_000) return { skipped: "recent" };
  }
  const h = await readSystemHealth(db);
  // without the snapshot (its migration not applied, or the database refusing) nothing is judged
  if (h.snapshot?.error) return { skipped: "snapshot unavailable" };
  const app = h.snapshot?.app ?? {};
  await db.from("system_health_samples").insert({
    overall: h.overall,
    db_ms: h.probes.db.ok ? h.probes.db.ms : null,
    db_bytes: Number(h.snapshot?.db?.bytes) || null,
    storage_bytes: Number(h.snapshot?.storage?.bytes) || null,
    connections: Number(h.snapshot?.db?.connections) || null,
    errors_1h: Number(app.errors_1h) || 0,
    failed_saves_1h: Number(app.failed_saves_1h) || 0,
    lcp_p75_ms: Math.round(Number(app?.vitals_24h?.LCP?.p75)) || null,
    save_p75_ms: Math.round(Number(app?.saves_24h?.p75)) || null,
    details: Object.fromEntries(h.checks.map((c) => [c.key, c.severity])),
  });
  await db.from("system_health_samples").delete().lt("at", new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());

  const alerts: Record<string, string> = {};
  for (const c of h.checks) {
    if (c.severity === "unknown") continue;
    const r = await raise(db, c, c.severity === "warning" || c.severity === "critical");
    if (r.action !== "quiet") alerts[c.key] = r.action;
    if (shouldPush(c) && (r.action === "opened" || r.action === "updated")) await pushOwners(db, c, r.id);
  }
  return { overall: h.overall, alerts };
}
