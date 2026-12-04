import { useEffect, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Search, X, ArrowUpDown, SlidersHorizontal, ChevronRight, Star } from "lucide-react";
import { cn } from "@/lib/utils";
import type { DirectoryCounts } from "@/lib/clients-directory.functions";
import { serializeFilterKeys, toggleFilterKey, type DirectoryFilterKey } from "@/lib/clients-directory-filters";
import { ClientFilterRail, ActiveFilterSummary } from "./client-filter-rail";
import { ClientFilterSheet } from "./client-filter-sheet";
import type { FilterMatch } from "./clients-status";
import { SERVICE_KEYS, SERVICE_NAMES, type ServiceFilter } from "@/lib/client-service-organization";
import type { StarredMode } from "@/lib/clients-directory-starred";

export type Lifecycle = "active" | "archived" | "deactivated";
const LIFECYCLES: { v: Lifecycle; label: string }[] = [
  { v: "active", label: "Active" },
  { v: "archived", label: "Archived" },
  { v: "deactivated", label: "Deactivated" },
];

// Sort options intentionally limited to what the directory RPC supports.
// Labels re-worded to match the coach-first workflow, and kept short enough to show in full on a phone.
const SORTS: { v: string; label: string }[] = [
  { v: "name",      label: "Name (A–Z)" },
  { v: "recent",    label: "Recently Added" },
  { v: "activity",  label: "Recently Active" },
  { v: "attention", label: "Needs Attention" },
  { v: "ending",    label: "Program Ending" },
];

type Props = {
  search: string;
  coachingType: string;
  service: ServiceFilter;
  onServicePreference: (value: ServiceFilter) => void;
  onClear: () => void;
  coachId: string | null;
  coaches: { id: string; full_name: string | null }[];
  sort: string;
  isAdmin: boolean;
  /** Compact result count — only rendered when search/filters are active. */
  resultLabel?: string | null;
  /** The "what's missing / needs attention" filters switched on. */
  flags: DirectoryFilterKey[];
  /** Several filters: clients with any of them (default) or all of them. */
  match: FilterMatch;
  lifecycle: Lifecycle;
  counts: DirectoryCounts | undefined;
  /** How many clients the current filters show. */
  total: number;
  loading: boolean;
  /** The coach's own stars: only them, them first, or off (`?starred=`). */
  starred?: StarredMode | null;
  /** How many clients they've starred; null hides the Starred chip (someone who can't star and has none). */
  starredCount?: number | null;
};

