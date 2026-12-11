import { ArrowUpRight, CheckCircle2, ChevronDown, Target } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatLeaguePoints } from "@/lib/league-points";
import type { LeagueRow } from "@/lib/league-boost";
import { POINT_SOURCES, coachFocus, pointsBySource, rivalGamePlan } from "@/lib/league-insights";

type Row = Parameters<typeof pointsBySource>[0];

/**
 * Where a row's points come from: one thin stacked bar, its length relative
 * to the board leader so the gap between rows is visible too.
 */
export function PointsBar({ row, max, className }: { row: Row; max: number; className?: string }) {
  const p = pointsBySource(row);
  const total = POINT_SOURCES.reduce((n, s) => n + p[s.key], 0);
  if (total <= 0 || max <= 0) return null;
  const parts = POINT_SOURCES.filter((s) => p[s.key] > 0);
  const label = parts.map((s) => `${s.label} ${formatLeaguePoints(p[s.key])}`).join(", ");
  return (
    <div className={cn("h-1.5 w-full", className)} role="img" aria-label={`Points: ${label}`}>
      <div className="flex h-full gap-[2px]" style={{ width: `${Math.min(100, (total / max) * 100)}%` }}>
        {parts.map((s) => (
          <span key={s.key} className={cn("h-full rounded-full", s.color)} style={{ flexGrow: p[s.key], flexBasis: 0 }} />
        ))}
      </div>
    </div>
  );
}

/** Legend for the bars: only the sources someone on the board actually scored. */
export function PointsLegend({ rows }: { rows: Row[] }) {
  const present = POINT_SOURCES.filter((s) => rows.some((r) => pointsBySource(r)[s.key] > 0));
  if (present.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[10px] font-semibold text-muted-foreground">
      <span className="font-medium">Points from</span>
      {present.map((s) => (
        <span key={s.key} className="inline-flex items-center gap-1">
          <span className={cn("h-2 w-2 rounded-full", s.color)} />
          {s.label}
        </span>
      ))}
    </div>
  );
}

/** Rival comparison: the score, one strength, one opportunity and the next
 * two actions. Raw scoring details stay available without dominating the view.
 */
