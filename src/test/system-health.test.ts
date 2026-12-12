import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { evaluate, overall, PLAN_LIMITS, shouldPush, type Probe } from "@/lib/system-health/model";
import { cleanEvent } from "@/lib/bi/events";

const ok = (ms: number): Probe => ({ ok: true, ms });
const probes = { db: ok(40), auth: ok(120), storage: ok(200), realtime: ok(90) };
const healthyBackups = {
  db: { day: "2026-12-12", madeAt: "2026-12-12T07:45:00Z", bytes: 300 * 1024 ** 2, rowsTotal: 180_000, kept: 7 },
  storage: { files: 1500, backedUp: 1498 },
};
const snapshot = {
  db: { bytes: 900 * 1024 ** 2, connections: 20, active: 2, max_connections: 100 },
  storage: { bytes: 5 * 1024 ** 3, objects: 1500, added_30d: 2 * 1024 ** 3 },
  cron: { runs: 2000, failed: 0, failing: [] },
  hooks: { calls: 400, failed: 2, timed_out: 0 },
  app: {
    sessions_24h: 300,
    vitals_24h: { LCP: { p75: 1800, n: 200 }, INP: { p75: 120, n: 150 } },
    nav_24h: { p75: 400, n: 300 },
    saves_24h: { p75: 450, n: 120, failed: 1 },
    errors_1h: 1,
    errors_24h: 6,
    failed_saves_1h: 0,
  },
  services: { email_24h: { sent: 40, failed: 0 }, push_waiting: 0, ai: [{ provider: "openai", status: "ok" }], ai_24h: { calls: 50, failed: 0 } },
};
const now = new Date("2026-12-12T18:00:00Z");

describe("System Health checks", () => {
  it("a healthy system is healthy, every area checked", () => {
    const checks = evaluate({ snapshot, probes, backups: healthyBackups, now });
    expect(overall(checks)).toBe("ok");
    expect(new Set(checks.map((c) => c.area))).toEqual(new Set(["database", "storage", "app", "saves", "services", "jobs", "backups"]));
    // a healthy check carries no cause or action
    expect(checks.every((c) => !c.cause && !c.action)).toBe(true);
  });

  it("a database that stops answering is critical, with a cause and what to do, and pushes", () => {
    const checks = evaluate({ snapshot, probes: { ...probes, db: { ok: false, ms: 8000, error: "timed out" } }, backups: healthyBackups, now });
    const db = checks.find((c) => c.key === "db_response")!;
    expect(db.severity).toBe("critical");
    expect(db.cause).toBeTruthy();
    expect(db.action).toBeTruthy();
    expect(shouldPush(db)).toBe(true);
    expect(overall(checks)).toBe("critical");
  });

  it("slow but answering is a warning: on the dashboard and in alerts, never a push", () => {
    const c = evaluate({ snapshot, probes: { ...probes, db: ok(450) }, backups: healthyBackups, now }).find((x) => x.key === "db_response")!;
    expect(c.severity).toBe("warning");
    expect(shouldPush(c)).toBe(false);
  });

  it("an old or missing backup is raised; a fresh one isn't", () => {
    const stale = evaluate({ snapshot, probes, backups: { ...healthyBackups, db: { ...healthyBackups.db, madeAt: "2026-12-10T07:45:00Z" } }, now });
    expect(stale.find((c) => c.key === "backup_db")!.severity).toBe("critical");
    const none = evaluate({ snapshot, probes, backups: { db: { day: null, madeAt: null, bytes: null, rowsTotal: null, kept: 0 }, storage: null }, now });
    expect(none.find((c) => c.key === "backup_db")!.severity).toBe("critical");
  });

  it("storage near the plan's limit warns early, with the months left at this rate", () => {
    const near = { ...snapshot, storage: { bytes: PLAN_LIMITS.storageBytes * 0.75, objects: 1500, added_30d: 5 * 1024 ** 3 } };
    const c = evaluate({ snapshot: near, probes, backups: healthyBackups, now }).find((x) => x.key === "storage_use")!;
    expect(c.severity).toBe("warning");
    expect(c.detail).toMatch(/full in about \d+ months/);
  });

  it("too little data is 'not measured', never 'ok' or a made-up number", () => {
    const quiet = { ...snapshot, app: { ...snapshot.app, vitals_24h: { LCP: { p75: 9000, n: 2 } }, saves_24h: { n: 0 }, nav_24h: { n: 1 } } };
    const checks = evaluate({ snapshot: quiet, probes, backups: healthyBackups, now });
    for (const k of ["app_load", "save_speed", "app_nav"]) expect(checks.find((c) => c.key === k)!.severity).toBe("unknown");
    // an unknown never outranks the rest
    expect(overall(checks)).toBe("ok");
  });

  it("an error spike is judged against how busy the app is", () => {
    const spike = { ...snapshot, app: { ...snapshot.app, errors_1h: 40, sessions_24h: 300 } };
    expect(evaluate({ snapshot: spike, probes, backups: healthyBackups, now }).find((c) => c.key === "errors")!.severity).toBe("critical");
    const few = { ...snapshot, app: { ...snapshot.app, errors_1h: 2, sessions_24h: 5 } };
    expect(evaluate({ snapshot: few, probes, backups: healthyBackups, now }).find((c) => c.key === "errors")!.severity).toBe("ok");
  });
});