export function ClientToolbar({
  search, coachingType, service, onServicePreference, onClear, coachId, coaches, sort, isAdmin, resultLabel, flags, match, lifecycle, counts, total, loading,
  starred = null, starredCount = null,
}: Props) {
  const navigate = useNavigate({ from: "/admin/clients/" });
  const [local, setLocal] = useState(search);
  const [sheetOpen, setSheetOpen] = useState(false);

  // Debounce search → URL
  useEffect(() => { setLocal(search); }, [search]);
  useEffect(() => {
    if (local === search) return;
    const t = setTimeout(() => {
      navigate({ search: (prev: any) => ({ ...prev, search: local || undefined, page: 1 }), resetScroll: false });
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local]);

  const set = (patch: Record<string, any>) =>
    navigate({ search: (prev: any) => ({ ...prev, ...patch, page: 1 }), resetScroll: false });

  // `status` is the older single-filter spelling of the URL; clearing it keeps a bookmarked
  // ?status=… link from reviving a filter the coach just switched off.
  const setFlags = (next: DirectoryFilterKey[]) =>
    set({ flags: serializeFilterKeys(next), status: undefined, ...(next.length < 2 ? { match: undefined } : {}) });
  const toggleFlag = (key: DirectoryFilterKey) => setFlags(toggleFilterKey(flags, key));
  const setMatch = (m: FilterMatch) => set({ match: m === "all" ? "all" : undefined });
  // Another tab (Active / Archived / Deactivated) starts with no filters.
  const setLifecycle = (v: Lifecycle) =>
    navigate({
      search: (prev: any) => ({
        ...prev,
        lifecycle: v === "active" ? undefined : v,
        status: "all",
        flags: undefined,
        match: undefined,
        page: 1,
      }),
      resetScroll: false,
    });

  // The chips have their own Clear in the line under them; this one is for everything else.
  const hasFilters =
    service !== "all" || !!search || (coachingType && coachingType !== "all") || !!coachId || sort !== "name";

  const activeCount =
    flags.length + (service !== "all" ? 1 : 0) + (coachingType && coachingType !== "all" ? 1 : 0) + (coachId ? 1 : 0) + (starred ? 1 : 0);
  const setStarred = (m: StarredMode | null) => set({ starred: m ?? undefined });
  const starChip =
    starredCount != null ? (
      <button
        type="button"
        aria-pressed={starred === "only"}
        title="Only the clients you've starred"
        onClick={() => setStarred(starred === "only" ? null : "only")}
        data-starred-chip
        className={cn(
          "inline-flex h-9 shrink-0 cursor-pointer touch-manipulation items-center gap-2 rounded-full border px-3 text-[13px] font-medium transition-colors",
          starred === "only"
            ? "border-foreground/40 bg-secondary text-foreground"
            : "border-border bg-card hover:border-foreground/25 hover:bg-accent/40",
        )}
      >
        <Star className={cn("h-3.5 w-3.5", starred === "only" && "fill-foreground")} aria-hidden />
        Starred
        <span className="tabular-nums text-muted-foreground">{starredCount}</span>
      </button>
    ) : null;

  return (
    <>
    <div className="sticky top-0 z-20 -mx-3 mb-2 border-b border-border/60 bg-background/95 px-3 py-2 backdrop-blur supports-[backdrop-filter]:bg-background/70 sm:mx-0 sm:rounded-lg sm:border">
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
        {/* Search — pinned first, full-width on mobile */}
        <div className="relative w-full sm:min-w-[14rem] sm:flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
          <Input
            value={local}
            onChange={(e) => setLocal(e.target.value)}
            placeholder="Search clients…"
            className="h-11 pl-9 pr-9"
            aria-label="Search clients"
          />
          {local && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setLocal("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        {/* Compact filter row — one horizontal line, no wrapping unless it must */}
        <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto sm:gap-2">
          <Select value={lifecycle} onValueChange={(v) => setLifecycle(v as Lifecycle)}>
            <SelectTrigger
              className={cn("h-11 w-20 shrink-0 font-semibold sm:w-[124px]", lifecycle !== "active" && "border-foreground/40")}
              aria-label="Which clients"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {LIFECYCLES.map((l) => <SelectItem key={l.v} value={l.v}>{l.label}</SelectItem>)}
            </SelectContent>
          </Select>

          <Select value={sort} onValueChange={(v) => set({ sort: v })}>
            <SelectTrigger className="h-11 w-24 shrink-0 sm:w-[190px]" aria-label="Sort by">
              <ArrowUpDown className="mr-2 hidden h-4 w-4 sm:inline" aria-hidden />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SORTS.map((s) => <SelectItem key={s.v} value={s.v}>{s.label}</SelectItem>)}
            </SelectContent>
          </Select>

          {/* Phones: just the icon (and its count), so Active, Sort and Filters fit on one line. */}
          <Button
            variant="outline"
            size="sm"
            className={cn("relative h-11 min-w-11 shrink-0 gap-1.5 px-2.5 sm:px-3", activeCount > 0 && "border-foreground/40")}
            aria-label={activeCount > 0 ? `Filters, ${activeCount} on` : "Filters"}
            onClick={() => setSheetOpen(true)}
          >
            <SlidersHorizontal className="h-4 w-4" />
            <span className="hidden sm:inline">Filters</span>
            {activeCount > 0 && (
              <span className="inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-foreground px-1 text-[10px] font-bold text-background">
                {activeCount}
              </span>
            )}
          </Button>

          <Select value={service} onValueChange={(v: ServiceFilter) => {
            onServicePreference(v);
            void set({ service: v === "all" ? undefined : v });
          }}>
            <SelectTrigger className={cn("h-11 w-24 shrink-0 gap-1 sm:w-auto sm:max-w-48", service !== "all" && "border-foreground/40")} aria-label="Filter by service">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All services</SelectItem>
              <SelectItem value="free">Free Membership</SelectItem>
              {SERVICE_KEYS.map((key) => <SelectItem key={key} value={key}>{SERVICE_NAMES[key]}</SelectItem>)}
            </SelectContent>
          </Select>

          {hasFilters && (
            <Button
              variant="ghost"
              size="sm"
              className="h-11 shrink-0 px-2"
              onClick={onClear}
            >
              Clear
            </Button>
          )}

          {resultLabel && (
            <div className="ml-auto whitespace-nowrap text-xs text-muted-foreground">{resultLabel}</div>
          )}
        </div>
      </div>
    </div>

    <ClientFilterRail flags={flags} counts={counts} onToggle={toggleFlag} leading={starChip} />
    <ActiveFilterSummary
      flags={flags}
      match={match}
      total={total}
      all={counts?.all}
      loading={loading}
      onMatch={setMatch}
      onClear={() => setFlags([])}
      extra={
        // The bulk "remind everyone unsigned" already lives on the Agreements page.
        isAdmin && flags.includes("no_contract") ? (
          <Link
            to="/admin/coaching-agreements"
            className="mt-2.5 inline-flex items-center gap-0.5 text-xs font-medium text-primary hover:underline"
          >
            Remind everyone who hasn't signed, on the Agreements page
            <ChevronRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        ) : null
      }
    />
    <ClientFilterSheet
      open={sheetOpen}
      onOpenChange={setSheetOpen}
      flags={flags}
      match={match}
      onMatch={setMatch}
      counts={counts}
      total={total}
      loading={loading}
      coachingType={coachingType}
      coachId={coachId}
      coaches={coaches}
      isAdmin={isAdmin}
      onToggleFlag={toggleFlag}
      onChange={set}
      starred={starredCount != null ? starred : undefined}
      onStarred={setStarred}
      onClearAll={() => {
        onServicePreference("all");
        void set({ flags: undefined, status: undefined, match: undefined, coachingType: undefined, coachId: undefined, starred: undefined, service: undefined });
      }}
    />
    </>
  );
}
