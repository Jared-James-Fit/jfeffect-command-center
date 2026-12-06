import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { MACRO_COLOR, formatKcal, kcalShares, toMacroNumber } from "./macro-palette";

type Num = number | string | null | undefined;

/** A secondary target shown under the ring (fibre, water, sleep…). */
export type TargetExtra = {
  label: string;
  value: string;
  /** Small line under the label, e.g. who set it. */
  note?: string;
  /** Makes the row tappable (e.g. edit the water target). */
  onClick?: () => void;
};

/**
 * Daily targets as one picture: a calorie ring split by where the calories
 * come from (protein / carbs / fat), the grams beside it, and the secondary
 * targets underneath. Used by the client and the member nutrition pages.
 */
export function MacroTargetsChart({
  calories,
  protein,
  carbs,
  fats,
  fibre,
  water,
  steps,
  extras: extrasOverride,
  voice = "client",
  compact = false,
  className,
}: {
  calories?: Num;
  protein?: Num;
  carbs?: Num;
  fats?: Num;
  fibre?: Num;
  water?: string | null;
  /** The day's step target. */
  steps?: Num;
  /** Replaces the default fibre / water row. */
  extras?: TargetExtra[];
  /** Who's reading: the coach's copy says "The macros", the client's "Your macros". */
  voice?: "client" | "coach";
  compact?: boolean;
  className?: string;
}) {
  const p = toMacroNumber(protein);
  const c = toMacroNumber(carbs);
  const f = toMacroNumber(fats);
  const target = toMacroNumber(calories);
  const fib = toMacroNumber(fibre);
  const waterText = water && String(water).trim() ? String(water).trim() : null;

  const hasMacros = p != null && c != null && f != null;
  const split = hasMacros && (p > 0 || c > 0 || f > 0)
    ? kcalShares(p, c, f)
    : null;
  const centerKcal = target ?? (split && split.kcal > 0 ? split.kcal : null);
  // only worth saying when the macros don't add up: more than 5% off the target
  const mismatch =
    !!split && target != null && target > 0 && split.kcal > 0 && Math.abs(target - split.kcal) > target * 0.05;

  const rows = [
    { key: "protein", label: "Protein", grams: p, color: MACRO_COLOR.protein },
    { key: "carbs", label: "Carbs", grams: c, color: MACRO_COLOR.carbs },
    { key: "fats", label: "Fat", grams: f, color: MACRO_COLOR.fats },
  ].map((r, i) => ({ ...r, share: split?.shares[i] ?? 0, pct: split?.pcts[i] ?? null }));

  const extras: TargetExtra[] =
    extrasOverride ??
    ([
      fib != null ? { label: "Fibre", value: `${fib} g` } : null,
      waterText ? { label: "Water", value: waterText } : null,
      toMacroNumber(steps) ? { label: "Steps", value: Number(toMacroNumber(steps)).toLocaleString() } : null,
    ].filter(Boolean) as TargetExtra[]);

  if (compact) {
    return (
      <div className={cn("space-y-3", className)}>
        <div className="flex items-baseline gap-1.5">
          <span className="text-3xl font-bold leading-none tracking-tight tabular-nums">{centerKcal != null ? formatKcal(centerKcal) : "—"}</span>
          <span className="text-sm font-medium text-muted-foreground">{target == null && centerKcal != null ? "kcal from macros" : "kcal"}</span>
        </div>
        <dl className="grid grid-cols-3 gap-2 sm:gap-3" aria-label="Macronutrient targets and percentage of macro calories">
          {rows.map((r) => (
            <div key={r.key} className="border-l-2 pl-2" style={{ borderColor: r.color }}>
              <dt className="text-xs text-muted-foreground">{r.label}</dt>
              <dd className="text-base font-semibold tabular-nums">{r.grams != null ? `${r.grams} g` : "—"}</dd>
              {r.pct != null && <dd className="text-xs leading-5 text-muted-foreground tabular-nums">{r.pct}%<span className="sr-only"> of macro calories</span></dd>}
            </div>
          ))}
        </dl>
        {extras.length > 0 && (
          <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {extras.map((extra) => (
              <div key={extra.label} className="flex items-center gap-1">
                <dt className="text-muted-foreground">{extra.label}</dt>
                <dd className="font-medium tabular-nums">
                  {extra.onClick ? (
                    <button
                      type="button"
                      aria-label={`${extra.label} target, ${extra.value}${extra.note ? ", " + extra.note : ""}`}
                      onClick={extra.onClick}
                      className="inline-flex min-h-11 items-center gap-1 rounded px-1 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {extra.value}<ChevronRight className="size-3" aria-hidden />
                    </button>
                  ) : extra.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
        {mismatch && split && <p className="text-xs text-muted-foreground">Your macros add up to {formatKcal(split.kcal)} kcal.</p>}
      </div>
    );
  }

  return (
    <div className={cn("space-y-4", className)}>
      <div className="flex items-center gap-5">
        <MacroRing
          segments={rows.map((r) => ({ key: r.key, share: r.share, color: r.color }))}
          label={
            split
              ? `Calories: ${rows.map((r) => `${r.label} ${r.pct}%`).join(", ")}`
              : "Calorie target"
          }
        >
          <div className="text-[28px] font-bold leading-none tracking-tight tabular-nums">
            {centerKcal != null ? formatKcal(centerKcal) : "—"}
          </div>
          <div className="mt-1 text-xs font-medium text-muted-foreground">kcal</div>
        </MacroRing>

        <ul className="min-w-0 flex-1 space-y-3">
          {rows.map((r) => (
            <li key={r.key} className="flex items-stretch gap-3">
              <span
                aria-hidden
                className="w-1 shrink-0 rounded-full"
                style={{ backgroundColor: r.color }}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-2 text-xs text-muted-foreground">
                  <span>{r.label}</span>
                  {r.pct != null && <span className="tabular-nums">{r.pct}%</span>}
                </div>
                <div className="text-xl font-bold leading-tight tabular-nums">
                  {r.grams ?? "—"}
                  {r.grams != null && (
                    <span className="ml-0.5 text-sm font-semibold text-muted-foreground">g</span>
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>

      {extras.length > 0 && (
        <div
          className={cn(
            // hairlines from the gap, so 3 items (Fibre, Water, Steps) read as a clean grid, the odd one full width
            "grid gap-px overflow-hidden rounded-xl border border-border bg-border",
            extras.length > 1 ? "grid-cols-2" : "grid-cols-1",
          )}
        >
          {extras.map((x, i) => {
            const span = extras.length > 1 && extras.length % 2 === 1 && i === extras.length - 1 ? "col-span-2" : "";
            const body = (
              <>
                <span className="min-w-0">
                  <span className="block text-xs text-muted-foreground">{x.label}</span>
                  {x.note && (
                    <span className="block truncate text-[11px] text-muted-foreground/80">
                      {x.note}
                    </span>
                  )}
                </span>
                <span className="flex shrink-0 items-center gap-1 text-base font-bold tabular-nums">
                  {x.value}
                  {x.onClick && (
                    <ChevronRight aria-hidden className="h-4 w-4 text-muted-foreground" />
                  )}
                </span>
              </>
            );
            return x.onClick ? (
              <button
                key={x.label}
                type="button"
                onClick={x.onClick}
                className={cn("flex items-center justify-between gap-2 bg-card px-4 py-3 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:bg-muted", span)}
              >
                {body}
              </button>
            ) : (
              <div key={x.label} className={cn("flex items-center justify-between gap-2 bg-card px-4 py-3", span)}>
                {body}
              </div>
            );
          })}
        </div>
      )}

      {mismatch && split && (
        <p className="text-xs text-muted-foreground">
          {voice === "coach" ? "The macros add up to" : "Your macros add up to"} {formatKcal(split.kcal)} kcal.
        </p>
      )}
    </div>
  );
}

const R = 52;
const STROKE = 11;
const CIRC = 2 * Math.PI * R;
const GAP = 3.5;

function prefersReducedMotion() {
  try {
    return (
      typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

/** Donut with gaps between segments; draws itself in once on mount. */
export function MacroRing({
  segments,
  label,
  size = 132,
  children,
}: {
  segments: { key: string; share: number; color: string }[];
  label: string;
  size?: number;
  children?: ReactNode;
}) {
  const [drawn, setDrawn] = useState(prefersReducedMotion);
  useEffect(() => {
    if (drawn) return;
    const id = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(id);
  }, [drawn]);

  const visible = segments.filter((s) => s.share > 0);
  const gap = visible.length > 1 ? GAP : 0;
  let offset = 0;

  return (
    <div
      className="relative shrink-0"
      style={{ width: size, height: size }}
      role="img"
      aria-label={label}
    >
      <svg viewBox="0 0 120 120" className="block h-full w-full -rotate-90" aria-hidden>
        <circle
          cx="60"
          cy="60"
          r={R}
          fill="none"
          stroke="var(--secondary)"
          strokeWidth={STROKE}
          opacity={visible.length ? 0.6 : 1}
        />
        {segments.map((s) => {
          const span = s.share * CIRC;
          const len = s.share > 0 ? Math.max(span - gap, 0.5) : 0;
          const start = offset + (visible.length > 1 ? gap / 2 : 0);
          offset += span;
          return (
            <circle
              key={s.key}
              cx="60"
              cy="60"
              r={R}
              fill="none"
              stroke={s.color}
              strokeWidth={STROKE}
              strokeDasharray={`${drawn ? len : 0} ${CIRC}`}
              strokeDashoffset={-start}
              className="transition-[stroke-dasharray,stroke-dashoffset] duration-700 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            />
          );
        })}
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center">
        <div>{children}</div>
      </div>
    </div>
  );
}
