/**
 * Competition handling in account management (Nov 26 2026): every athlete a
 * coach is handling at a meet, by where it stands (Invited, Onboarding,
 * Preparing, Ready, Completed, Cancelled), with the account it's on (coaching,
 * member, no login yet), the meet, and the payment. One folded row until it's
 * opened; nothing when nobody's ever been handled. Every card is the same
 * ClientRow rendered by the parent. Handling is a service on the athlete's
 * permanent account, so the account itself stays where it is in its own list.
 */
import { useEffect, useState, type ReactNode } from "react";
import { ChevronDown, Trophy } from "lucide-react";
import type { DirectoryRow } from "@/lib/clients-directory.functions";
import { belongsInHandling, type HandlingView } from "@/lib/clients-directory-services";
import { HANDLING_FILTERS, HANDLING_WORD } from "@/lib/competition/handling";
import { cn } from "@/lib/utils";

export function HandlingDirectory({ search = "", rows, filter, onFilter, renderClientRow }: {
  search?: string;
  rows: DirectoryRow[];
  filter: HandlingView;
  onFilter: (view: HandlingView) => void;
  renderClientRow: (row: DirectoryRow) => ReactNode;
}) {
  const [open, setOpen] = useState<boolean | null>(null);
  useEffect(() => {
    try {
      const stored = window.localStorage.getItem("jf:handling-directory-open");
      if (stored === "true" || stored === "false") setOpen(stored === "true");
    } catch { /* Private browsing: use the default. */ }
  }, []);
  if (!rows.length) return null;
  const counts = Object.fromEntries(HANDLING_FILTERS.map(({ key }) =>
    [key, rows.filter((r) => belongsInHandling(r, key)).length]));
  const date = (r: DirectoryRow) => (r.handling ?? [])
    .filter((h) => filter === "active" ? h.active : h.status === filter)
    .map((h) => h.date ?? "9999").sort()[0] ?? "9999";
  const shown = rows.filter((r) => belongsInHandling(r, filter)).sort((a, b) => date(a).localeCompare(date(b)));
  const expanded = !!search.trim() || (open ?? counts.active > 0);
  const summary = (["invited", "onboarding", "preparing", "ready"] as const)
    .filter((k) => counts[k])
    .map((k) => `${counts[k]} ${HANDLING_WORD[k].toLowerCase()}`)
    .join(" · ");
  return (
    <section className="rounded-2xl border border-border bg-card" data-handling-directory>
      <button type="button" aria-expanded={expanded} onClick={() => {
        const next = !expanded;
        setOpen(next);
        try { window.localStorage.setItem("jf:handling-directory-open", String(next)); } catch { /* optional */ }
      }} className="flex w-full items-center gap-3 px-4 py-3 text-left">
        <Trophy className="h-4 w-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="text-[14.5px] font-medium">Competition handling</span>
          <span className="block truncate text-[12.5px] text-muted-foreground">{summary || (counts.active ? `${counts.active} active` : "Nothing active")}</span>
        </span>
        <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", expanded && "rotate-180")} />
      </button>
      {expanded ? (
        <div className="border-t border-border px-2 pb-2">
          <div className="flex gap-1 overflow-x-auto px-2 py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {HANDLING_FILTERS.filter((f) => f.key === "active" || counts[f.key] > 0 || f.key === filter).map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => onFilter(f.key)}
                aria-pressed={filter === f.key}
                className={cn(
                  "h-8 shrink-0 rounded-full border px-3 text-[12.5px]",
                  filter === f.key ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground",
                )}
                data-handling-filter={f.key}
              >
                {f.label} {counts[f.key] ?? 0}
              </button>
            ))}
          </div>
          {shown.length ? (
            <ul className="space-y-2">{shown.map(renderClientRow)}</ul>
          ) : (
            <p className="px-2 py-3 text-[13px] text-muted-foreground">Nobody here.</p>
          )}
        </div>
      ) : null}
    </section>
  );
}