export function VsCard({ me, them, themName, live = false }: { me: LeagueRow; them: LeagueRow; themName: string; live?: boolean }) {
  const a = pointsBySource(me);
  const b = pointsBySource(them);
  const rows = POINT_SOURCES.filter((source) => a[source.key] > 0 || b[source.key] > 0);
  const { gap, strength, opportunity, moves, potential, impact, boost } = rivalGamePlan(me, them);
  const first = themName.trim().split(/\s+/)[0] || "Rival";
  const gapLabel = gap > 0 ? "behind" : gap < 0 ? "ahead" : "tied on points";
  const rank = (row: LeagueRow) => row.rank == null ? "" : `#${row.rank} · `;
  return (
    <div className="space-y-3" data-rival-game-plan>
      <section className="overflow-hidden rounded-2xl border bg-card" aria-label="League matchup">
        <div className="px-4 pb-4 pt-4 text-center">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Head to head · League points</p>
          <p className="mt-2 flex flex-wrap items-baseline justify-center gap-x-1.5 text-[clamp(1.5rem,7vw,2.25rem)] font-bold leading-tight tracking-tight tabular-nums">
            {gap !== 0 && <span>{formatLeaguePoints(Math.abs(gap))}</span>}
            <span className={cn("text-lg font-semibold tracking-normal", gap < 0 ? "text-success" : "text-foreground")}>{gap === 0 ? "Tied on points" : `pts ${gapLabel}`}</span>
          </p>
          <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3 rounded-xl bg-muted/50 px-3 py-3">
            <div className="min-w-0 text-left">
              <p className="truncate text-xs font-medium text-muted-foreground">{rank(me)}You</p>
              <p className="mt-1 text-2xl font-bold leading-none tabular-nums">{formatLeaguePoints(me.total_points)}</p>
            </div>
            <span className="text-[10px] font-semibold uppercase text-muted-foreground">vs</span>
            <div className="min-w-0 text-right">
              <p className="truncate text-xs font-medium text-muted-foreground">{rank(them)}{first}</p>
              <p className="mt-1 text-2xl font-bold leading-none tabular-nums">{formatLeaguePoints(them.total_points)}</p>
            </div>
          </div>
        </div>
        {(strength || opportunity) && <div className="divide-y divide-border/60 border-t">
          {strength && <div className="flex items-start gap-3 px-4 py-3">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
            <div className="min-w-0">
              <p className="text-xs font-medium text-muted-foreground">What you're doing well</p>
              <p className="mt-0.5 text-sm font-semibold">{strength.title}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{strength.detail}</p>
            </div>
          </div>}
          {opportunity && <div className="flex items-start gap-3 px-4 py-3">
            <Target className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0">
              <p className="text-xs font-medium text-muted-foreground">Biggest {live ? "opportunity" : "gap"}</p>
              <p className="mt-0.5 text-sm font-semibold">{opportunity.title}</p>
              <p className="mt-0.5 text-xs text-muted-foreground">{opportunity.detail}</p>
            </div>
          </div>}
        </div>}
      </section>

      {live && (moves.length > 0 || boost) && (
        <section className="rounded-2xl border bg-card p-4" aria-label="Your game plan">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-base font-bold">{gap > 0 ? "Your game plan" : gap === 0 ? "Take the lead" : "Keep your edge"}</h3>
            {potential > 0 && <span className="shrink-0 text-sm font-bold tabular-nums text-success">Up to +{formatLeaguePoints(potential)} pts</span>}
          </div>
          <p className="mt-1 text-xs leading-snug text-muted-foreground">Stick to your plan. Make the next eligible actions count.</p>
          <ol className="mt-3 divide-y divide-border/60">
            {moves.map((move, i) => (
              <li key={move.key} className="flex items-start gap-2.5 py-3 first:pt-1 last:pb-1">
                <span aria-hidden className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-bold tabular-nums">{i + 1}</span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm font-semibold leading-snug">{move.title}</p>
                    <span className="shrink-0 text-sm font-bold tabular-nums text-success">+{formatLeaguePoints(move.points)}</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{move.detail}</p>
                </div>
              </li>
            ))}
          </ol>
          {impact && <div className="mt-3 flex items-start gap-2 rounded-xl bg-muted/60 px-3 py-3">
            <ArrowUpRight className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            <div className="min-w-0">
              <p className="text-sm font-semibold tabular-nums">Potential position: {impact}</p>
              <p className="mt-1 text-xs leading-snug text-muted-foreground">If these actions earn points and {first}'s score stays the same. Ties follow League rules.</p>
            </div>
          </div>}
          {boost && <div className="mt-3 border-t pt-3">
            <p className="text-sm font-semibold">{boost.title}</p>
            <p className="mt-1 text-xs leading-snug text-muted-foreground">{boost.detail}</p>
          </div>}
        </section>
      )}

      {rows.length > 0 && <details className="group rounded-2xl border bg-card">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 px-4 text-sm font-semibold [&::-webkit-details-marker]:hidden">
          Full points breakdown
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="border-t px-4 py-3">
          <div className="mb-2 grid grid-cols-[1fr_auto_auto] items-center gap-3 text-xs text-muted-foreground">
            <span>Source</span><span className="w-12 text-right">You</span><span className="w-12 truncate text-right">{first}</span>
          </div>
          <ul className="divide-y divide-border/60">
            {rows.map((source) => {
              const mine = a[source.key];
              const theirs = b[source.key];
              return <li key={source.key} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 py-2.5 text-sm tabular-nums">
                <span className="flex min-w-0 items-center gap-2"><span className={cn("size-2 shrink-0 rounded-full", source.color)} aria-hidden /><span className="min-w-0">{source.label}</span></span>
                <span className={cn("w-12 text-right", mine > theirs && "font-bold text-success")}>{formatLeaguePoints(mine)}</span>
                <span className={cn("w-12 text-right", theirs > mine && "font-semibold")}>{formatLeaguePoints(theirs)}</span>
              </li>;
            })}
          </ul>
        </div>
      </details>}
    </div>
  );
}

type FocusRow = Parameters<typeof coachFocus>[0];

/** The coach's 1–2 highest-value moves for the rest of the month. */
export function CoachFocus({ me, title = "Coach's focus", className }: { me: FocusRow | LeagueRow; title?: string; className?: string }) {
  const tips = coachFocus(me);
  if (tips.length === 0) return null;
  return (
    <div className={cn("rounded-xl border bg-background p-3", className)}>
      <div className="flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
        <Target className="h-3.5 w-3.5" /> {title}
      </div>
      <ol className="mt-2 space-y-2.5">
        {tips.map((t, i) => (
          <li key={t.key} className="flex gap-2.5">
            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-foreground">{i + 1}</span>
            <div className="min-w-0">
              <div className="text-sm font-semibold leading-tight">{t.title}</div>
              <div className="mt-0.5 text-xs leading-snug text-muted-foreground">{t.detail}</div>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}
