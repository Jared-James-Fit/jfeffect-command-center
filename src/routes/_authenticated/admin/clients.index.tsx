import { createFileRoute, Link, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import { zodValidator, fallback } from "@tanstack/zod-adapter";
import { z } from "zod";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ChevronRight, ChevronDown, Copy, Plus, Star, Users, Utensils } from "lucide-react";
import { PackageShareButton } from "@/components/sales/package-share-dialog";
import { PACKAGES_PAGE_URL } from "@/lib/coaching-packages/packages";
import { useAuth } from "@/lib/auth";
import { canEditCoachPov } from "@/lib/pov/coach-pov-browser";
import { listClientsDirectoryFn } from "@/lib/clients-directory.functions";
import { coachGroups } from "@/lib/clients-by-coach";
import type { DirectoryRow } from "@/lib/clients-directory.functions";
import { filtersFromSearch, matchFromSearch, type DirectoryFilterKey } from "@/lib/clients-directory-filters";
import { SERVICE_FILTERS, type ServiceFilter } from "@/lib/client-service-organization";
import { belongsInHandling, type HandlingView } from "@/lib/clients-directory-services";
import { HANDLING_STATUSES } from "@/lib/competition/handling";
import { STATUS_META } from "@/components/clients/clients-status";
import { ClientToolbar } from "@/components/clients/client-toolbar";
import { RecentlyDeletedRow } from "@/components/account/recently-deleted";
import { HandlingDirectory } from "@/components/competition/prep/handling-directory";
import { ClientRow, ClientRowSkeleton } from "@/components/clients/client-row";
import { captureClientDirectoryPlace } from "@/lib/client-directory-place";
import { Pager } from "@/components/clients/pager";
import { AddClientDialog } from "@/components/clients/add-client-dialog";
import { listTeam } from "@/lib/staff-invites.functions";
import { MembersDirectory, realMemberCount, useAccountDirectory } from "@/components/members/members-directory";
import { teamDirectory } from "@/lib/team-directory";
import { useTeamCoaches } from "@/components/account/team-directory";
import { StaffPage } from "@/route-pages/_authenticated/admin/staff";
import { AccountsSwitcher, KINDS, useSwipeBetween, type AccountKind } from "@/components/accounts/accounts-switcher";
import { AccountAddButton } from "@/components/accounts/directory-controls";
import { AddPersonDialog } from "@/components/accounts/add-person-dialog";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { useClientStars } from "@/lib/client-stars";
import { DIRECTORY_CACHE_MS, DIRECTORY_STALE_MS, directoryListView, directoryRetry } from "@/lib/directory-query";
import { RefreshFailedNote } from "@/components/loading/load-states";
import { arrangeStarred, pageOf, readWholeDirectory, starredModeFromSearch, type StarredMode } from "@/lib/clients-directory-starred";
import type { QuickViewClient } from "@/components/clients/workout-quick-view/quick-view";

// The workout quick view loads on first use (and quietly once the list is idle), never with the list.
const WorkoutQuickView = lazyWithRetry(() => import("@/components/clients/workout-quick-view/quick-view"));

const searchSchema = z.object({
  search:        fallback(z.string(),                                                       "").default(""),
  service: fallback(z.enum(SERVICE_FILTERS).optional(), undefined),
  handlingView: fallback(z.enum(["active", ...HANDLING_STATUSES]).optional(), undefined),
  // Older single-filter spelling; still read so a bookmarked link works. The filters now live in `flags`.
  status:        fallback(z.enum(["all","needs_setup","needs_review","program_ending","payment_issues","no_payment","new_clients","missed_workouts","inactive"]), "all").default("all"),
  // Comma-separated filter keys, e.g. "no_contract,no_nutrition".
  flags:         fallback(z.string(),                                                       "").default(""),
  // With several filters: clients with any of them (default) or, with ?match=all, every one.
  match:         fallback(z.enum(["any","all"]).optional(),                                 undefined as any),
  coachingType:  fallback(z.string(),                                                       "all").default("all"),
  coachId:       fallback(z.string().uuid().optional(),                                     undefined as any),
  // An admin who is also a coach opens on their own clients; scope=all lists every coach's.
  scope:         fallback(z.enum(["all"]).optional(),                                       undefined as any),
  sort:          fallback(z.enum(["attention","recent","name","ending","activity"]),       "name").default("name"),
  page:          fallback(z.number().int().min(1),                                          1).default(1),
  size:          fallback(z.union([z.literal(15), z.literal(25), z.literal(50)]),           15).default(15),
  lifecycle:     fallback(z.enum(["active","archived","deactivated"]),                      "active").default("active"),
  // Which accounts the page lists (admins): coaching clients, app members, or the team.
  kind:          fallback(z.enum(["clients","members","team"]),                            "clients").default("clients"),
  // The coach's own stars: only them, or them first (clients-directory-starred.ts).
  starred:       fallback(z.enum(["only","first"]).optional(),                             undefined as any),
});

