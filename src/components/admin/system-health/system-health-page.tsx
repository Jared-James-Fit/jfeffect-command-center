/**
 * System Health (/admin/system-health, Dec 12 2026): is the app working, how fast, what's failing,
 * are the backups current, and what's coming (storage, size). One read (getSystemHealthFn), every
 * minute while the page is open. What couldn't be measured says so ("Not read", "Too few"), never a
 * made-up number. The rules are model.ts; the monitor raises the same checks as support alerts.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { AlertTriangle, CheckCircle2, CircleHelp, Loader2, OctagonAlert, RefreshCw } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { getSystemHealthFn, runSystemHealthCheckFn } from "@/lib/system-health/health.functions";
import { bytes, ms, PLAN_LIMITS, type Area, type Check, type Severity } from "@/lib/system-health/model";

const AREAS: { key: Area; label: string }[] = [
  { key: "database", label: "Database" },
  { key: "app", label: "App speed" },
  { key: "saves", label: "Saves & errors" },
  { key: "services", label: "Services" },
  { key: "jobs", label: "Background jobs" },
  { key: "backups", label: "Backups" },
  { key: "storage", label: "Storage" },
];

const TONE: Record<Severity, { text: string; dot: string; label: string; Icon: typeof CheckCircle2 }> = {
  ok: { text: "text-emerald-600 dark:text-emerald-400", dot: "bg-emerald-500", label: "Healthy", Icon: CheckCircle2 },
  warning: { text: "text-amber-600 dark:text-amber-400", dot: "bg-amber-500", label: "Needs a look", Icon: AlertTriangle },
  critical: { text: "text-rose-600 dark:text-rose-400", dot: "bg-rose-500", label: "Problem", Icon: OctagonAlert },
  unknown: { text: "text-muted-foreground", dot: "bg-muted-foreground/40", label: "Not measured", Icon: CircleHelp },
};

function ago(iso: string | null | undefined): string {
  if (!iso) return "—";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h} h ago` : `${Math.round(h / 24)} days ago`;
}

export function SystemHealthPage() {
  const read = useServerFn(getSystemHealthFn);
  const runCheck = useServerFn(runSystemHealthCheckFn);
  const qc = useQueryClient();
  const [checking, setChecking] = useState(false);
  const q = useQuery({
    queryKey: ["system-health"],
    queryFn: () => read(),
    refetchInterval: 60_000,
    staleTime: 30_000,
  });
  const h = q.data as any;

  if (q.isLoading) {
    return (
      <div className="mx-auto max-w-3xl space-y-3 p-4" aria-busy>
        <div className="h-24 rounded-xl bg-muted/40 jf-skeleton" />
        <div className="h-40 rounded-xl bg-muted/30 jf-skeleton" />
      </div>
    );
  }
  if (q.isError || !h) {
    return (
      <div className="mx-auto max-w-3xl p-4">
        <Card className="p-4 text-sm">
          Couldn't read System Health ({String((q.error as any)?.message ?? "no answer").slice(0, 120)}).{" "}
          <button className="underline" onClick={() => q.refetch()}>Try again</button>
        </Card>
      </div>
    );
  }

  const checks: Check[] = h.checks ?? [];
  const attention = checks.filter((c) => c.severity === "critical" || c.severity === "warning").sort((a, b) => (a.severity === "critical" ? -1 : 1) - (b.severity === "critical" ? -1 : 1));
  const tone = TONE[h.overall as Severity] ?? TONE.unknown;
  const s = h.snapshot ?? {};
  const app = s.app ?? {};

  const checkNow = async () => {
    setChecking(true);
    try {
      await runCheck();
      await qc.invalidateQueries({ queryKey: ["system-health"] });
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 pb-10 pt-2" data-system-health>
      {/* overall */}
      <Card className="flex items-center gap-3 p-4">
        <tone.Icon className={cn("h-8 w-8 shrink-0", tone.text)} aria-hidden />
        <div className="min-w-0 flex-1">
          <div className={cn("text-lg font-semibold", tone.text)}>{h.overall === "ok" ? "Everything's working" : tone.label}</div>
          <div className="text-xs text-muted-foreground">
            Checked {ago(h.at)} · {checks.filter((c) => c.severity === "ok").length} of {checks.length} healthy
            {checks.some((c) => c.severity === "unknown") ? ` · ${checks.filter((c) => c.severity === "unknown").length} not measured` : ""}
            {h.revision && h.revision !== "unknown" ? ` · release ${String(h.revision).slice(0, 7)}` : ""}
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={checkNow} disabled={checking} aria-label="Check now">
          {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
        </Button>
      </Card>

      {attention.length > 0 && (
        <section aria-label="Needs attention" className="space-y-2">
          <h2 className="px-1 text-sm font-semibold">Needs attention</h2>
          {attention.map((c) => (
            <Card key={c.key} className="p-3.5" data-attention={c.key}>
              <div className="flex items-start gap-2">
                <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", TONE[c.severity].dot)} aria-hidden />
                <div className="min-w-0 flex-1 text-sm">
                  <div className="font-medium">
                    {c.title} <span className={cn("text-xs font-normal", TONE[c.severity].text)}>· {TONE[c.severity].label}</span>
                  </div>
                  <div className="text-muted-foreground">{c.detail}</div>
                  {c.cause && <div className="mt-1.5 text-xs"><span className="font-medium">Likely cause:</span> {c.cause}</div>}
                  {c.action && <div className="mt-0.5 text-xs"><span className="font-medium">What to do:</span> {c.action}</div>}
                </div>
              </div>
            </Card>
          ))}
        </section>
      )}

      {/* every area, its checks */}
      <Card className="divide-y p-0">
        {AREAS.map(({ key, label }) => {
          const rows = checks.filter((c) => c.area === key);
          if (!rows.length) return null;
          return (
            <div key={key} className="p-3.5">
              <div className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</div>
              <ul className="space-y-1.5">
                {rows.map((c) => (
                  <li key={c.key} className="flex items-start gap-2 text-sm">
                    <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", TONE[c.severity].dot)} aria-label={TONE[c.severity].label} />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{c.title}</span>
                      <span className="block text-[13px] text-muted-foreground">{c.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </Card>

      {/* trends */}
      <Card className="p-3.5">
        <h2 className="mb-2 text-sm font-semibold">Last 14 days</h2>
        <div className="grid grid-cols-2 gap-3">
          <Trend label="Page load (p75)" values={(app.daily ?? []).map((d: any) => num(d.lcp_p75))} format={ms} />
          <Trend label="Saving (p75)" values={(app.daily ?? []).map((d: any) => num(d.save_p75))} format={ms} />
          <Trend label="App errors" values={(app.daily ?? []).map((d: any) => num(d.errors))} format={(v) => String(Math.round(v ?? 0))} />
          <Trend label="Failed requests" values={(app.daily ?? []).map((d: any) => num(d.failed_requests))} format={(v) => String(Math.round(v ?? 0))} />
          <Trend label="Database response" values={(s.history?.samples ?? []).map((d: any) => num(d.db_ms_p50))} format={ms} note="from the monitor's samples" />
          <Trend label="File storage" values={(s.history?.samples ?? []).map((d: any) => num(d.storage_bytes))} format={bytes} note="from the monitor's samples" />
        </div>
      </Card>

      <Detail title="Slowest saves (7 days)" empty="No saves measured yet." rows={(app.slow_saves ?? []).map((r: any) => [r.area, `${ms(num(r.p75))} p75 · ${r.n} saves${r.failed ? ` · ${r.failed} failed` : ""}`])} />
      <Detail title="Slowest screens (7 days)" empty="No screen moves measured yet." rows={(app.slow_screens ?? []).map((r: any) => [r.screen, `${ms(num(r.p75))} p75 · ${r.n} moves`])} />
      <Detail title="Top errors (24 hours)" empty="No app errors in the last day." rows={(app.top_errors ?? []).map((r: any) => [r.label, `${r.n}× · last ${ago(r.last_at)}`])} />
      <Detail title="Top failed requests (24 hours)" empty="No failed requests in the last day." rows={(app.top_failures ?? []).map((r: any) => [`${r.area} (${r.kind})`, `${r.n}×`])} />
      <Detail
        title="Slowest database queries"
        empty={Array.isArray(s.slow_statements) ? "Nothing slow recorded." : "Query statistics aren't available on this database."}
        rows={(Array.isArray(s.slow_statements) ? s.slow_statements : []).map((r: any) => [r.sql, `${ms(num(r.mean_ms))} avg · ${Number(r.calls).toLocaleString("en-US")} calls`])}
        mono
      />
      <Detail
        title="Scheduled jobs failing (24 hours)"
        empty={s.cron?.error ? "Job history isn't readable." : "No job failed in the last day."}
        rows={(s.cron?.failing ?? []).map((r: any) => [r.job, `${r.failed} failed · last ${ago(r.last_failed_at)}`])}
      />
      <Detail
        title="Workers"
        empty="No worker runs recorded."
        rows={(s.services?.workers ?? []).map((r: any) => [r.worker, `last run ${ago(r.last_run)}${r.last_error ? ` · ${r.last_error}` : ""}`])}
      />

      {/* infrastructure: use against what the plan includes (configured limits, labelled so) */}
      <Card className="p-3.5 text-sm">
        <h2 className="mb-2 font-semibold">Infrastructure</h2>
        <Meter label="Database" used={num(s.db?.bytes)} limit={PLAN_LIMITS.dbBytes} />
        <Meter label="File storage" used={num(s.storage?.bytes)} limit={PLAN_LIMITS.storageBytes} />
        <Meter label="Backups in R2 (database)" used={num(h.backups?.db?.bytes) != null ? num(h.backups.db.bytes)! * (h.backups.db.kept || 1) : null} limit={PLAN_LIMITS.r2FreeBytes} note="free tier" />
        <div className="mt-2 grid grid-cols-2 gap-1 text-[13px] text-muted-foreground">
          <span>Largest tables</span>
          <span className="text-right">{(s.db?.largest_tables ?? []).slice(0, 3).map((t: any) => `${t.table} ${bytes(t.bytes)}`).join(" · ") || "—"}</span>
          <span>Largest buckets</span>
          <span className="text-right">{(s.storage?.buckets ?? []).slice(0, 3).map((b: any) => `${b.bucket} ${bytes(b.bytes)}`).join(" · ") || "—"}</span>
          <span>AI spend (24 h)</span>
          <span className="text-right">${Number(s.services?.ai_24h?.cost_usd ?? 0).toFixed(2)} · <Link to="/admin/usage" className="underline">Usage &amp; spend</Link></span>
          <span>Database cache hits</span>
          <span className="text-right">{s.db?.cache_hit != null ? `${s.db.cache_hit}%` : "—"}</span>
        </div>
        <p className="mt-2 text-[11.5px] text-muted-foreground">
          Limits are what the plans include (Supabase Pro, Cloudflare R2), set in the app, not read from the providers. Hosting bills (Supabase, Cloudflare) aren't readable from here: see each provider's billing page.
        </p>
      </Card>

      {(s.services?.alerts ?? []).length > 0 && (
        <Detail title="Open system alerts" empty="" rows={(s.services.alerts as any[]).map((a) => [a.type.replace(/^system_/, ""), `${a.message} · since ${ago(a.since)}`])} />
      )}
      <p className="px-1 text-[11.5px] text-muted-foreground">
        Speeds and failures come from real visits (sampled, no personal data). The monitor checks every 15 minutes, opens an alert in{" "}
        <Link to="/admin/support-alerts" className="underline">Support alerts</Link> for anything that needs a look, closes it when it clears, and pushes the owner only when something is a problem.
      </p>
    </div>
  );
}

function num(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : (v as number);
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function Detail({ title, rows, empty, mono }: { title: string; rows: [string, string][]; empty: string; mono?: boolean }) {
  return (
    <Card className="p-3.5">
      <h2 className="mb-1.5 text-sm font-semibold">{title}</h2>
      {rows.length ? (
        <ul className="space-y-1.5">
          {rows.map(([a, b], i) => (
            <li key={i} className="text-[13px]">
              <div className={cn("break-words", mono && "font-mono text-[11.5px]")}>{a}</div>
              <div className="text-muted-foreground">{b}</div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[13px] text-muted-foreground">{empty}</p>
      )}
    </Card>
  );
}

function Meter({ label, used, limit, note }: { label: string; used: number | null; limit: number; note?: string }) {
  const pct = used == null ? null : Math.min(100, (used / limit) * 100);
  return (
    <div className="mb-2">
      <div className="flex justify-between text-[13px]">
        <span>{label}</span>
        <span className="text-muted-foreground">
          {used == null ? "Not read" : `${bytes(used)} of ${bytes(limit)}${note ? ` ${note}` : ""}`}
        </span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        {pct != null && <div className={cn("h-full rounded-full", pct >= 90 ? "bg-rose-500" : pct >= 70 ? "bg-amber-500" : "bg-foreground/60")} style={{ width: `${Math.max(pct, 1)}%` }} />}
      </div>
    </div>
  );
}

/** A small line of daily values (no chart library): the last value large, the line under it. */
function Trend({ label, values, format, note }: { label: string; values: (number | null)[]; format: (v: number | null) => string; note?: string }) {
  const pts = values.map((v, i) => [i, v] as const).filter(([, v]) => v != null) as [number, number][];
  const last = pts.at(-1)?.[1] ?? null;
  let path = "";
  if (pts.length >= 2) {
    const xs = values.length - 1 || 1;
    const max = Math.max(...pts.map(([, v]) => v));
    const min = Math.min(...pts.map(([, v]) => v));
    const span = max - min || 1;
    path = pts.map(([i, v], k) => `${k ? "L" : "M"}${((i / xs) * 100).toFixed(1)},${(28 - ((v - min) / span) * 24).toFixed(1)}`).join(" ");
  }
  return (
    <div className="min-w-0">
      <div className="truncate text-[12px] text-muted-foreground">{label}</div>
      <div className="text-sm font-semibold">{last == null ? "—" : format(last)}</div>
      {path ? (
        <svg viewBox="0 0 100 30" preserveAspectRatio="none" className="mt-0.5 h-7 w-full text-foreground/60" aria-hidden>
          <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
        </svg>
      ) : (
        <div className="mt-0.5 text-[11px] text-muted-foreground">{note ? `Builds up ${note}` : "Not enough days yet"}</div>
      )}
    </div>
  );
}
