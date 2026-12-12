/**
 * System Health (Dec 12 2026): what the numbers mean. Pure and tested
 * (system-health.test.ts): one snapshot in (system_health_snapshot() plus the
 * live probes health.server.ts takes), a list of checks out, each with a
 * severity, what it measured, the likely cause and what to do. The dashboard
 * (/admin/system-health) shows them; the monitor (every 15 minutes) raises a
 * support alert for each warning or critical one and closes it when it clears.
 *
 * A check whose number couldn't be read is "unknown", never "ok": a gap in
 * what's measured is said, not hidden.
 */

export type Severity = "ok" | "warning" | "critical" | "unknown";
export type Area = "database" | "storage" | "app" | "saves" | "services" | "jobs" | "backups" | "infrastructure";

export type Check = {
  key: string;
  area: Area;
  severity: Severity;
  title: string;
  /** the measured value, in words */
  detail: string;
  cause?: string;
  action?: string;
};

export type Probe = { ok: boolean; ms: number | null; status?: number | null; error?: string | null };

export type Backups = {
  db: { day: string | null; madeAt: string | null; bytes: number | null; rowsTotal: number | null; kept: number } | null;
  storage: { files: number | null; backedUp: number | null } | null;
  error?: string | null;
};

/** What the plan includes (configured, not read from the provider): shown as limits, labelled so. */
export const PLAN_LIMITS = {
  /** Supabase Pro: 8 GB of database disk included (more is billed per GB). */
  dbBytes: 8 * 1024 ** 3,
  /** Supabase Pro: 100 GB of file storage included. */
  storageBytes: 100 * 1024 ** 3,
  /** Cloudflare R2: 10 GB free, then billed per GB-month. */
  r2FreeBytes: 10 * 1024 ** 3,
} as const;

export const THRESHOLDS = {
  dbMs: [300, 1000],
  authMs: [800, 2500],
  storageMs: [1000, 3000],
  dbUse: [0.7, 0.9],
  storageUse: [0.7, 0.9],
  connections: [0.7, 0.9],
  lcpMs: [2500, 4000],
  inpMs: [200, 500],
  saveP75Ms: [1500, 4000],
  navP75Ms: [1200, 3000],
  /** js errors in the last hour, per active session in the last day (floor of 3 errors) */
  errorsPerSession: [0.15, 0.5],
  failedSaves1h: [3, 10],
  backupAgeHours: [30, 54],
  cronFailed: [1, 5],
  hookFailedShare: [0.05, 0.2],
  pushWaiting: [20, 100],
  emailFailed: [3, 10],
} as const;

function level(v: number | null | undefined, [warn, crit]: readonly [number, number]): Severity {
  if (v == null || !Number.isFinite(v)) return "unknown";
  return v >= crit ? "critical" : v >= warn ? "warning" : "ok";
}

const ORDER: Record<Severity, number> = { ok: 0, unknown: 1, warning: 2, critical: 3 };

/** The worst of what was measured; "unknown" only when nothing could be (a quiet night isn't a problem). */
export function overall(checks: Check[]): Severity {
  const measured = checks.filter((c) => c.severity !== "unknown");
  if (!measured.length) return "unknown";
  let worst: Severity = "ok";
  for (const c of measured) if (ORDER[c.severity] > ORDER[worst]) worst = c.severity;
  return worst;
}