describe("timing events carry durations only", () => {
  const base = { id: "4f1c2b9a-1234-4abc-8def-0123456789ab", path: "/portal/workouts", feature: "Workouts", at: "2026-12-12T10:00:00Z" };
  it("save_timing: an area, a duration and ok / failed, nothing else", () => {
    const e = cleanEvent({ ...base, name: "save_timing", label: "Log Set! 42", value: 812.4, rating: "failed" })!;
    expect(e).toMatchObject({ name: "save_timing", label: "log-set-42", value: 812, rating: "failed" });
    expect(cleanEvent({ ...base, name: "save_timing", label: "x", value: -1 })).toBeNull();
  });
  it("nav_timing: the screen and how long", () => {
    expect(cleanEvent({ ...base, name: "nav_timing", label: "Workouts", value: 350 })).toMatchObject({ label: "Workouts", value: 350 });
  });
});

describe("the monitor is light and private", () => {
  const server = readFileSync("src/lib/system-health/health.server.ts", "utf8");
  const sql = readFileSync("drizzle/migrations/0058_system_health.sql", "utf8");
  it("rides the existing 5-minute tick, samples every 15 minutes, keeps 90 days", () => {
    expect(readFileSync("src/routes/api/public/hooks/ai-health-tick.ts", "utf8")).toContain("runSystemHealthTick(supabaseAdmin as any)");
    expect(server).toContain("const SAMPLE_EVERY_MS = 15 * 60_000;");
    expect(server).toContain("const KEEP_DAYS = 90;");
  });
  it("pushes once per incident and at most every 6 hours per problem", () => {
    expect(server).toContain("eventKey: `system:${c.key}:${alertId ?? \"x\"}:${r.user_id}`");
    expect(server).toContain("rateWindowMinutes: 360");
  });
  it("the snapshot is service_role only and returns normalized SQL, never values", () => {
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.system_health_snapshot() TO service_role;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.system_health_snapshot() FROM PUBLIC, anon, authenticated;");
    expect(sql).not.toMatch(/recipient_email|payload|caption|full_name|email\b/);
  });
  it("the page and its read are admins only", () => {
    expect(readFileSync("src/lib/system-health/health.functions.ts", "utf8")).toMatch(/assertAdmin\(context\);[\s\S]*assertAdmin\(context\);/);
    expect(readFileSync("src/routes/_authenticated/admin/system-health.tsx", "utf8")).toContain('accountRole !== "admin"');
  });
});

describe("the first download stays small", () => {
  // A route's validateSearch / beforeLoad / loader / head run from the route tree, which is in every
  // visitor's first download: importing a value from a page component there pulls the whole page in
  // (Dec 12 2026: 2.4 MB → 1.0 MB once the Workouts and Coaching-updates constants moved out).
  const files: string[] = [];
  const walk = (d: string) => {
    for (const f of readdirSync(d)) {
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.tsx?$/.test(f)) files.push(p);
    }
  };
  walk("src/routes");
  it("no route option reads a constant from a page-sized component module", () => {
    const heavy = ["@/components/workouts/WorkoutsExperience", "@/components/autopilot/autopilot-board"];
    for (const f of files) {
      const s = readFileSync(f, "utf8");
      for (const h of heavy) {
        const m = s.match(new RegExp(`import \\{([^}]*)\\} from "${h.replace(/[/@]/g, "\\$&")}"`));
        if (!m) continue;
        for (const name of m[1].split(",").map((x) => x.trim()).filter(Boolean)) {
          expect(/^[A-Z][a-z]/.test(name) || name.startsWith("type "), `${f} imports ${name} from ${h}`).toBe(true);
        }
      }
    }
  });
});