export const Route = createFileRoute("/_authenticated/admin/clients/")({
  validateSearch: zodValidator(searchSchema),
  component: ClientsDirectoryPage,
  pendingComponent: AdminRouteSkeleton,
});

function AdminRouteSkeleton() {
  return (
    <div className="space-y-4 p-3 sm:p-4 md:p-6">
      <div className="h-10 w-56 jf-skeleton rounded bg-muted" />
      <div className="h-14 w-full jf-skeleton rounded bg-muted" />
      <ul className="space-y-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <li key={i} className="h-16 w-full jf-skeleton rounded bg-muted" />
        ))}
      </ul>
    </div>
  );
}

function ClientsDirectoryPage() {
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/admin/clients/" });
  const { role, viewOnly, user, coachPov } = useAuth();
  const isAdmin = role === "admin";
  const canAddClients = (isAdmin || role === "coach") && (!viewOnly || canEditCoachPov(coachPov));
  // Admins switch between every kind of account here; coaches see their clients.
  const kind: AccountKind = isAdmin ? search.kind ?? "clients" : "clients";
  // The directory's own key: the account kind and the starred view aren't its filters.
  const { kind: _kind, starred: _starred, ...clientSearch } = search;
  const service = search.service ?? "all";
  const handlingView = search.handlingView ?? "active";
  const preferenceKey = user ? `jf:client-directory-service:${user.id}` : null;
  const seenPreference = useRef<string | null>(null);
  useEffect(() => {
    if (!preferenceKey || seenPreference.current === preferenceKey) return;
    seenPreference.current = preferenceKey;
    if (search.service) return;
    try {
      const stored = window.localStorage.getItem(preferenceKey) as ServiceFilter | null;
      if (stored && stored !== "all" && SERVICE_FILTERS.includes(stored)) {
        void navigate({ search: (prev) => ({ ...prev, service: stored, page: 1 }), replace: true, resetScroll: false });
      }
    } catch { /* Optional preference. */ }
  }, [navigate, preferenceKey, search.service]);
  const rememberService = (value: ServiceFilter) => {
    if (preferenceKey) {
      try { window.localStorage.setItem(preferenceKey, value); } catch { /* Optional preference. */ }
    }
  };
  const changeHandlingView = (value: HandlingView) =>
    navigate({ search: (prev) => ({ ...prev, handlingView: value === "active" ? undefined : value, page: 1 }), resetScroll: false });
  const clearFilters = () => {
    rememberService("all");
    return navigate({ search: (prev: any) => ({ lifecycle: prev.lifecycle }), resetScroll: false });
  };
  const starredMode: StarredMode | null = kind === "clients" ? starredModeFromSearch(search.starred) : null;
  const stars = useClientStars();
  const teamFn = useServerFn(listTeam);
  const { data: accounts } = useAccountDirectory(isAdmin);
  const { data: teamData } = useQuery({ queryKey: ["team-access"], enabled: isAdmin, queryFn: () => teamFn(), staleTime: 30_000 });
  const goKind = (k: AccountKind) =>
    navigate({ search: (prev: Record<string, unknown>) => ({ ...prev, kind: k === "clients" ? undefined : k }), resetScroll: false });
  // Members is always there for admins: every account that isn't a coaching client lives there,
  // read from every login and record (admin_account_directory), so nobody falls between lists.
  const memberCount = realMemberCount(accounts?.rows);
  const kinds: AccountKind[] = KINDS;
  const swipe = useSwipeBetween(kinds.indexOf(kind), (i) => goKind(kinds[i]), kinds.length);
  const qc = useQueryClient();
  const listFn = useServerFn(listClientsDirectoryFn);
  const [addOpen, setAddOpen] = useState(false);
  const canAddAnyPerson = isAdmin && !viewOnly && !coachPov;
  const [nutritionOpen, setNutritionOpen] = useState(true);
  useEffect(() => {
    try { setNutritionOpen(window.localStorage.getItem("jf:nutrition-directory-open") !== "false"); } catch { /* optional */ }
  }, []);

  const { data: coachRows, isSuccess: coachesLoaded } = useQuery({
    queryKey: ["admin-coaches-mini", "with-login"],
    enabled: isAdmin,
    queryFn: async () => (await supabase.from("coaches").select("id, full_name, user_id").eq("archived", false).eq("status", "Active").order("full_name", { ascending: true })).data ?? [],
    staleTime: 5 * 60_000,
  });
  const coaches = coachRows ?? [];
  // The admin's own coach record: their clients are "My clients"; everyone else's is one tap away.
  const ownCoachId = isAdmin && !viewOnly && !coachPov ? coaches.find((c) => c.user_id === user?.id)?.id ?? null : null;
  const effCoachId: string | null = search.coachId ?? (ownCoachId && search.scope !== "all" ? ownCoachId : null);
  const scopeReady = !isAdmin || viewOnly || !!coachPov || coachesLoaded;

  const lifecycle = search.lifecycle ?? "active";
  const flags = useMemo(
    () => filtersFromSearch({ status: search.status, flags: search.flags }),
    [search.status, search.flags],
  );
  const match = matchFromSearch(search.match);

  const listInput = {
    search: search.search || "",
    flags,
    match,
    coachingType: search.coachingType,
    coachId: effCoachId,
    sort: search.sort,
    lifecycle,
    service,
    handlingView,
    separateNutrition: !starredMode,
  };
  const paged = useQuery({
    queryKey: ["clients-directory", user?.id, coachPov?.id, clientSearch, effCoachId],
    enabled: !starredMode && scopeReady,
    queryFn: () => listFn({ data: { ...listInput, page: search.page, size: search.size } }),
    // Never show another coach’s previous results while entering a scoped roster.
    placeholderData: (prev, previous) => !effCoachId && !coachPov && previous?.queryKey.includes(user?.id) ? prev : undefined,
    staleTime: DIRECTORY_STALE_MS,
    gcTime: DIRECTORY_CACHE_MS,
    retry: directoryRetry,
    // A roster read while viewing as a coach is never saved on the device.
    meta: coachPov ? { persist: false } : undefined,
  });
  // Starred: the whole list for these filters (one call for a coaching business), then only or first, paged here.
  const { page: _page, size: _size, ...wholeKey } = clientSearch;
  const whole = useQuery({
    queryKey: ["clients-directory", "whole", user?.id, coachPov?.id, wholeKey, effCoachId],
    enabled: !!starredMode && scopeReady,
    queryFn: async () => {
      let handlingRows: DirectoryRow[] = [];
      const whole = await readWholeDirectory(async (page, size) => {
        const result = await listFn({ data: { ...listInput, page, size } });
        if (page === 1) handlingRows = result.handlingRows ?? [];
        return result;
      });
      return { ...whole, handlingRows };
    },
    placeholderData: (prev, previous) => !effCoachId && !coachPov && previous?.queryKey.includes(user?.id) ? prev : undefined,
    staleTime: DIRECTORY_STALE_MS,
    gcTime: DIRECTORY_CACHE_MS,
    retry: directoryRetry,
    // A roster read while viewing as a coach is never saved on the device.
    meta: coachPov ? { persist: false } : undefined,
  });
  const data = useMemo(() => {
    if (!starredMode) return paged.data;
    if (!whole.data) return undefined;
    const arranged = arrangeStarred(whole.data.rows, stars.ids, starredMode);
    const handlingRows = starredMode === "only" ? whole.data.handlingRows.filter((r) => stars.ids.has(r.id)) : whole.data.handlingRows;
    const inRegular = (r: DirectoryRow) => r.in_regular_directory ?? !belongsInHandling(r, handlingView);
    const main = arranged.filter(inRegular);
    const matchingTotal = arranged.filter((r) => inRegular(r) || belongsInHandling(r, handlingView)).length;
    return { rows: pageOf(main, search.page, search.size), total: main.length, matchingTotal, counts: whole.data.counts, nutritionRows: [] as DirectoryRow[], handlingRows };
  }, [starredMode, paged.data, whole.data, stars.ids, search.page, search.size, handlingView]);
  const active = starredMode ? whole : paged;
  const { isFetching, isError, refetch } = active;
  // Rows on screen always win: a refresh that fails says so quietly and keeps them.
  const listState = directoryListView({ hasData: !!data, isError, isFetching });

  // The workout quick view: who's open is the address's (?peek=), so Back and Esc close it and the
  // list underneath (search, filters, page, scroll) never reloads.
  const router = useRouter();
  const rawSearch = useRouterState({ select: (st) => st.location.search as Record<string, unknown> });
  const peekId = kind !== "team" && typeof rawSearch?.peek === "string" ? (rawSearch.peek as string) : null;
  const pushedPeek = useRef(false);
  const goPeek = useCallback(
    (id: string | null, how: "push" | "replace") =>
      navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, peek: id ?? undefined }),
        replace: how === "replace",
        resetScroll: false,
      } as any),
    [navigate],
  );
  const openPeek = useCallback(
    (r: DirectoryRow) => {
      captureClientDirectoryPlace();
      pushedPeek.current = true;
      void goPeek(r.id, "push");
    },
    [goPeek],
  );
  const closePeek = useCallback(() => {
    if (pushedPeek.current && router.history.canGoBack()) {
      pushedPeek.current = false;
      router.history.back();
    } else {
      void goPeek(null, "replace");
    }
  }, [goPeek, router]);
  // Their full profile (the page's overlay) in the drawer's place: Back from it lands on the list.
  const openProfileFromPeek = useCallback(
    (id: string, tab?: string) => {
      pushedPeek.current = false;
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, peek: undefined, clientId: id, clientTab: tab }),
        replace: true,
        resetScroll: false,
      } as any);
    },
    [navigate],
  );
  const peekClient = useMemo((): QuickViewClient | null => {
    if (!peekId) return null;
    const row = data?.rows.find((r) => r.id === peekId);
    const star = stars.list.find((s) => s.id === peekId);
    const member = accounts?.rows.find((r) => r.client_id === peekId);
    return {
      id: peekId,
      full_name: row?.full_name ?? member?.name ?? star?.full_name ?? null,
      profile_picture_url: row?.profile_picture_url ?? member?.avatar_url ?? star?.profile_picture_url ?? null,
    };
  }, [peekId, data?.rows, stars.list, accounts?.rows]);
  // Loaded once it's wanted, and kept mounted after, so closing slides out and reopening is instant.
  const [quickViewMounted, setQuickViewMounted] = useState(false);
  useEffect(() => {
    if (peekId) setQuickViewMounted(true);
  }, [peekId]);
  // the chunk, once the list is idle, so the first tap opens at once
  useEffect(() => {
    if (kind !== "clients" || role === "client") return;
    const t = window.setTimeout(() => void WorkoutQuickView.preload().catch(() => {}), 2500);
    return () => window.clearTimeout(t);
  }, [kind, role]);

  const counts = data?.counts;
  const total = data?.total ?? 0;
  const rows = data?.rows ?? [];
  const nutritionRows = data?.nutritionRows ?? [];
  const handlingRows = data?.handlingRows ?? [];
  const handlingCount = handlingRows.filter((r) => belongsInHandling(r, handlingView)).length;
  const visibleTotal = data?.matchingTotal ?? total + nutritionRows.length + handlingCount;

  // All clients, for the admin: one section per coach (you first, then each coach, then no coach),
  // so it's clear whose client is whose. Opening, reviewing and editing any of them is unchanged.
  const groupByCoach = isAdmin && !coachPov && !effCoachId && (coaches as unknown[]).length > 1;
  const morePages = total > rows.length;
  // A row names the client's coach when the list mixes coaches (not in My clients or one coach's view).
  const showCoach = isAdmin && (coaches as unknown[]).length > 1 && !effCoachId;
  const rosterCoach = isAdmin && !viewOnly && search.coachId && search.coachId !== ownCoachId ? coaches.find(c => c.id === search.coachId) : undefined;

  // Only surface a count next to the controls when the result set is
  // narrowed — the page heading already shows the active-client total.
  const hasOtherFilters = !!(
    search.search ||
    flags.length > 0 ||
    search.coachingType !== "all" ||
    (search.coachId && search.coachId !== ownCoachId) ||
    service !== "all"
  );
  const hasActiveFilters = hasOtherFilters || starredMode === "only";
  // With chips picked, the line under them says how many show.
  const resultLabel = !hasActiveFilters || flags.length > 0
    ? null
    : isFetching && !data
      ? "Loading…"
      : visibleTotal === 0
        ? "No matches"
        : `${visibleTotal} result${visibleTotal === 1 ? "" : "s"}`;

  const renderClientRow = (r: DirectoryRow, showHandlingSetup = false) => (
    <ClientRow
                key={r.id}
                r={r}
                showCoach={showCoach}
                showHandlingSetup={showHandlingSetup}
                onQuickView={openPeek}
                onQuickViewIntent={() => void WorkoutQuickView.preload().catch(() => {})}
                starred={stars.isStarred(r.id)}
                onToggleStar={stars.canStar ? () => stars.toggle({ id: r.id, full_name: r.full_name, profile_picture_url: r.profile_picture_url }) : undefined}
              />
  );

  const teamCoaches = useTeamCoaches(isAdmin && !viewOnly);
  const teamCount = teamData ? teamDirectory(teamData.members, viewOnly ? [] : teamData.invites, viewOnly ? [] : teamCoaches.data ?? []).length : undefined;

  return (
    <>
      <PageHeader
        title={kind === "members" ? "Members" : kind === "team" ? "Team" : "Clients"}
        // The count is said once: on the Clients / Members / Team switcher for
        // admins, here for coaches (who don't get the switcher).
        subtitle={!isAdmin && counts ? `${counts.all} active` : undefined}
        // Phones: Add sits on the title's row, not a row of its own above it.
        actionsInline
        actions={
          canAddAnyPerson || (canAddClients && kind === "clients") ? (
            <AccountAddButton onClick={() => setAddOpen(true)} aria-label="Add person">
              <Plus className="h-4 w-4" aria-hidden />
              <span>Add person</span>
            </AccountAddButton>
          ) : null
        }
      />

      {isAdmin && (
        <AccountsSwitcher
          kind={kind}
          onChange={goKind}
          kinds={kinds}
          counts={{ clients: counts?.all, members: memberCount, team: teamCount }}
        />
      )}

      {/* Swipe left / right between Clients, Members and Team. On Clients a
          right swipe is still the app's "back". */}
      <div {...swipe} data-no-swipe-back={kind === "clients" ? undefined : ""} className="min-h-[60vh]">
      {kind === "members" ? (
        <div className="space-y-3 p-3 sm:p-4 md:p-6">
          <MembersDirectory onQuickView={openPeek} onQuickViewIntent={() => void WorkoutQuickView.preload().catch(() => {})} />
          {/* accounts waiting out their 30 days, with Restore */}
          <RecentlyDeletedRow />
        </div>
      ) : kind === "team" ? (
        <StaffPage embedded hideDirectoryAdd />
      ) : (
      <div className="space-y-3 p-3 sm:p-4 md:p-6">
        {isAdmin && !viewOnly && !coachPov && coaches.length > 1 && (
          <div data-coach-scope className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-0.5" role="group" aria-label="Whose clients">
            {[
              ...(ownCoachId ? [{ key: "mine", label: "My clients", on: effCoachId === ownCoachId, go: { coachId: undefined, scope: undefined } }] : []),
              { key: "all", label: "All clients", on: !effCoachId, go: { coachId: undefined, scope: "all" as const } },
              ...coaches.filter((c) => c.id !== ownCoachId).map((c) => ({ key: c.id, label: c.full_name || "Coach", on: effCoachId === c.id, go: { coachId: c.id, scope: undefined } })),
            ].map((o) => (
              <Button key={o.key} type="button" size="sm" variant={o.on ? "secondary" : "outline"} aria-pressed={o.on}
                className="h-9 shrink-0 rounded-full" onClick={() => void navigate({ search: (prev: any) => ({ ...prev, ...o.go, page: 1 }) })}>
                {o.label}
              </Button>
            ))}
          </div>
        )}
        {rosterCoach && (
          <div data-coach-roster-view className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-muted/30 px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-semibold">{rosterCoach.full_name || "Coach"}’s client roster</p>
              <p className="text-xs text-muted-foreground">Viewing assigned clients as admin. Your account and permissions are unchanged.</p>
            </div>
            <Button variant="outline" size="sm" onClick={() => void navigate({ search: { kind: "team" } })}>Exit roster view</Button>
          </div>
        )}
        {/* Toolbar (search + filters + sort) — pinned near the top for
            fast lookups. Rendered BEFORE the analytics overview so the
            client list stays the primary focus on every viewport. */}
        <ClientToolbar
          starred={starredMode}
          starredCount={stars.canStar || stars.list.length ? stars.list.length : null}
          search={search.search}
          coachingType={search.coachingType}
          service={service}
          onServicePreference={rememberService}
          onClear={clearFilters}
          coachId={effCoachId}
          coaches={coaches as { id: string; full_name: string | null }[]}
          sort={search.sort}
          isAdmin={isAdmin}
          resultLabel={resultLabel}
          flags={flags}
          match={match}
          lifecycle={lifecycle}
          counts={counts}
          total={visibleTotal}
          loading={isFetching && !isError && !data}
        />

        {/* A quiet shortcut to the existing public catalogue; no new navigation or dashboard. */}
        {!viewOnly && (
          <div className="flex flex-wrap items-center justify-end gap-1">
            <PackageShareButton label="Services & packages" />
            <Button variant="ghost" size="sm" className="h-9 px-2 text-xs text-muted-foreground" onClick={async () => {
              try {
                await navigator.clipboard.writeText(PACKAGES_PAGE_URL);
                toast.success("Packages link copied");
              } catch {
                toast.error("Couldn't copy the link. Open Services & packages to share it.");
              }
            }}><Copy className="h-3.5 w-3.5" aria-hidden /> Copy link</Button>
          </div>
        )}
        {/* Handling stays on the same page but is no longer hidden under pagination. */}
        <HandlingDirectory search={search.search} rows={handlingRows} filter={handlingView} onFilter={changeHandlingView} renderClientRow={(r) => renderClientRow(r, r.handling_setup_required)} />
        {nutritionRows.length > 0 && (
          <section className="rounded-2xl border border-border bg-card" data-nutrition-directory>
            <button type="button" aria-expanded={nutritionOpen || !!search.search} onClick={() => {
              const next = !nutritionOpen;
              setNutritionOpen(next);
              try { window.localStorage.setItem("jf:nutrition-directory-open", String(next)); } catch { /* optional */ }
            }} className="flex w-full items-center gap-3 px-4 py-3 text-left">
              <Utensils className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 text-sm font-medium">Nutrition coaching <span className="font-normal text-muted-foreground">{nutritionRows.length}</span></span>
              <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${nutritionOpen || search.search ? "rotate-180" : ""}`} />
            </button>
            {(nutritionOpen || !!search.search) && <ul className="space-y-2 border-t border-border p-2">
              {nutritionRows.map((r) => renderClientRow(r))}
            </ul>}
          </section>
        )}

        {listState.refreshFailed && <RefreshFailedNote onRetry={() => refetch()} retrying={isFetching} />}
        {listState.view === "error" ? (
          <Card className="p-8 text-center">
            <div className="mb-2 text-sm font-semibold text-destructive">Couldn't load clients</div>
            <Button onClick={() => refetch()} variant="outline" size="sm" loading={isFetching}>Try again</Button>
          </Card>
        ) : !data && isFetching ? (
          <ul className="space-y-2">
            {Array.from({ length: 6 }).map((_, i) => <ClientRowSkeleton key={i} />)}
          </ul>
        ) : rows.length === 0 && (nutritionRows.length > 0 || handlingCount > 0) ? null : rows.length === 0 ? (
          <EmptyState
            starred={starredMode === "only"}
            hasFilters={starredMode === "only" ? hasOtherFilters : hasActiveFilters}
            flags={flags}
            match={match}
            lifecycle={lifecycle}
            // Back to the default view, but stay on the same tab (Active / Archived / Deactivated).
            onClear={clearFilters}
            onAdd={canAddClients && lifecycle === "active" ? () => setAddOpen(true) : undefined}
            coachPov={!!coachPov}
          />
        ) : (
          groupByCoach ? (
            <div className="space-y-4" data-clients-by-coach>
              {coachGroups(rows, coaches, ownCoachId).map((g) => (
                <section key={g.key} aria-label={`${g.label}'s clients`}>
                  <h3 className="mb-1.5 flex items-baseline gap-2 px-1 text-sm font-semibold">
                    {g.label}
                    {g.you && <span className="text-xs font-normal text-muted-foreground">You</span>}
                    <span className="text-xs font-normal tabular-nums text-muted-foreground">{g.rows.length}{morePages ? "+" : ""}</span>
                  </h3>
                  <ul className="space-y-2">{g.rows.map((r) => renderClientRow(r))}</ul>
                </section>
              ))}
            </div>
          ) : (
          <ul className="space-y-2">
            {rows.map((r) => renderClientRow(r))}
          </ul>
          )
        )}

        {total > 0 && <Pager page={search.page} size={search.size} total={total} />}
        {/* accounts waiting out their 30 days, with Restore (iMessage's Recently Deleted) */}
        <RecentlyDeletedRow />
      </div>
      )}
      </div>

      {quickViewMounted && (
        <Suspense fallback={null}>
          <WorkoutQuickView
            client={peekClient}
            onClose={closePeek}
            onSwitch={(c) => void goPeek(c.id, "replace")}
            onOpenProfile={openProfileFromPeek}
          />
        </Suspense>
      )}

      {canAddAnyPerson ? (
        addOpen && <AddPersonDialog initialTab={kind} onClose={() => setAddOpen(false)} />
      ) : (
        <AddClientDialog
          open={addOpen}
          onOpenChange={setAddOpen}
          onCreated={() => qc.invalidateQueries({ queryKey: ["clients-directory"] })}
        />
      )}

    </>
  );
}

