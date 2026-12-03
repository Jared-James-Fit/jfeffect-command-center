/**
 * Small neutral pickers for Forms → Agreements: a filter chip, a row of
 * choices (one picked) and a segmented switch. The one picked is neutral
 * (bg-secondary), never the brand red (AGENTS.md, one design system).
 */
import type { ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

/** A chip that's on or off (a filter, or one of several picked). */
export function Chip({
  on,
  onClick,
  children,
  disabled,
  check,
  className,
}: {
  on: boolean;
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean;
  /** Show a tick while it's on (a pick from several, not a filter). */
  check?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-[13px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
        on
          ? "border-foreground/25 bg-secondary text-foreground"
          : "border-border bg-background text-muted-foreground hover:bg-muted hover:text-foreground",
        className,
      )}
    >
      {check && on && <Check className="h-3.5 w-3.5" aria-hidden />}
      {children}
    </button>
  );
}

/** One of a few views or modes, side by side. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  className,
}: {
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (v: T) => void;
  label: string;
  className?: string;
}) {
  return (
    <div role="tablist" aria-label={label} className={cn("flex gap-1 overflow-x-auto", className)}>
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "h-10 shrink-0 whitespace-nowrap rounded-md px-3 text-[14px] font-medium transition-colors",
              active
                ? "bg-secondary text-foreground"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
