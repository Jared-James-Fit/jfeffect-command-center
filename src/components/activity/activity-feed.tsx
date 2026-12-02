/**
 * An account's activity history (or every account's, for the admin): what
 * changed, who did it (a person, the client, Cleo, an automation), whether it
 * was checked, and a way to the record. One list, searchable, by day; a row
 * opens to its before → after. Read through activity_feed() with the person's
 * own login, so it only ever shows what they may see.
 */
import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowUpRight, ChevronDown, Cog, Search, ShieldCheck, User, UserRound, Zap } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { CleoMark } from "@/components/summer/cleo-mark";
import { EmptyState, ErrorState } from "@/components/loading/load-states";
import { ListSkeleton } from "@/components/loading/skeletons";
import { TaskChangeList } from "@/components/task-run/task-progress";
import { cn } from "@/lib/utils";
import { getActivityFeed, type ActivityPage } from "@/lib/activity/activity.functions";
import { ACTIVITY_FILTERS, activityLink, activityTitle, groupByDay, statusWord, viaWord, type ActivityFilter, type ActivityRow } from "@/lib/activity/activity";

const PAGE = 30;

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function ActivityFeed({
  clientId,
  onOpen,
  showClient = false,
  initialFilter = "all",
}: {
  /** One account's history; null for every account (the admin). */
  clientId: string | null;
  /** Opens an in-app path (a sheet closes first, say). */
  onOpen?: (href: string) => void;
  /** Say whose account each row is (the admin's list across accounts). */
  showClient?: boolean;
  initialFilter?: ActivityFilter;
}) {
  const load = useServerFn(getActivityFeed);
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<ActivityFilter>(initialFilter);
  const search = useDebounced(q.trim());
  const query = useInfiniteQuery({
    queryKey: ["activity-feed", clientId, search, filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => load({ data: { clientId, q: search || undefined, filter, before: pageParam ?? undefined, limit: PAGE } }) as Promise<ActivityPage>,
    getNextPageParam: (last) => (last.more && last.rows.length ? last.rows[last.rows.length - 1].at : null),
    staleTime: 20_000,
  });
  const rows = useMemo(() => (query.data?.pages ?? []).flatMap((p) => p.rows), [query.data]);
  const unavailable = query.data?.pages?.[0]?.unavailable;
  const groups = useMemo(() => groupByDay(rows), [rows]);

  return (
    <div className="space-y-3" data-activity-feed>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search changes, exercises, people" className="h-10 pl-9" aria-label="Search activity" />
      </div>
      <div className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5" role="tablist" aria-label="Filter activity">
        {ACTIVITY_FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            role="tab"
            aria-selected={filter === f.key}
            onClick={() => setFilter(f.key)}
            className={cn(
              "h-8 shrink-0 rounded-full border px-3 text-xs font-medium transition-colors",
              filter === f.key ? "border-foreground bg-foreground text-background" : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {f.label}
          </button>
        ))}
      </div>

      {query.status === "pending" ? (
        <ListSkeleton rows={5} label="Loading activity" />
      ) : query.status === "error" && !rows.length ? (
        <ErrorState error={query.error} what="the activity history" onRetry={() => query.refetch()} retrying={query.isFetching} />
      ) : unavailable ? (
        <EmptyState title="Activity history is almost ready" detail="It shows here once the latest database update is applied." />
      ) : !rows.length ? (
        <EmptyState title={search || filter !== "all" ? "Nothing matches" : "No changes recorded yet"} detail={search || filter !== "all" ? "Try other words or another filter." : "Changes to programs, nutrition, cardio, the schedule, goals and the account show here as they happen."} />
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <section key={g.day} aria-label={g.label}>
              <h3 className="mb-1.5 text-xs font-semibold text-muted-foreground">{g.label}</h3>
              <ul className="divide-y rounded-2xl border">
                {g.rows.map((r) => (
                  <ActivityItem key={r.id} row={r} showClient={showClient} onOpen={onOpen} />
                ))}
              </ul>
            </section>
          ))}
          {query.hasNextPage && (
            <Button variant="outline" className="w-full" loading={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
              Show earlier
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function ViaIcon({ via }: { via: string }) {
  if (via === "cleo") return <CleoMark size={16} />;
  if (via === "client") return <UserRound className="h-4 w-4" />;
  if (via === "automation") return <Zap className="h-4 w-4" />;
  if (via === "system") return <Cog className="h-4 w-4" />;
  return <User className="h-4 w-4" />;
}

function ActivityItem({ row, showClient, onOpen }: { row: ActivityRow; showClient: boolean; onOpen?: (href: string) => void }) {
  const [open, setOpen] = useState(false);
  const status = statusWord(row);
  const link = activityLink(row);
  const time = new Date(row.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const hasMore = !!(row.changes?.length || (row.detail && row.detail.length > 90) || link);
  return (
    <li data-activity-row={row.kind}>
      <button type="button" className="flex w-full items-start gap-3 px-3 py-2.5 text-left" onClick={() => hasMore && setOpen((o) => !o)} aria-expanded={hasMore ? open : undefined}>
        <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <ViaIcon via={row.via} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-medium">{activityTitle(row)}</span>
            <span className="shrink-0 text-[11px] text-muted-foreground">{time}</span>
          </span>
          {row.detail && <span className={cn("block text-xs text-muted-foreground", !open && "line-clamp-1")}>{row.detail}</span>}
          <span className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-muted-foreground">
            {showClient && row.client_name && <span className="font-medium text-foreground">{row.client_name}</span>}
            {showClient && row.client_name && <span aria-hidden>·</span>}
            <span>{viaWord(row)}</span>
            {status && (
              <>
                <span aria-hidden>·</span>
                <span
                  className={cn(
                    "inline-flex items-center gap-0.5",
                    row.status === "failed" ? "text-destructive" : row.status === "partial" ? "text-amber-700 dark:text-amber-400" : row.verification === "verified" ? "text-emerald-700 dark:text-emerald-400" : "",
                  )}
                >
                  {row.verification === "verified" && <ShieldCheck className="h-3 w-3" />}
                  {status}
                </span>
              </>
            )}
          </span>
        </span>
        {hasMore && <ChevronDown className={cn("mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />}
      </button>
      {open && (
        <div className="space-y-2 px-3 pb-3 pl-[3.25rem]">
          <TaskChangeList changes={row.changes} initial={8} />
          {link && onOpen && (
            <Button size="sm" variant="outline" className="h-8" onClick={() => onOpen(link.href)}>
              {link.label} <ArrowUpRight className="ml-1 h-3.5 w-3.5" />
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