function EmptyState({
  starred,
  hasFilters,
  flags,
  match,
  lifecycle,
  onClear,
  onAdd,
  coachPov,
}: {
  onAdd?: () => void;
  coachPov?: boolean;
  starred?: boolean;
  hasFilters: boolean;
  flags: DirectoryFilterKey[];
  match: "any" | "all";
  lifecycle: string;
  onClear: () => void;
}) {
  const labels = flags.map((k) => STATUS_META[k].label);
  const emptyTitle =
    lifecycle === "archived"
      ? "No archived clients"
      : lifecycle === "deactivated"
        ? "No deactivated clients"
        : "No clients yet";
  if (starred) {
    return (
      <Card className="flex flex-col items-center justify-center gap-3 p-8 text-center" data-starred-empty>
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
          <Star className="h-6 w-6" />
        </div>
        <div>
          <div className="text-base font-semibold">{hasFilters ? "No starred clients match these filters" : "No starred clients yet"}</div>
          <div className="mt-1 text-sm text-muted-foreground">
            Tap the star on a client to keep them here, one tap from their workout.
          </div>
        </div>
        <Button variant="outline" size="sm" onClick={onClear}>Show everyone</Button>
      </Card>
    );
  }
  return (
    <Card className="flex flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <Users className="h-6 w-6" />
      </div>
      <div>
        <div className="text-base font-semibold">
          {hasFilters ? "No clients match these filters" : emptyTitle}
        </div>
        <div className="mt-1 text-sm text-muted-foreground">
          {hasFilters
            ? labels.length === 1
              ? `Nobody matches “${labels[0]}” right now. Try clearing it or adjusting your search.`
              : labels.length > 1
                ? match === "all"
                  ? `Nobody has all of: ${labels.join(", ")}. Switch Match to Any, or remove one.`
                  : `Nobody has any of: ${labels.join(", ")} right now.`
                : "Try clearing filters or adjusting your search."
            : lifecycle === "active"
              ? coachPov ? "This coach hasn’t added any clients yet." : "Add your first client to get started."
              : "Nothing here right now."}
        </div>
      </div>
      {hasFilters ? (
        <Button variant="outline" size="sm" onClick={onClear}>Clear filters</Button>
      ) : onAdd ? <Button variant="outline" size="sm" onClick={onAdd}><Plus className="mr-1.5 h-4 w-4" />Add client</Button> : null}
      {coachPov && !hasFilters && lifecycle === "active" && !onAdd && <p className="text-xs text-muted-foreground">Switch on Edit above to add a client to this coach’s roster.</p>}
    </Card>
  );
}

