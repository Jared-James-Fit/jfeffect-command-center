/**
 * The Control Center's small shared pieces: a setting row with its help and
 * recommended value, and a neutral segmented choice (the design system's
 * in-page switch: the picked one neutral and firm, never the brand red).
 */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function SettingRow({ title, help, recommended, children, id }: { title: string; help?: ReactNode; recommended?: string | null; children: ReactNode; id?: string }) {
  return (
    <div className="space-y-2 py-3" data-cleo-setting={id}>
      <div className="min-w-0">
        <div className="text-[15px] font-medium">{title}</div>
        {help ? <div className="text-[12.5px] leading-snug text-muted-foreground">{help}</div> : null}
      </div>
      {children}
      {recommended ? <div className="text-[11.5px] text-muted-foreground">Recommended: {recommended}</div> : null}
    </div>
  );
}

export function Choice<T extends string>({ value, options, onChange, disabled, ariaLabel }: { value: T; options: Array<{ value: T; label: string; hint?: string }>; onChange: (v: T) => void; disabled?: boolean; ariaLabel: string }) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex flex-wrap gap-1.5">
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            title={o.hint}
            className={cn(
              "min-h-10 cursor-pointer rounded-lg border px-3 py-1.5 text-left text-[13.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-60",
              on ? "border-foreground/30 bg-secondary font-medium text-foreground" : "border-border text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {o.label}
            {o.hint && on ? <span className="mt-0.5 block text-[11.5px] font-normal text-muted-foreground">{o.hint}</span> : null}
          </button>
        );
      })}
    </div>
  );
}

export function RiskTag({ risk }: { risk: string }) {
  const tone =
    risk === "low"
      ? "text-muted-foreground"
      : risk === "financial" || risk === "destructive"
      ? "text-destructive"
      : "text-amber-700 dark:text-amber-400";
  const label: Record<string, string> = { low: "Low risk", medium: "Client data", external: "Reaches a person", financial: "Money", destructive: "Removes", config: "Cleo's settings" };
  return <span className={cn("shrink-0 text-[11px] font-medium", tone)}>{label[risk] ?? risk}</span>;
}

export function when(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