export function bytes(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${u[i]}`;
}

export function ms(n: number | null | undefined): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return n >= 1000 ? `${(n / 1000).toFixed(1)} s` : `${Math.round(n)} ms`;
}

const num = (v: unknown): number | null => {
  const n = typeof v === "string" ? Number(v) : (v as number);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};

export type HealthInput = {
  snapshot: any;
  probes: { db: Probe; auth: Probe; storage: Probe; realtime: Probe };
  backups: Backups;
  now?: Date;
};

export function evaluate({ snapshot: s, probes, backups, now = new Date() }: HealthInput): Check[] {
  const out: Check[] = [];
  const db = s?.db ?? {};
  const st = s?.storage ?? {};
  const app = s?.app ?? {};
  const sv = s?.services ?? {};

  // database
  const dbSev = probes.db.ok ? level(probes.db.ms, THRESHOLDS.dbMs) : "critical";
  out.push({
    key: "db_response",
    area: "database",
    severity: dbSev,
    title: "Database response",
    detail: probes.db.ok ? `${ms(probes.db.ms)} for a simple read` : `Not answering (${probes.db.error ?? "no reply"})`,
    ...(dbSev === "warning" || dbSev === "critical"
      ? probes.db.ok
        ? { cause: "A busy database: a heavy query, many connections, or a backup running.", action: "Check Slowest queries below; if it lasts, look at the Supabase dashboard's Database load." }
        : { cause: "The database is down or unreachable from the app.", action: "Check status.supabase.com and the Supabase project; every save is failing while this lasts." }
      : {}),
  });
  const dbBytes = num(db.bytes);
  const dbUse = dbBytes == null ? null : dbBytes / PLAN_LIMITS.dbBytes;
  const dbUseSev = level(dbUse, THRESHOLDS.dbUse);
  out.push({
    key: "db_size",
    area: "database",
    severity: dbUseSev,
    title: "Database size",
    detail: dbBytes == null ? "Not read" : `${bytes(dbBytes)} of ${bytes(PLAN_LIMITS.dbBytes)} included (${Math.round((dbUse ?? 0) * 100)}%)`,
    ...(dbUseSev === "warning" || dbUseSev === "critical"
      ? { cause: "Data growth (largest tables below).", action: "Archive or trim the largest tables, or plan for disk billed past the included 8 GB." }
      : {}),
  });
  const conns = num(db.connections);
  const maxConns = num(db.max_connections);
  const connSev = conns == null || !maxConns ? "unknown" : level(conns / maxConns, THRESHOLDS.connections);
  out.push({
    key: "db_connections",
    area: "database",
    severity: connSev,
    title: "Database connections",
    detail: conns == null ? "Not read" : `${conns} of ${maxConns} in use${num(db.active) != null ? `, ${db.active} active` : ""}`,
    ...(connSev === "warning" || connSev === "critical"
      ? { cause: "Connections piling up: a stuck job, a slow query holding them, or a traffic spike.", action: "Look at the longest-running query; a restart from the Supabase dashboard frees them." }
      : {}),
  });

  // storage
  const stBytes = num(st.bytes);
  const stUse = stBytes == null ? null : stBytes / PLAN_LIMITS.storageBytes;
  const stSev = st.error ? "unknown" : level(stUse, THRESHOLDS.storageUse);
  const added30 = num(st.added_30d);
  const monthsLeft = stBytes != null && added30 && added30 > 0 ? (PLAN_LIMITS.storageBytes - stBytes) / added30 : null;
  out.push({
    key: "storage_use",
    area: "storage",
    severity: stSev,
    title: "File storage",
    detail:
      stBytes == null
        ? "Not read"
        : `${bytes(stBytes)} of ${bytes(PLAN_LIMITS.storageBytes)} included · +${bytes(added30 ?? 0)} in 30 days${monthsLeft != null && monthsLeft < 120 ? ` · full in about ${Math.max(1, Math.round(monthsLeft))} months at this rate` : ""}`,
    ...(stSev === "warning" || stSev === "critical"
      ? { cause: "Videos and photos adding up (largest buckets below).", action: "Compress or archive old videos, or plan for storage billed past the included 100 GB." }
      : {}),
  });
  const stProbeSev = probes.storage.ok ? level(probes.storage.ms, THRESHOLDS.storageMs) : "critical";
  out.push({
    key: "storage_api",
    area: "services",
    severity: stProbeSev,
    title: "File service",
    detail: probes.storage.ok ? `Answering in ${ms(probes.storage.ms)}` : `Not answering (${probes.storage.error ?? "no reply"})`,
    ...(stProbeSev === "critical" ? { cause: "Supabase Storage is down or unreachable.", action: "Uploads and photos fail while this lasts; check status.supabase.com." } : {}),
  });

  // auth and realtime
  const authSev = probes.auth.ok ? level(probes.auth.ms, THRESHOLDS.authMs) : "critical";
  out.push({
    key: "auth",
    area: "services",
    severity: authSev,
    title: "Sign-in service",
    detail: probes.auth.ok ? `Answering in ${ms(probes.auth.ms)}` : `Not answering (${probes.auth.error ?? "no reply"})`,
    ...(authSev === "critical" ? { cause: "Supabase Auth is down or unreachable.", action: "People can't sign in or refresh their session; check status.supabase.com." } : {}),
  });
  out.push({
    key: "realtime",
    area: "services",
    severity: probes.realtime.ok ? "ok" : probes.realtime.ms == null ? "unknown" : "warning",
    title: "Live updates",
    detail: probes.realtime.ok
      ? `Reachable in ${ms(probes.realtime.ms)}`
      : probes.realtime.ms == null
        ? "Not checked"
        : `Not reachable (${probes.realtime.error ?? probes.realtime.status ?? "no reply"})`,
    ...(probes.realtime.ok || probes.realtime.ms == null
      ? {}
      : { cause: "Supabase Realtime unreachable: chat, badges and live feeds fall back to refreshing.", action: "Check status.supabase.com; nothing is lost, updates just arrive later." }),
  });

  // the app's own speed (real visits)
  const lcp = num(app?.vitals_24h?.LCP?.p75);
  const lcpN = num(app?.vitals_24h?.LCP?.n) ?? 0;
  const lcpSev = lcpN < 5 ? "unknown" : level(lcp, THRESHOLDS.lcpMs);
  out.push({
    key: "app_load",
    area: "app",
    severity: lcpSev,
    title: "Page loading (real visits)",
    detail: lcpN < 5 ? `Too few visits measured in 24 hours (${lcpN})` : `75% of pages showed their main content within ${ms(lcp)} (${lcpN} measured)`,
    ...(lcpSev === "warning" || lcpSev === "critical"
      ? { cause: "Slow phones or networks, a heavy screen, or a slow server answer.", action: "Look at Slowest screens; a sudden change after a publish points at that publish." }
      : {}),
  });
  const inp = num(app?.vitals_24h?.INP?.p75);
  const inpN = num(app?.vitals_24h?.INP?.n) ?? 0;
  const inpSev = inpN < 5 ? "unknown" : level(inp, THRESHOLDS.inpMs);
  out.push({
    key: "app_taps",
    area: "app",
    severity: inpSev,
    title: "Response to taps",
    detail: inpN < 5 ? `Too few taps measured (${inpN})` : `75% of taps answered within ${ms(inp)}`,
    ...(inpSev === "warning" || inpSev === "critical"
      ? { cause: "Heavy work on the phone after a tap (a long list, a big re-render).", action: "Check which screens are slowest and profile them on a phone." }
      : {}),
  });
  const navP75 = num(app?.nav_24h?.p75);
  const navN = num(app?.nav_24h?.n) ?? 0;
  const navSev = navN < 5 ? "unknown" : level(navP75, THRESHOLDS.navP75Ms);
  out.push({
    key: "app_nav",
    area: "app",
    severity: navSev,
    title: "Moving between screens",
    detail: navN < 5 ? `Too few moves measured (${navN})` : `75% within ${ms(navP75)} (${navN} measured)`,
    ...(navSev === "warning" || navSev === "critical"
      ? { cause: "A screen waiting on slow data before it shows.", action: "See Slowest screens below." }
      : {}),
  });

  // saves and errors
  const saveP75 = num(app?.saves_24h?.p75);
  const saveN = num(app?.saves_24h?.n) ?? 0;
  const saveSev = saveN < 5 ? "unknown" : level(saveP75, THRESHOLDS.saveP75Ms);
  out.push({
    key: "save_speed",
    area: "saves",
    severity: saveSev,
    title: "Saving speed",
    detail: saveN < 5 ? `Too few saves measured (${saveN})` : `75% of saves finished within ${ms(saveP75)} (${saveN} measured)`,
    ...(saveSev === "warning" || saveSev === "critical"
      ? { cause: "A slow database write or a slow server function.", action: "See Slowest saves and Slowest queries below." }
      : {}),
  });
  const failedSaves = num(app?.failed_saves_1h) ?? 0;
  const failedSev = level(failedSaves, THRESHOLDS.failedSaves1h);
  out.push({
    key: "save_failures",
    area: "saves",
    severity: failedSev,
    title: "Failed saves",
    detail: `${failedSaves} in the last hour · ${num(app?.saves_24h?.failed) ?? 0} in 24 hours`,
    ...(failedSev === "warning" || failedSev === "critical"
      ? { cause: "The database or a server function refusing writes, or a bad publish.", action: "Check Database response and Top failures; the offline queue keeps workout sets and retries them." }
      : {}),
  });
  const err1h = num(app?.errors_1h) ?? 0;
  const sessions = Math.max(1, num(app?.sessions_24h) ?? 0);
  const perSession = err1h < 3 ? 0 : (err1h * 24) / sessions;
  const errSev = level(perSession, THRESHOLDS.errorsPerSession);
  out.push({
    key: "errors",
    area: "saves",
    severity: errSev,
    title: "App errors",
    detail: `${err1h} in the last hour · ${num(app?.errors_24h) ?? 0} in 24 hours across ${num(app?.error_sessions_24h) ?? 0} visits`,
    ...(errSev === "warning" || errSev === "critical"
      ? { cause: "A bug reaching many people, most often right after a publish.", action: "See Top errors; roll back the last publish if it started then (docs/runbooks/deploy-and-rollback.md)." }
      : {}),
  });

  // background jobs
  const cron = s?.cron ?? {};
  const cronFailed = cron.error ? null : num(cron.failed);
  const cronSev = level(cronFailed, THRESHOLDS.cronFailed);
  const failingJobs = Array.isArray(cron.failing) ? cron.failing.map((j: any) => j.job).slice(0, 3).join(", ") : "";
  out.push({
    key: "jobs",
    area: "jobs",
    severity: cronSev,
    title: "Scheduled jobs",
    detail: cron.error ? "Not readable" : `${cronFailed ?? 0} failed of ${num(cron.runs) ?? 0} runs in 24 hours${failingJobs ? ` (${failingJobs})` : ""}`,
    ...(cronSev === "warning" || cronSev === "critical"
      ? { cause: "A job's SQL erroring, often after a schema change.", action: "See which jobs failed below and the run's message in Supabase → Integrations → Cron." }
      : {}),
  });
  const hooks = s?.hooks ?? {};
  const hookCalls = num(hooks.calls) ?? 0;
  const hookShare = hooks.error || hookCalls < 10 ? null : (num(hooks.failed) ?? 0) / hookCalls;
  const hookSev = level(hookShare, THRESHOLDS.hookFailedShare);
  out.push({
    key: "hooks",
    area: "jobs",
    severity: hookSev,
    title: "Job calls to the app",
    detail: hooks.error ? "Not readable" : `${num(hooks.failed) ?? 0} of ${hookCalls} failed in 6 hours${num(hooks.timed_out) ? `, ${hooks.timed_out} timed out` : ""}`,
    ...(hookSev === "warning" || hookSev === "critical"
      ? { cause: "The app refusing or timing out on its scheduled work (a publish, a secret, or a slow job).", action: "Check the last publish and the hooks' secrets; the scheduled_jobs_failing alert names the hooks." }
      : {}),
  });
  const push = num(sv.push_waiting) ?? 0;
  const pushSev = level(push, THRESHOLDS.pushWaiting);
  out.push({
    key: "push_queue",
    area: "jobs",
    severity: pushSev,
    title: "Notifications waiting",
    detail: `${push} overdue by 30 minutes or more`,
    ...(pushSev === "warning" || pushSev === "critical"
      ? { cause: "The push queue worker not running.", action: "Check the push delivery job in Scheduled jobs." }
      : {}),
  });
  const emailFailed = num(sv.email_24h?.failed) ?? 0;
  const emailSev = level(emailFailed, THRESHOLDS.emailFailed);
  out.push({
    key: "email",
    area: "services",
    severity: emailSev,
    title: "Email",
    detail: `${num(sv.email_24h?.sent) ?? 0} sent, ${emailFailed} failed or bounced in 24 hours`,
    ...(emailSev === "warning" || emailSev === "critical"
      ? { cause: "The email provider refusing (a key, a domain record) or bad addresses.", action: "Check the email log and Resend's dashboard." }
      : {}),
  });
  const aiDown = Array.isArray(sv.ai) ? sv.ai.filter((p: any) => p.status && p.status !== "ok") : [];
  out.push({
    key: "ai",
    area: "services",
    severity: aiDown.length ? "warning" : "ok",
    title: "AI",
    detail: aiDown.length
      ? `${aiDown.map((p: any) => `${p.provider}: ${p.status}`).join(", ")}`
      : `Working · ${num(sv.ai_24h?.calls) ?? 0} calls, ${num(sv.ai_24h?.failed) ?? 0} failed in 24 hours`,
    ...(aiDown.length ? { cause: "The AI provider failing (credits, key or outage).", action: "Settings → AI has the detail and Check now." } : {}),
  });

  // backups
  const madeAt = backups.db?.madeAt ? new Date(backups.db.madeAt) : null;
  const ageH = madeAt ? (now.getTime() - madeAt.getTime()) / 3_600_000 : null;
  const bSev: Severity = backups.error && !backups.db ? "unknown" : !backups.db?.day ? "critical" : level(ageH, THRESHOLDS.backupAgeHours);
  out.push({
    key: "backup_db",
    area: "backups",
    severity: bSev,
    title: "Database backup",
    detail: backups.db?.day
      ? `Last ${madeAt ? madeAt.toISOString().slice(0, 16).replace("T", " ") + " UTC" : backups.db.day} · ${bytes(backups.db.bytes)}${backups.db.rowsTotal ? ` · ${backups.db.rowsTotal.toLocaleString("en-US")} rows` : ""} · ${backups.db.kept} kept`
      : backups.error
        ? `Not readable (${backups.error})`
        : "No backup found",
    ...(bSev === "warning" || bSev === "critical"
      ? { cause: "The nightly backup workflow failed or didn't run.", action: "Check the Database backup run in GitHub Actions (db-backup.yml) and run it by hand." }
      : {}),
  });
  const files = backups.storage?.files ?? null;
  const backedUp = backups.storage?.backedUp ?? null;
  const missing = files != null && backedUp != null ? Math.max(0, files - backedUp) : null;
  const sbSev: Severity = missing == null ? "unknown" : missing > 50 ? "warning" : "ok";
  out.push({
    key: "backup_files",
    area: "backups",
    severity: sbSev,
    title: "File backup",
    detail: missing == null ? "Not readable" : `${backedUp!.toLocaleString("en-US")} of ${files!.toLocaleString("en-US")} files copied${missing ? ` · ${missing} waiting` : ""}`,
    ...(sbSev === "warning" ? { cause: "The nightly file copy hasn't caught up (new uploads, or a failed run).", action: "Check the Storage backup run in GitHub Actions (storage-backup.yml)." } : {}),
  });

  return out;
}

/** A check worth raising as a support alert (and its type there). */
export function alertType(c: Check): string {
  return `system_${c.key}`;
}

/** Push the owner only for something critical (warnings wait on the dashboard and the alert inbox). */
export function shouldPush(c: Check): boolean {
  return c.severity === "critical";
}
