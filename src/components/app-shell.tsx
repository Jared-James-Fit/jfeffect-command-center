import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { GlobalStoryHost } from "@/components/community/global-story-host";
import { Link, useRouterState, useNavigate, useRouter } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation, usePortalUserId } from "@/lib/client-impersonation";
import { Button } from "@/components/ui/button";
import {
  ChevronLeft, ChevronRight, ChevronDown, Search, Settings as SettingsIcon, ArrowLeft, MoreHorizontal, Menu,
  ChevronsDownUp, ChevronsUpDown, BookOpen, Users, UserCog, IdCard, Pin, PinOff,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { useFeedPaging } from "@/lib/feed-paging";
import { useClientNavBadges, markNavSeen } from "@/hooks/use-client-nav-badges";
import { useKeyboardOpen } from "@/hooks/use-keyboard-open";
import { useVisualViewportBox } from "@/hooks/use-touch-viewport";
import { watchIosBottomGap } from "@/lib/ios-edge";
import { UserAvatar } from "@/components/user-avatar";
import { SettingsMenu } from "@/components/settings-menu";
import { listTemplates } from "@/lib/pl-programs";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { demoCrumbMessage, takeDemoCrumb } from "@/lib/demo-crumb";
import { AccessRevocationWatch } from "@/components/pov/access-revocation-watch";
import { ClientPovQuickPicker } from "@/components/client-pov-quick-picker";
import {
  Tooltip, TooltipContent, TooltipProvider, TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  CommandEmpty, CommandGroup, CommandItem,
} from "@/components/ui/command";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useSidebarPins, MAX_PINS, type PinScope } from "@/lib/sidebar-pins";
import { toast } from "sonner";
import { CommandPalette } from "@/components/command-palette";
import { CleoMark } from "@/components/summer/cleo-mark";
import { openSummer } from "@/lib/cleo-open";
import type { AdminRole } from "@/lib/admin-route-registry";
import { DualAccountSwitcher } from "@/components/dual-account-switcher";
import { ShellPageContext } from "@/components/route-pending";
import { usePreloadTabs } from "@/hooks/use-preload-tabs";
import { useExerciseLibraryRealtime } from "@/hooks/use-exercise-library-realtime";
import { useExerciseAliasIndex } from "@/hooks/use-exercise-alias-index";
import { useSalesRealtime } from "@/hooks/use-sales-realtime";
import { MORE_BAR_TO, barPrefixMatch, onPages, resolveVisibleBarItems } from "@/lib/floating-bar";
import { useTabPlaces } from "@/lib/tab-places";
import { touchActiveWorkoutSession } from "@/components/workout-day/WorkoutTimer";
import { OPEN_MORE_EVENT, pageOwnsTopBar } from "@/lib/shell-events";
import { pageScrolledPx, requestTabRefresh, scrollPageToTop, topFirstPage, topFirstTap } from "@/lib/tab-refresh";
import { TabRefresh } from "@/components/tab-refresh";
import { useBarHidden } from "@/components/community/crew-header";
import { onPhoneLayoutChange, phoneLayoutNow } from "@/lib/portrait-only";
import { onRotationSettle } from "@/lib/rotation-settle";
// 96 px, hashed (cached for a year): the 512 px /logo.png went out uncached for a 26–32 px mark
import logoSmall from "@/assets/brand/logo-96.webp";

export interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  group?: string;
  /** Optional aliases / synonyms used by the section search & command palette. */
  keywords?: string[];
  /** Optional grouped sub-items shown on tap/long-press in the mobile bottom bar. */
  children?: NavItem[];
  /**
   * Optional sub-section label for a flyout child. Children with no `section`
   * render at the top of the flyout as the primary workflow list. Children
   * that share the same `section` value render together under a labelled
   * divider at the bottom (setup / diagnostics / advanced). Purely visual —
   * does not affect routing or permissions.
   */
  section?: string;
  /**
   * A child that's an old address of a tab its row's page already has: never
   * listed (flyouts, More's rows), but More's search finds it, it lights its
   * row and its badge counts on the row. One menu entry per page.
   */
  searchOnly?: boolean;
  /** More pages (and their sub-pages) that light this bar tab, e.g. Money on Payments. */
  activeOn?: string[];
}

/** The children a row lists in its flyout / submenu (never the search-only ones). */
function listedChildren(item: NavItem): NavItem[] {
  return (item.children ?? []).filter((c) => !c.searchOnly);
}

function groupNavItems(items: NavItem[]) {
  const hasGroups = items.some((i) => i.group);
  if (!hasGroups) return [{ label: undefined as string | undefined, items }];
  const map = new Map<string, NavItem[]>();
  for (const item of items) {
    const key = item.group || "Other";
    const list = map.get(key) || [];
    list.push(item);
    map.set(key, list);
  }
  const order = [
    // ── Trainerize-style IA (MAIN then OTHER). Listed first so they always
    // render in the intended order when the sidebar is driven by
    // `buildInternalNav()` from `@/lib/internal-nav`. Legacy groups remain
    // below for back-compat with any nav source still using the old labels.
    "Finance", // the finance login's own section, always first
    "Overview",
    "Main Menu",
    "Other",
    "Messages",
    "Clients",
    "Payments",
    "Programming",
    "Scheduling",
    "Business",
    "Team",
    "Add-ons",
    "Settings",
    // ── Legacy IA workspace labels (kept for back-compat) ──
    "Home",
    "Coaching",
    "Forms",
    "Communication",
    "Sales",
    "Calendar",
    "Content",
    // ── Media Manager workspace groups (Phase 1 foundation) ──
    "Daily Work",
    "Growth",
    "System",
    // ── Legacy group labels (kept for back-compat — `membershipNav`,
    // `floating-bar.tsx`, `sitemap.tsx` still reference some of these).
    "Core",
    "Members",
    "Billing",
    "Setup Tools",
    "Community",
    "Membership",
    "Business",
    "Documents",
    "Team / Ops",
    "Account",
    "Launch",
  ];
  const result: { label: string | undefined; items: NavItem[] }[] = [];
  for (const key of order) {
    if (map.has(key)) {
      result.push({ label: key, items: map.get(key)! });
      map.delete(key);
    }
  }
  for (const [key, list] of map) {
    result.push({ label: key, items: list });
  }
  return result;
}

type SidebarMode = "expanded" | "compact" | "collapsed";
const SIDEBAR_MODE_KEY = "jf-sidebar-mode";
const SIDEBAR_COLLAPSED_SECTIONS_KEY = "jf-sidebar-collapsed-sections";
// Default-collapsed sidebar sections. Includes both the new IA workspace
// names (Team, Settings) and the legacy group names so users on either
// nav source see a reasonably compact sidebar on first load.
const DEFAULT_COLLAPSED_SECTIONS = [
  // Trainerize IA — default-closed secondary sections
  "Add-ons", "Settings", "Team", "Business",
  // Legacy
  "Documents", "Team / Ops",
];

function useSidebarMode() {
  const [mode, setMode] = useState<SidebarMode>("expanded");
  useEffect(() => {
    try {
      const stored = localStorage.getItem(SIDEBAR_MODE_KEY) as SidebarMode | null;
      if (stored === "expanded" || stored === "compact" || stored === "collapsed") {
        setMode(stored);
      }
    } catch {}
  }, []);
  const update = (next: SidebarMode) => {
    setMode(next);
    try { localStorage.setItem(SIDEBAR_MODE_KEY, next); } catch {}
  };
  return [mode, update] as const;
}

/**
 * Tablet detection — anything between md (768px) and xl (1280px) is treated
 * as tablet. Tablet gets a flat sidebar: no collapsing groups, no hover
 * flyouts, no density cycling. Optimises for finger taps, not mouse.
 */
function useIsTablet() {
  const [isTablet, setIsTablet] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    // Treat any coarse-pointer device ≥768px as tablet, regardless of width.
    // A 13" iPad in landscape is 1180+ CSS px but still touch-only, and
    // must NOT get desktop hover flyouts. Fine-pointer + ≥1280 = desktop.
    const mqTabletWidth = window.matchMedia(
      "(min-width: 768px) and (max-width: 1279px)",
    );
    const mqCoarse = window.matchMedia("(pointer: coarse)");
    // the phone layout (a phone on its side included) is never a tablet (portrait-only.ts)
    const sync = () =>
      setIsTablet(
        !phoneLayoutNow() && (mqTabletWidth.matches || mqCoarse.matches),
      );
    sync();
    mqTabletWidth.addEventListener?.("change", sync);
    mqCoarse.addEventListener?.("change", sync);
    const stopPhone = onPhoneLayoutChange(sync);
    return () => {
      mqTabletWidth.removeEventListener?.("change", sync);
      mqCoarse.removeEventListener?.("change", sync);
      stopPhone();
    };
  }, []);
  return isTablet;
}

// Sections that must never be collapsed — they contain primary navigation items
// that users need to access at all times.
const NEVER_COLLAPSE_SECTIONS = new Set<string>([
  // Overview is the always-visible primary section (Dashboard + Tasks).
  "Overview",
]);

function useCollapsedSections() {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set(DEFAULT_COLLAPSED_SECTIONS));
  useEffect(() => {
    try {
      const raw = localStorage.getItem(SIDEBAR_COLLAPSED_SECTIONS_KEY);
      if (raw) {
        // Filter out any sections that should never be collapsed.
        // This is a one-time migration that fixes corrupted localStorage state
        // from previous Lovable builds that accidentally collapsed primary sections.
        const stored = new Set<string>(JSON.parse(raw));
        for (const section of NEVER_COLLAPSE_SECTIONS) stored.delete(section);
        setCollapsed(stored);
      }
    } catch {}
  }, []);
  const toggle = (label: string, allLabels?: string[]) => {
    // Never collapse primary navigation sections
    if (NEVER_COLLAPSE_SECTIONS.has(label)) return;
    setCollapsed((prev) => {
      const isCollapsed = prev.has(label);
      if (allLabels && isCollapsed) {
        // Accordion: open this section, collapse all others (but never collapse primary sections)
        const next = new Set(allLabels.filter((l) => l !== label && !NEVER_COLLAPSE_SECTIONS.has(l)));
        try { localStorage.setItem(SIDEBAR_COLLAPSED_SECTIONS_KEY, JSON.stringify(Array.from(next))); } catch {}
        return next;
      }
      const next = new Set(prev);
      if (next.has(label)) next.delete(label); else next.add(label);
      try { localStorage.setItem(SIDEBAR_COLLAPSED_SECTIONS_KEY, JSON.stringify(Array.from(next))); } catch {}
      return next;
    });
  };
  const setAll = (labels: string[], collapseAll: boolean) => {
    const next = collapseAll ? new Set(labels) : new Set<string>();
    try { localStorage.setItem(SIDEBAR_COLLAPSED_SECTIONS_KEY, JSON.stringify(Array.from(next))); } catch {}
    setCollapsed(next);
  };
  return [collapsed, toggle, setAll] as const;
}

/**
 * The last page died with a demo video up (demo-crumb.ts): say what it was,
 * once, as a support alert (iOS ending the page, or the app's own reload and why).
 */
function useReportDemoReload() {
  useEffect(() => {
    const c = takeDemoCrumb();
    if (!c) return;
    const nav = window.navigator as Navigator & { standalone?: boolean };
    void (supabase as any)
      .rpc("report_page_error", {
        _route: c.path,
        _message: demoCrumbMessage(c),
        _stack: JSON.stringify({ demo: c.url, exit: c.exit, at: new Date(c.at).toISOString() }),
        _device: { ua: nav.userAgent, standalone: !!nav.standalone, w: window.innerWidth, h: window.innerHeight },
      })
      .then(() => {}, () => {});
  }, []);
}

export function AppShell({
  items,
  bottomItems: customBottomItems,
  title,
  children,
  moreInHeader = false,
  simpleHeader = false,
  ownTopBarOn,
  cleo = false,
}: {
  items: NavItem[];
  bottomItems?: NavItem[];
  title: string;
  children: ReactNode;
  /**
   * On phones, "More" opens from the top bar (in place of the settings gear,
   * which only repeated the avatar's menu), so all five bar slots are
   * destinations.
   */
  moreInHeader?: boolean;
  /**
   * Phones (client portal): one control in the top bar, More. The account
   * (photo, email, sign out) and the light/dark switch move to the top of
   * More instead of sitting in the bar as a second menu and a toggle.
   */
  simpleHeader?: boolean;
  /**
   * Pages that draw their own phone top bar (Crew: + · JF Effect · heart ·
   * you). On those the shell's bar (logo, title, ☰) steps aside so there's
   * one bar, not two; their ☰ opens More through OPEN_MORE_EVENT.
   */
  ownTopBarOn?: readonly string[];
  /** Whoever has Cleo: a Cleo button beside search in the desktop sidebar (a phone's bar has no room; Messages' Cleo row is its way in). */
  cleo?: boolean;
}) {
  useKeyboardOpen();
  // the iPhone home-screen app laying fixed things out a status bar short: back to the real bottom (ios-edge.ts)
  useEffect(() => watchIosBottomGap(), []);
  useReportDemoReload();
  useExerciseLibraryRealtime();
  useExerciseAliasIndex();
  useSalesRealtime();
  const { signOut, user, role } = useAuth();
  const { isImpersonating, client: povClient } = useClientImpersonation();
  const targetUserId = usePortalUserId();
  const viewerNameFallback = isImpersonating ? povClient?.full_name ?? "" : user?.email ?? "";
  const isStaffRole = !isImpersonating && !!role && role !== "client" && role !== "member" && role !== "finance";
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const search = useRouterState({ select: (r) => r.location.search as Record<string, unknown> });
  const hash = useRouterState({ select: (r) => r.location.hash });
  const pageBar = pageOwnsTopBar(pathname, ownTopBarOn);
  // The phone bar is fixed and slides away while you read down, like Crew's.
  const shellBarHidden = useBarHidden(!pageBar);
  // Tapping the tab you're already on (Instagram's): back to the top, the page's own retap (Crew: out of a
  // profile, back to the feed), and a refresh of what's on screen with the spinner.
  const retapTab = useCallback((to: string) => {
    scrollPageToTop();
    try { window.dispatchEvent(new CustomEvent("nav-retap", { detail: to })); } catch {}
    requestTabRefresh();
  }, []);
  const clientBadges = useClientNavBadges();
  const navBadges = clientBadges;
  const [mode, setMode] = useSidebarMode();
  const isTablet = useIsTablet();
  const [collapsedSections, toggleSection, setAllSections] = useCollapsedSections();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  /** More opened from the bar's search (a client's search is More's "Search pages…"). */
  const [moreSearch, setMoreSearch] = useState(false);
  // a page with its own top bar opens More from there (Crew: your profile's ☰)
  useEffect(() => {
    const open = () => setMoreOpen(true);
    window.addEventListener(OPEN_MORE_EVENT, open);
    return () => window.removeEventListener(OPEN_MORE_EVENT, open);
  }, []);
  const [moreQuery, setMoreQuery] = useState("");
  const [moreOpenGroup, setMoreOpenGroup] = useState<string | null>(null);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [debouncedPaletteQuery, setDebouncedPaletteQuery] = useState("");

  // Keep the single active workout clock alive at the app-shell level so it
  // survives route changes (Messages, Nutrition, Home, etc.) and time spent in
  // another app. A true PWA/browser close is detected on the next runtime via
  // the sessionStorage runtime id in WorkoutTimer.tsx.
  useEffect(() => {
    const touch = () => { touchActiveWorkoutSession(); };
    const onVisibility = () => touch();
    touch();
    const id = window.setInterval(() => {
      if (document.visibilityState === "visible") touch();
    }, 5_000);
    window.addEventListener("focus", touch);
    window.addEventListener("pagehide", touch);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", touch);
      window.removeEventListener("pagehide", touch);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Debounce the workout-library search so we don't fire a query on every keystroke.
  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedPaletteQuery(paletteQuery), 200);
    return () => window.clearTimeout(t);
  }, [paletteQuery]);

  // Reset the query whenever the palette opens/closes so reopening starts fresh.
  useEffect(() => {
    if (!paletteOpen) {
      setPaletteQuery("");
      setDebouncedPaletteQuery("");
    }
  }, [paletteOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Allow other components (e.g. the dashboard search card) to open the palette.
  useEffect(() => {
    const onOpen = () => setPaletteOpen(true);
    window.addEventListener("open-command-palette", onOpen as EventListener);
    return () => window.removeEventListener("open-command-palette", onOpen as EventListener);
  }, []);

  // Keep the mobile bottom nav pinned to the visual viewport during pinch-zoom.
  // Without this, iOS Safari (and Chrome on Android) leaves `position: fixed`
  // bars anchored to the layout viewport, so they scroll away / disappear as
  // the user zooms in and out.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const vv = window.visualViewport;
    if (!vv) return;
    let rafId = 0;
    const sync = () => {
      const els = document.querySelectorAll<HTMLElement>(
        "[data-mobile-bottom-nav], [data-viewport-pinned]",
      );
      if (!els.length) return;
      // Amount the visible viewport is offset from the layout viewport.
      const dy = Math.round(window.innerHeight - (vv.height + vv.offsetTop));
      const dx = Math.round(-vv.offsetLeft);
      const scale = vv.scale || 1;
      // Counter-translate so fixed bars stay glued to the visible viewport
      // corner while the user pinch-zooms and pans, or above the keyboard.
      // Only then: while scrolling, Safari's toolbar show/hide and iOS
      // sub-pixel insets also move these numbers, and chasing them one frame
      // late made the bar (most visibly the raised centre button) wiggle.
      // Plain position: fixed already holds still for that.
      const zoomed = scale > 1.01;
      const keyboard = document.documentElement.getAttribute("data-keyboard-open") === "true";
      const t =
        (zoomed || keyboard) && (dy > 0 || dx !== 0)
          ? `translate(${dx}px, ${-Math.max(dy, 0)}px)`
          : "";
      els.forEach((el) => {
        el.style.transform = t;
        el.style.transformOrigin = "bottom right";
        el.style.willChange = t ? "transform" : "";
      });
    };
    const schedule = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        sync();
      });
    };
    sync();
    vv.addEventListener("resize", schedule);
    vv.addEventListener("scroll", schedule);
    window.addEventListener("scroll", schedule, { passive: true });
    // a turn of the phone settles over half a second or more (rotation-settle.ts)
    const stopSettle = onRotationSettle(schedule);
    return () => {
      stopSettle();
      vv.removeEventListener("resize", schedule);
      vv.removeEventListener("scroll", schedule);
      window.removeEventListener("scroll", schedule);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  const { data: me } = useQuery({
    queryKey: ["app-shell-me", targetUserId, isImpersonating ? povClient?.id : null],
    enabled: !!targetUserId,
    queryFn: async () => {
      const [{ data: profile }, { data: coach }, { data: client }] = await Promise.all([
        supabase.from("profiles").select("full_name, avatar_url").eq("id", targetUserId!).maybeSingle(),
        isImpersonating ? Promise.resolve({ data: null }) : supabase.from("coaches").select("full_name, profile_picture_url").eq("user_id", targetUserId!).maybeSingle(),
        supabase.from("clients").select("full_name, profile_picture_url").eq("user_id", targetUserId!).maybeSingle(),
      ]);
      const name = coach?.full_name || client?.full_name || profile?.full_name || viewerNameFallback;
      const pic =
        coach?.profile_picture_url ||
        client?.profile_picture_url ||
        profile?.avatar_url ||
        null;
      return { name, pic };
    },
  });

  // The row you're on: the deepest page that matches, its own or one of its
  // children's (a tab's old address included), so exactly one row lights.
  // An app's home (/admin, /portal) only lights on itself, never under every page.
  const activeTo = useMemo(() => {
    let best: { row: string; len: number } | null = null;
    for (const item of items) {
      for (const to of [item.to, ...(item.children ?? []).map((c) => c.to)]) {
        const home = to.split("/").filter(Boolean).length <= 1;
        const hit = pathname === to || (!home && pathname.startsWith(to + "/"));
        if (hit && (!best || to.length > best.len)) best = { row: item.to, len: to.length };
      }
    }
    return best?.row ?? null;
  }, [items, pathname]);

  const handleSignOut = async () => {
    if (isImpersonating) { toast.message("Exit POV to sign out."); return; }
    await signOut();
    navigate({ to: "/auth", replace: true });
  };

  const grouped = useMemo(() => groupNavItems(items), [items]);
  const allGroupLabels = useMemo(() => grouped.map((g) => g.label).filter(Boolean) as string[], [grouped]);
  const bottomItems = customBottomItems ?? items.slice(0, 5);
  const barItems = useMemo(() => resolveVisibleBarItems(bottomItems, { more: !moreInHeader }), [bottomItems, moreInHeader]);
  // More lists what isn't already a tab under your thumb (its search still finds those)
  const barPages = useMemo(() => new Set(barItems.map((i) => i.to)), [barItems]);
  // Each tab keeps your place: back on a tab from the bar is where you left it (tab-places.ts).
  const barTabs = useMemo(() => new Set(barItems.map((i) => i.to).filter((to) => to.startsWith("/"))), [barItems]);
  const tabTap = useTabPlaces(barTabs);
  // The tabs people flip between: their code is fetched ahead of the first tap
  // (pages only; bar actions like Search or More aren't routes).
  usePreloadTabs(bottomItems.map((i) => i.to).filter((to) => to.startsWith("/")));

  // ── Sidebar pinned shortcuts (per-role) ───────────────────────────────
  const pinScope: PinScope = useMemo(() => {
    const t = (title || "").toLowerCase();
    if (t.includes("admin")) return "admin";
    if (t.includes("coach")) return "coach";
    if (t.includes("member")) return "member";
    if (t.includes("client") || t.includes("portal")) return "client";
    return "admin";
  }, [title]);
  const { pins, isPinned, toggle: togglePin, count: pinCount } = useSidebarPins(pinScope);
  const handleTogglePin = (e: React.MouseEvent, to: string, label: string) => {
    e.preventDefault();
    e.stopPropagation();
    const res = togglePin(to);
    if (res.full) {
      toast.error(`Max ${MAX_PINS} pinned shortcuts. Unpin one first.`);
    } else if (res.pinned) {
      toast.success(`Pinned "${label}"`);
    } else {
      toast.success(`Unpinned "${label}"`);
    }
  };
  const navByTo = useMemo(() => {
    const m = new Map<string, NavItem>();
    for (const it of items) m.set(it.to, it);
    // a pin of a page that's now inside a row (or an old address of a tab) still resolves
    for (const it of items) for (const c of it.children ?? []) if (!m.has(c.to)) m.set(c.to, c);
    return m;
  }, [items]);
  const pinnedItems = useMemo(
    () => pins.map((to) => navByTo.get(to)).filter(Boolean) as NavItem[],
    [pins, navByTo],
  );
  // Sections that contain the currently active route should auto-open.
  const activeGroupLabel = useMemo(() => {
    for (const g of grouped) {
      if (g.label && g.items.some((i) => i.to === activeTo)) return g.label;
    }
    return null;
  }, [grouped, activeTo]);
  const accountHref =
    items.find((i) => i.to.endsWith("/account") || i.to.endsWith("/account-settings"))?.to ??
    "/admin/account";

  // Desktop and tablet both get a two-state sidebar (expanded ↔ compact icon
  // rail). Persisted per-user via localStorage. Legacy "collapsed" state is
  // coerced to "compact" so the rail is always at least visible.
  const effectiveMode: SidebarMode = mode === "collapsed" ? "compact" : mode;
  const isCompact = effectiveMode === "compact";
  // Tablet compact stays a comfortable icon rail (~72px) so tap targets are ≥44px.
  const sidebarWidthClass = isCompact ? "w-[72px]" : "w-60";
  const rowPadding = isCompact ? "justify-center px-0 py-2.5" : "px-3 py-2 gap-3";
  const rowText = isCompact ? "text-[13px]" : "text-sm";
  // When the tablet compact rail is active, hide labels/chevrons/pin controls.
  const iconOnly = isCompact;

  const cycleMode = () => {
    // Desktop and tablet: two-state toggle between expanded and the compact
    // icon rail. No fully-collapsed state — sidebar is always visible.
    setMode(effectiveMode === "expanded" ? "compact" : "expanded");
  };

  // Expand-all / collapse-all toggle for sidebar sections.
  const allCollapsed = useMemo(
    () => allGroupLabels.length > 0 && allGroupLabels.every((l) => collapsedSections.has(l)),
    [allGroupLabels, collapsedSections],
  );
  const toggleAllOpen = () => {
    if (allCollapsed) {
      setAllSections(allGroupLabels, false);
      toast.success("All sections opened");
    } else {
      setAllSections(allGroupLabels, true);
      toast.message("All sections closed");
    }
  };

  // ⌘/Ctrl + Shift + E — toggle expand/collapse all sidebar sections.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "e") {
        e.preventDefault();
        toggleAllOpen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allCollapsed, allGroupLabels]);

  // Open the active group when the More sheet opens, or when route changes.
  useEffect(() => {
    if (moreOpen) setMoreOpenGroup(activeGroupLabel ?? (grouped[0]?.label ?? "All sections"));
  }, [moreOpen, activeGroupLabel, grouped]);

  const moreFiltered = useMemo(() => {
    const q = moreQuery.trim().toLowerCase();
    if (!q) return null;
    const results: { item: NavItem; group: string }[] = [];
    // one result per page (a row and the first page of its flyout are the same page)
    const seen = new Set<string>();
    const add = (item: NavItem, group: string) => {
      if (seen.has(item.to)) return;
      seen.add(item.to);
      results.push({ item, group });
    };
    for (const g of grouped) {
      for (const it of g.items) {
        const hay = [
          it.label,
          g.label ?? "",
          ...(it.keywords ?? []),
        ]
          .join(" ")
          .toLowerCase();
        if (hay.includes(q)) add(it, g.label ?? "");
        // Also search flyout children (the unlisted old addresses too) so phones find every page
        for (const c of it.children ?? []) {
          const chay = [c.label, it.label, g.label ?? "", ...(c.keywords ?? [])]
            .join(" ")
            .toLowerCase();
          if (chay.includes(q)) add(c, `${g.label ?? ""} · ${it.label}`);
        }
      }
    }
    return results;
  }, [moreQuery, grouped]);

  return (
    <TooltipProvider delayDuration={250}>
    <div className="flex min-h-screen w-full overflow-x-hidden bg-background text-foreground" data-shell-root>
      <aside
        className={cn(
          // On an iPad home-screen app the status bar is over the page: the sidebar and the page start under it.
          "hidden shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex md:pt-[env(safe-area-inset-top)] transition-[width] duration-200",
          sidebarWidthClass,
        )}
      >
        {/* Logo header */}
        <div className={cn(
          "flex items-center gap-2 border-b border-sidebar-border",
          iconOnly ? "justify-center px-2 py-3" : "px-3.5 py-3",
        )}>
          <img src={logoSmall} alt="JF Effect" className="h-8 w-8 rounded-md object-cover" />
          {!iconOnly && (
            <div className="leading-tight min-w-0">
              <div className="text-[13px] font-bold tracking-tight">JF EFFECT</div>
              <div className="truncate text-[9px] uppercase tracking-widest text-muted-foreground">{title}</div>
            </div>
          )}
        </div>

        {/* Account (its menu holds photo, settings and Sign out) and the sidebar width */}
        <div className={cn("border-b border-sidebar-border", iconOnly ? "p-1.5" : "p-2")}>
          {iconOnly ? (
            <div className="flex flex-col items-center gap-1">
              <SettingsMenu
                items={items}
                meName={me?.name ?? viewerNameFallback}
                mePic={me?.pic ?? null}
                onSignOut={handleSignOut}
                align="start"
                trigger={
                  <button type="button" className="rounded-full" aria-label="Account menu">
                    <UserAvatar src={me?.pic ?? null} name={me?.name ?? viewerNameFallback} size={28} expandable={false} />
                  </button>
                }
              />
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    onClick={cycleMode}
                    className={cn(
                      "flex items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                      isTablet ? "h-11 w-11" : "h-7 w-7",
                    )}
                    aria-label="Expand sidebar"
                  >
                    <ChevronRight className={cn(isTablet ? "h-5 w-5" : "h-3.5 w-3.5")} />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="right">Expand sidebar</TooltipContent>
              </Tooltip>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <SettingsMenu
                items={items}
                meName={me?.name ?? viewerNameFallback}
                mePic={me?.pic ?? null}
                onSignOut={handleSignOut}
                align="start"
                trigger={
                  <button type="button" className="shrink-0 rounded-full" aria-label="Account menu">
                    <UserAvatar src={me?.pic ?? null} name={me?.name ?? viewerNameFallback} size={28} expandable={false} />
                  </button>
                }
              />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[11px] font-semibold leading-tight">{me?.name || viewerNameFallback}</div>
                {!isCompact && !isImpersonating && (
                  <div className="truncate text-[9px] text-muted-foreground leading-tight">{user?.email}</div>
                )}
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    onClick={cycleMode}
                    className={cn(
                      "flex items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
                      isTablet ? "h-9 w-9" : "h-7 w-7",
                    )}
                    aria-label={effectiveMode === "expanded" ? "Collapse sidebar" : "Expand sidebar"}
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top">
                  {effectiveMode === "expanded" ? "Collapse to icons" : "Expand sidebar"}
                </TooltipContent>
              </Tooltip>
            </div>
          )}
        </div>

        {/* The one search on desktop (⌘K): pages, clients, programs, settings */}
        <div className={cn("border-b border-sidebar-border", iconOnly ? "p-1.5" : "p-2")}>
          {iconOnly ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={() => setPaletteOpen(true)}
                  className="mx-auto flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground ring-1 ring-border hover:bg-sidebar-accent hover:text-foreground"
                  aria-label="Search everything"
                >
                  <Search className="h-4 w-4" />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">Search everything (⌘K)</TooltipContent>
            </Tooltip>
          ) : null}
          {iconOnly && cleo ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={() => openSummer()}
                  className="mx-auto mt-1.5 flex h-8 w-8 items-center justify-center rounded-md text-foreground ring-1 ring-border hover:bg-sidebar-accent"
                  aria-label="Open Cleo"
                  data-shell-cleo
                >
                  <CleoMark size={16} />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">Cleo (⌘⇧S)</TooltipContent>
            </Tooltip>
          ) : null}
          {iconOnly ? null : (
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPaletteOpen(true)}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-2 text-left text-xs font-medium text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
                aria-label="Search everything"
              >
                <Search className="h-3.5 w-3.5" />
                <span className="flex-1 truncate">Search…</span>
                <kbd className="rounded border border-border bg-background px-1 py-0.5 text-[9px] font-mono text-muted-foreground">⌘K</kbd>
              </button>
              {cleo && (
                <button
                  onClick={() => openSummer()}
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-foreground hover:bg-sidebar-accent"
                  aria-label="Open Cleo"
                  title="Cleo (⌘⇧S)"
                  data-shell-cleo
                >
                  <CleoMark size={16} />
                </button>
              )}
            </div>
          )}
        </div>

        <nav className={cn("flex-1 overflow-y-auto", iconOnly ? "p-1.5" : "p-2")}>
          <div className={iconOnly ? "space-y-2" : "space-y-2.5"}>
            {/* Pinned shortcuts */}
            {pinnedItems.length > 0 && (
              <div>
                {!iconOnly && (
                  <div className="flex items-center justify-between rounded px-2.5 pb-1 pt-1.5">
                    <span className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Pinned · {pinCount}/{MAX_PINS}
                    </span>
                  </div>
                )}
                {iconOnly && <div className="my-1 mx-2 h-px bg-sidebar-border/60" />}
                <ul className="space-y-0.5">
                  {pinnedItems.map((item) => {
                    const active = item.to === activeTo;
                    const Icon = item.icon;
                    const link = (
                      <Link
                        to={item.to}
                        data-sidebar-row
                        data-pinned="true"
                        aria-label={`Open ${item.label}`}
                        className={cn(
                          "sidebar-nav-row group/pin flex w-full items-center min-w-0 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar",
                          rowPadding,
                          rowText,
                          active
                            ? "bg-primary/15 text-primary font-semibold border-l-2 border-primary"
                            : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground border-l-2 border-transparent",
                        )}
                      >
                        <div className="relative"><Icon className="h-4 w-4 shrink-0" />{iconOnly && <SidebarBadge badge={navBadges[item.to]} isCollapsed />}</div>
                        {!iconOnly && <span className="truncate flex-1">{item.label}</span>}
                        {!iconOnly && <SidebarBadge badge={navBadges[item.to]} isCollapsed={false} />}
                      </Link>
                    );
                    return (
                      <li key={`pin-${item.to}`}>
                        {iconOnly ? (
                          <Tooltip>
                            <TooltipTrigger asChild>{link}</TooltipTrigger>
                            <TooltipContent side="right">{item.label} (pinned)</TooltipContent>
                          </Tooltip>
                        ) : (
                          <div className="relative group/pinrow">
                            {link}
                            <button
                              type="button"
                              onClick={(e) => handleTogglePin(e, item.to, item.label)}
                              aria-label={`Unpin ${item.label}`}
                              title="Unpin"
                              className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-foreground group-hover/pinrow:opacity-70 focus:opacity-100"
                            >
                              <PinOff className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
              {grouped.map((group) => {
              // Sidebar sections are always expanded — no per-group collapse.
              const sectionCollapsed = false;
              return (
                <div key={group.label ?? "default"}>
                  {group.label && !iconOnly && (
                    <div className="px-2.5 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {group.label}
                    </div>
                  )}
                  {group.label && iconOnly && (
                    <div className="my-1 mx-2 h-px bg-sidebar-border/60" />
                  )}
                  {(!sectionCollapsed || iconOnly) && (
                    <ul className="space-y-0.5">
                      {group.items.map((item) => {
                        const active = item.to === activeTo;
                        const Icon = item.icon;
                        const pinned = isPinned(item.to);
                          const hasFlyout = listedChildren(item).length > 0;
                          const groupBadge = navBadgeFor(item, navBadges);
                        const link = (
                          <Link
                            to={item.to}
                            data-sidebar-row
                            data-pinned={pinned ? "true" : "false"}
                            aria-label={`Open ${item.label}`}
                            className={cn(
                              "sidebar-nav-row group/row flex w-full items-center min-w-0 rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-sidebar",
                              rowPadding,
                              rowText,
                                active
                                ? "bg-primary/15 text-primary font-semibold border-l-2 border-primary"
                                : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground border-l-2 border-transparent",
                            )}
                          >
                              {/* the count sits at the row's end; the icon rail has no room for it, so a dot there */}
                              <div className="relative"><Icon className="h-4 w-4 shrink-0" />{iconOnly && <SidebarBadge badge={groupBadge} isCollapsed />}</div>
                            {!iconOnly && <span className="truncate flex-1">{item.label}</span>}
                              {!iconOnly && <SidebarBadge badge={groupBadge} isCollapsed={false} />}
                              {!iconOnly && hasFlyout && (
                                <ChevronRight className="ml-1 h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
                              )}
                          </Link>
                        );
                        return (
                          <li key={item.to}>
                              {hasFlyout && isTablet ? (
                                <TabletFlyoutRow
                                  item={item}
                                  pathname={pathname}
                                  navBadges={navBadges}
                                  trigger={link}
                                />
                              ) : hasFlyout && !isTablet ? (
                                <SidebarFlyoutRow
                                  item={item}
                                  pathname={pathname}
                                  navBadges={navBadges}
                                  isCollapsed={iconOnly}
                                  trigger={link}
                                />
                              ) : iconOnly ? (
                              <Tooltip>
                                <TooltipTrigger asChild>{link}</TooltipTrigger>
                                <TooltipContent side="right">{item.label}</TooltipContent>
                              </Tooltip>
                            ) : (
                              <div className="relative group/navrow">
                                {link}
                                <button
                                  type="button"
                                  onClick={(e) => handleTogglePin(e, item.to, item.label)}
                                  aria-label={pinned ? `Unpin ${item.label}` : `Pin ${item.label}`}
                                  title={pinned ? "Unpin from favorites" : "Pin to favorites"}
                                  className={cn(
                                    "absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 transition-opacity",
                                    pinned
                                      ? "text-muted-foreground opacity-70 hover:bg-sidebar-accent hover:text-foreground hover:opacity-100"
                                      : "text-muted-foreground opacity-0 hover:bg-sidebar-accent hover:text-foreground group-hover/navrow:opacity-70 focus:opacity-100",
                                  )}
                                >
                                  {pinned ? <PinOff className="h-3.5 w-3.5" /> : <Pin className="h-3.5 w-3.5" />}
                                </button>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </nav>

      </aside>

      {/* Mobile top bar */}
      <div className="flex min-w-0 flex-1 flex-col md:pt-[env(safe-area-inset-top)]">
        {/* The PWA runs under a translucent iOS status bar, so scrolled page
            content would print over the clock/battery. This opaque strip
            covers exactly the status-bar inset (0px in a normal browser tab). */}
        <div
          aria-hidden
          className="pointer-events-none fixed inset-x-0 top-0 z-[41] bg-background md:hidden"
          style={{ height: "env(safe-area-inset-top, 0px)" }}
        />
        {/* Phone top bar: the JF Effect mark in the middle (Crew's look), tools left, More / you right */}
        {/* under the notch, or right under the View as client banner (it holds the notch) */}
        {/* Fixed at the very top, opaque, the notch inside it (like Crew's bar): iOS 26 draws
            its own blur over whatever sits under the status bar unless a real fixed, opaque,
            full-width bar is at the top edge, so a bar that scrolled with the page showed blurred. */}
        {!pageBar && <header
          className="shell-bar fixed inset-x-0 top-[var(--app-chrome-top)] z-40 grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-b border-border/60 bg-background px-2 md:hidden"
          style={{ paddingTop: "var(--app-safe-top)" }}
          data-shell-bar
          data-hidden={shellBarHidden ? "" : undefined}
        >
          {/* search on the left and the menu on the right, the same size and the same inset, with the
              brand centred between them (appearance lives in Account, never up here): staff search
              everything (the palette), anyone else the app's pages (More, its search field ready) */}
          <div className="flex h-12 min-w-0 items-center justify-start gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                if (isStaffRole) return setPaletteOpen(true);
                setMoreSearch(true);
                setMoreOpen(true);
              }}
              aria-label={isStaffRole ? "Search workout library" : "Search the app"}
              className="h-10 w-10 shrink-0 rounded-full px-0"
              data-bar-search
            >
              <Search className="h-5 w-5" />
            </Button>
          </div>
          <ShellBrand title={title} compact={!simpleHeader} />
          <div className="flex h-12 min-w-0 items-center justify-end gap-1">
            {moreInHeader ? (
              // Big enough to find and hit without looking: every account opens More here.
              <Button variant="ghost" aria-label="More" onClick={() => setMoreOpen(true)} className="h-10 w-10 shrink-0 rounded-full px-0">
                <Menu className="h-5 w-5" />
              </Button>
            ) : (
              <SettingsMenu
                items={items}
                meName={me?.name ?? viewerNameFallback}
                mePic={me?.pic ?? null}
                onSignOut={handleSignOut}
                trigger={
                  <Button variant="ghost" size="sm" aria-label="Settings" className="h-10 w-10 shrink-0 rounded-full px-0">
                    <SettingsIcon className="h-5 w-5" />
                  </Button>
                }
              />
            )}
            {!simpleHeader && (
              <SettingsMenu
                items={items}
                meName={me?.name ?? viewerNameFallback}
                mePic={me?.pic ?? null}
                onSignOut={handleSignOut}
                trigger={
                  <button type="button" aria-label="Account menu" className="shrink-0 rounded-full">
                    <UserAvatar src={me?.pic ?? null} name={me?.name ?? viewerNameFallback} size={28} expandable={false} />
                  </button>
                }
              />
            )}
          </div>
        </header>}
        {/* holds the bar's room in the page (48px + its border), so nothing sits under it */}
        {!pageBar && <div aria-hidden className="md:hidden" style={{ height: "calc(var(--app-safe-top) + 3rem + 1px)" }} data-shell-bar-room />}

        <main className="phone-column w-full max-w-full box-border min-w-0 flex-1 overflow-x-hidden pb-[calc(140px+env(safe-area-inset-bottom))] md:pb-0">
          {/* Refreshing: the bar's re-tap, or a pull down at the top of a tab's own page (Instagram's).
              First in the page, so the room it makes for its spinner opens right under the top bar. */}
          <TabRefresh
            pull={barItems.some((i) => i.to === pathname)}
            top="calc(var(--app-chrome-top) + var(--app-safe-top) + 3rem + 5px)"
          />
          {/* a page with its own bar puts the switch under it */}
          {!pageBar && !isImpersonating && <DualAccountSwitcher />}
          {/* story rings on photos outside Crew (Messages, chat lists): the crew's stories already on the phone */}
          <ShellPageContext.Provider value><GlobalStoryHost>{children}</GlobalStoryHost></ShellPageContext.Provider>
        </main>

        {/* Mobile bottom nav — fixed, app-like tab bar */}
        <MobileBottomBar
          // Canonical contract: five buttons TOTAL, with "More" occupying one
          // of the five positions (never a fixed sixth button).
          items={barItems}
          pathname={pathname}
          search={search}
          hash={hash}
          navBadges={navBadges}
          onNavigate={(to) => {
            tabTap(to);
            if (!isImpersonating) markNavSeen(user?.id, to);
          }}
          onRetap={retapTab}
          moreOpen={moreOpen}
          onOpenMore={() => setMoreOpen(true)}
        />
      </div>

      {/* Mobile "More" sheet — full grouped menu + search */}
      <MobileNavDrawer
        open={moreOpen}
        onOpenChange={(o) => {
          setMoreOpen(o);
          if (!o) { setMoreQuery(""); setMoreSearch(false); }
        }}
        focusSearch={moreSearch}
        title={title}
        grouped={grouped}
        activeTo={activeTo}
        pathname={pathname}
        navBadges={navBadges}
        query={moreQuery}
        setQuery={setMoreQuery}
        filteredResults={moreFiltered}
        onBar={barPages}
        account={
          simpleHeader ? (
            <div className="mb-2 space-y-1 border-b border-border px-1 pb-2">
              {/* Same account menu the avatar used to open: photo, email, sign out */}
              <SettingsMenu
                items={[]}
                align="start"
                meName={me?.name ?? viewerNameFallback}
                mePic={me?.pic ?? null}
                onSignOut={handleSignOut}
                trigger={
                  <button type="button" aria-label="Account" className="flex min-h-[56px] w-full items-center gap-3 rounded-md px-2 py-2 text-left active:bg-sidebar-accent/70">
                    <UserAvatar src={me?.pic ?? null} name={me?.name ?? viewerNameFallback} size={36} expandable={false} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold">{me?.name || viewerNameFallback}</span>
                      <span className="block truncate text-[12px] text-muted-foreground">Photo, email, sign out</span>
                    </span>
                    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                  </button>
                }
              />
              {/* no Appearance row here: it's chosen once, in Account → Appearance */}
            </div>
          ) : null
        }
      />

      {/* Global Command Palette — ⌘K / Ctrl+K (mobile: full-screen sheet) */}
      <CommandPalette
        open={paletteOpen}
        onOpenChange={setPaletteOpen}
        role={isImpersonating ? null : (role as AdminRole | null) ?? null}
      />
      <ClientPovQuickPicker />
      <AccessRevocationWatch />
    </div>
    </TooltipProvider>
  );
}

export interface Crumb {
  label: ReactNode;
  to?: string;
}

// ------- ⌘K palette: workout library results -------
const TEMPLATE_TYPE_LABEL: Record<string, string> = {
  full_prep: "Full Prep",
  block: "Block",
  week: "Week",
  day: "Day",
  exercise_row: "Exercise Row",
};
const TRAINING_STYLE_LABEL: Record<string, string> = {
  powerlifting: "Powerlifting",
  bodybuilding: "Bodybuilding",
  strength: "Strength",
  lifestyle: "Lifestyle",
  hybrid: "Hybrid",
  rehab: "Rehab",
  conditioning: "Conditioning",
  custom: "Custom",
};

type TemplateRow = {
  id: string;
  name: string;
  template_type: string;
  training_style: string;
  training_focus?: string | null;
  tags?: string[] | null;
  weeks?: number | null;
  days_per_week?: number | null;
  est_duration_min?: number | null;
};

function WorkoutLibraryResults({
  query,
  onPick,
}: {
  query: string;
  onPick: (tpl: TemplateRow) => void;
}) {
  const { data: templates = [], isLoading } = useQuery({
    queryKey: ["cmd-k-templates", query],
    queryFn: () => listTemplates({ q: query, limit: query ? 50 : 12 } as any),
    staleTime: 30_000,
  });

  if (isLoading) {
    return <CommandEmpty>Searching workouts…</CommandEmpty>;
  }
  if (!templates.length) {
    return (
      <CommandEmpty>
        {query ? "No workouts match that search." : "No workouts in your library yet."}
      </CommandEmpty>
    );
  }

  // Group by template_type so a long list stays scannable.
  const grouped = new Map<string, TemplateRow[]>();
  for (const t of templates as TemplateRow[]) {
    const key = t.template_type || "other";
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key)!.push(t);
  }

  return (
    <>
      {Array.from(grouped.entries()).map(([typeKey, rows]) => (
        <CommandGroup key={typeKey} heading={TEMPLATE_TYPE_LABEL[typeKey] ?? typeKey}>
          {rows.map((tpl) => {
            const style = TRAINING_STYLE_LABEL[tpl.training_style] ?? tpl.training_style;
            const meta = [
              style,
              tpl.training_focus,
              tpl.weeks != null ? `${tpl.weeks}w` : null,
              tpl.days_per_week != null ? `${tpl.days_per_week}d/wk` : null,
            ].filter(Boolean).join(" · ");
            const tags = (tpl.tags ?? []).slice(0, 3).join(" · ");
            const haystack = [tpl.name, meta, tags, style, tpl.training_focus, ...(tpl.tags ?? [])]
              .filter(Boolean).join(" ");
            return (
              <CommandItem
                key={tpl.id}
                value={haystack}
                onSelect={() => onPick(tpl)}
              >
                <BookOpen className="mr-2 h-4 w-4 shrink-0 text-primary" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">{tpl.name}</div>
                  {meta && <div className="truncate text-[11px] text-muted-foreground">{meta}</div>}
                </div>
              </CommandItem>
            );
          })}
        </CommandGroup>
      ))}
      <CommandGroup heading="Quick links">
        <CommandItem
          value="open workout library"
          onSelect={() => {
            onPick({ id: "__library__" } as any);
          }}
        >
          <BookOpen className="mr-2 h-4 w-4" /> Open full workout library
        </CommandItem>
      </CommandGroup>
    </>
  );
}

// ------- Mobile bottom-nav helpers (grouped item + long-press) -------
/**
 * Hold-to-open + drag-to-select gesture for the floating bar.
 *
 * - Long-press (~260ms) opens the popover.
 * - While still pressed, the option directly under the finger is highlighted
 *   live and selected on release.
 * - Short tap is treated as a normal click (caller decides what that does).
 * - The trigger button itself never gets a press highlight — we suppress
 *   the OS tap-highlight and don't toggle classes during the press.
 */
function useHoldDragSelect({
  enabled, onOpen, onSelect, onShortTap, longMs = 260,
}: {
  enabled: boolean;
  onOpen: () => void;
  onSelect: (id: string) => void;
  onShortTap: () => void;
  longMs?: number;
}) {
  const timer = useRef<number | null>(null);
  const pressed = useRef(false);
  const dragging = useRef(false);
  const highlightRef = useRef<string | null>(null);
  const [highlight, setHighlight] = useState<string | null>(null);

  const elementToOption = (x: number, y: number): string | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const opt = el?.closest("[data-bar-option]") as HTMLElement | null;
    return opt?.dataset.barOption ?? null;
  };

  // Stable listener refs across renders. If we recreated these inline every
  // render, `setHighlight` during a press would replace the references and
  // `removeEventListener` in cleanup would no longer match the originals,
  // leaving zombie `pointermove` listeners that cause UI glitches.
  const onMoveRef = useRef<(e: PointerEvent) => void>(() => {});
  const onUpRef = useRef<(e: PointerEvent) => void>(() => {});
  const onCancelRef = useRef<() => void>(() => {});
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;

  const cleanup = () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    pressed.current = false;
    dragging.current = false;
    highlightRef.current = null;
    setHighlight(null);
    window.removeEventListener("pointermove", onMoveRef.current);
    window.removeEventListener("pointerup", onUpRef.current);
    window.removeEventListener("pointercancel", onCancelRef.current);
  };

  onMoveRef.current = (e: PointerEvent) => {
    if (!dragging.current) return;
    const id = elementToOption(e.clientX, e.clientY);
    if (id !== highlightRef.current) {
      highlightRef.current = id;
      setHighlight(id);
    }
  };
  onUpRef.current = (e: PointerEvent) => {
    const wasDragging = dragging.current;
    const id = wasDragging ? elementToOption(e.clientX, e.clientY) : null;
    cleanup();
    if (wasDragging && id) onSelectRef.current(id);
  };
  onCancelRef.current = () => cleanup();

  const onPointerDown = (e: React.PointerEvent) => {
    if (!enabled) return;
    pressed.current = true;
    if (timer.current) clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      if (!pressed.current) return;
      dragging.current = true;
      onOpen();
      // Seed highlight with whatever's under the finger right now (could be the trigger).
      const id = elementToOption(e.clientX, e.clientY);
      highlightRef.current = id;
      setHighlight(id);
    }, longMs);
    window.addEventListener("pointermove", onMoveRef.current);
    window.addEventListener("pointerup", onUpRef.current, { once: true });
    window.addEventListener("pointercancel", onCancelRef.current, { once: true });
  };

  const onClick = (e: React.MouseEvent) => {
    if (dragging.current) { e.preventDefault(); return; }
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    onShortTap();
  };

  return { onPointerDown, onClick, highlight };
}

function navBadgeFor(item: NavItem, navBadges: Record<string, { count?: number; dot?: boolean }>) {
  if (!item.children) return navBadges[item.to];
  let count = 0;
  let dot = false;
  // the row's own page (a row with nothing listed has no child for it) and every child, once each
  const tos = new Set([item.to, ...item.children.map((c) => c.to)]);
  for (const to of tos) {
    const b = navBadges[to];
    if (!b) continue;
    if (b.count) count += b.count;
    if (b.dot) dot = true;
  }
  return count > 0 ? { count } : dot ? { dot: true } : undefined;
}

function SidebarBadge({ badge, isCollapsed }: { badge?: { count?: number; dot?: boolean }; isCollapsed: boolean }) {
  if (!badge) return null;
  const count = badge.count ?? 0;
  if (isCollapsed) {
    return <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-destructive ring-1 ring-sidebar" />;
  }
  if (count > 0) {
    return (
      <span className="ml-auto flex h-4 min-w-[16px] items-center justify-center rounded-full bg-destructive px-1 text-[9px] font-bold text-destructive-foreground ring-1 ring-destructive/20">
        {count > 99 ? "99+" : count}
      </span>
    );
  }
  if (badge.dot) {
    return <span className="ml-auto h-2 w-2 rounded-full bg-destructive" />;
  }
  return null;
}

/**
 * Desktop hover flyout for a sidebar row that has `children`. Clicking the
 * primary label navigates immediately (the caller passes the fully rendered
 * `<Link>` as `trigger`). Hover / focus opens a Radix Popover to the right
 * of the sidebar with the child links. A short bridged delay prevents
 * flicker when the cursor moves from the row into the flyout.
 */
function SidebarFlyoutRow({
  item, pathname, navBadges, isCollapsed, trigger,
}: {
  item: NavItem;
  pathname: string;
  navBadges: Record<string, { count?: number; dot?: boolean }>;
  isCollapsed: boolean;
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const clearTimers = () => {
    if (openTimer.current) { clearTimeout(openTimer.current); openTimer.current = null; }
    if (closeTimer.current) { clearTimeout(closeTimer.current); closeTimer.current = null; }
  };
  const scheduleOpen = () => {
    clearTimers();
    openTimer.current = window.setTimeout(() => setOpen(true), 90);
  };
  const scheduleClose = () => {
    clearTimers();
    closeTimer.current = window.setTimeout(() => setOpen(false), 180);
  };
  useEffect(() => () => clearTimers(), []);
  // Close whenever the pathname changes so navigating from within the
  // flyout dismisses it immediately.
  useEffect(() => { setOpen(false); }, [pathname]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <div
          onMouseEnter={scheduleOpen}
          onMouseLeave={scheduleClose}
          onFocusCapture={() => setOpen(true)}
          className="relative"
        >
          {isCollapsed ? (
            <Tooltip>
              <TooltipTrigger asChild>{trigger as any}</TooltipTrigger>
              <TooltipContent side="right">{item.label}</TooltipContent>
            </Tooltip>
          ) : trigger}
        </div>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        sideOffset={6}
        collisionPadding={12}
        avoidCollisions
        className="w-60 max-h-[calc(100vh-24px)] overflow-y-auto p-1.5"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onMouseEnter={() => { clearTimers(); setOpen(true); }}
        onMouseLeave={scheduleClose}
      >
        <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
          {item.label}
        </div>
        {(() => {
          const kids = listedChildren(item);
          const primary = kids.filter((c) => !c.section);
          const sections: { label: string; items: NavItem[] }[] = [];
          for (const c of kids) {
            if (!c.section) continue;
            const existing = sections.find((s) => s.label === c.section);
            if (existing) existing.items.push(c);
            else sections.push({ label: c.section, items: [c] });
          }
          const renderRow = (c: NavItem) => {
            const CIcon = c.icon;
            const active = pathname === c.to || pathname.startsWith(c.to + "/");
            const cb = navBadges[c.to];
            return (
              <li key={c.to}>
                <Link
                  to={c.to}
                  onClick={() => setOpen(false)}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-2.5 py-2 text-sm transition-colors",
                    active
                      ? "bg-primary/15 text-primary font-semibold"
                      : "text-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                  )}
                >
                  <CIcon className="h-4 w-4 shrink-0" />
                  <span className="truncate flex-1">{c.label}</span>
                  <SidebarBadge badge={cb} isCollapsed={false} />
                </Link>
              </li>
            );
          };
          return (
            <>
              <ul className="flex flex-col gap-0.5">{primary.map(renderRow)}</ul>
              {sections.map((s) => (
                <div key={s.label} className="mt-1.5 border-t border-border/60 pt-1.5">
                  <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80">
                    {s.label}
                  </div>
                  <ul className="flex flex-col gap-0.5">{s.items.map(renderRow)}</ul>
                </div>
              ))}
            </>
          );
        })()}
      </PopoverContent>
    </Popover>
  );
}

/**
 * Tap-triggered flyout for the tablet sidebar. The label link still
 * navigates on tap; a dedicated chevron button opens the child popover.
 * Two separate tap targets, each ≥44px, no hover requirement.
 */
function TabletFlyoutRow({
  item, pathname, navBadges, trigger,
}: {
  item: NavItem;
  pathname: string;
  navBadges: Record<string, { count?: number; dot?: boolean }>;
  trigger: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [pathname]);
  const kids = listedChildren(item);
  const primary = kids.filter((c) => !c.section);
  const sections: { label: string; items: NavItem[] }[] = [];
  for (const c of kids) {
    if (!c.section) continue;
    const existing = sections.find((s) => s.label === c.section);
    if (existing) existing.items.push(c);
    else sections.push({ label: c.section, items: [c] });
  }
  const renderRow = (c: NavItem) => {
    const CIcon = c.icon;
    const active = pathname === c.to || pathname.startsWith(c.to + "/");
    const cb = navBadges[c.to];
    return (
      <li key={c.to}>
        <Link
          to={c.to}
          onClick={() => setOpen(false)}
          className={cn(
            "flex min-h-[44px] items-center gap-2.5 rounded-md px-3 py-2.5 text-sm transition-colors",
            active
              ? "bg-primary/15 text-primary font-semibold"
              : "text-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground active:bg-sidebar-accent/70",
          )}
        >
          <CIcon className="h-4 w-4 shrink-0" />
          <span className="truncate flex-1">{c.label}</span>
          <SidebarBadge badge={cb} isCollapsed={false} />
        </Link>
      </li>
    );
  };
  return (
    <div className="relative">
      {trigger}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`Open ${item.label} submenu`}
            aria-expanded={open}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }}
            className={cn(
              "absolute right-1 top-1/2 -translate-y-1/2 grid h-8 w-8 place-items-center rounded-md text-muted-foreground",
              "hover:bg-sidebar-accent hover:text-foreground active:bg-sidebar-accent/70",
              open && "bg-sidebar-accent text-foreground",
            )}
            style={{ WebkitTapHighlightColor: "transparent" }}
          >
            <ChevronRight className={cn("h-4 w-4 transition-transform", open && "rotate-90")} />
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="right"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          avoidCollisions
          className="w-72 max-h-[calc(100vh-24px)] overflow-y-auto p-2"
          onOpenAutoFocus={(e) => e.preventDefault()}
        >
          <div className="px-2 pb-1.5 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
            {item.label}
          </div>
          <ul className="flex flex-col gap-0.5">{primary.map(renderRow)}</ul>
          {sections.map((s) => (
            <div key={s.label} className="mt-1.5 border-t border-border/60 pt-1.5">
              <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80">
                {s.label}
              </div>
              <ul className="flex flex-col gap-0.5">{s.items.map(renderRow)}</ul>
            </div>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
}

/**
 * The phone's tab bar (hidden from md up), TikTok's and Instagram's: edge to
 * edge and flush with the bottom, one row of equal tabs (--mobile-bar-h, 50px:
 * a 24px icon over a 10px label) over the home indicator's room
 * (env(safe-area-inset-bottom)), opaque with a hairline on top. Its top edge
 * from the bottom of the screen is --mobile-bar-top, what pages and floating
 * buttons clear. Over Crew's paged feed it's black whatever the theme, like
 * TikTok's over its videos.
 */
export function MobileBottomBar({ items, pathname, search, hash = "", navBadges, onNavigate, onRetap, moreOpen, onOpenMore }: {
  /** Already resolved to the visible slots (resolveVisibleBarItems). */
  items: NavItem[];
  pathname: string;
  search?: Record<string, unknown>;
  /** Router hash, without "#": a tab tapped while its page shows a #view (Crew's #rankings) goes back to the page itself. */
  hash?: string;
  navBadges: Record<string, { count?: number; dot?: boolean }>;
  onNavigate: (to: string) => void;
  /** The tab you're on, tapped again: back to the top and refresh. */
  onRetap?: (to: string) => void;
  moreOpen: boolean;
  onOpenMore: () => void;
}) {
  const overFeed = useFeedPaging();
  const cols = items.length;
  const gridCols =
    cols === 5 ? "grid-cols-5" : cols === 4 ? "grid-cols-4" : cols === 3 ? "grid-cols-3" : "grid-cols-2";
  // At 320px five columns give ~64px per slot: labels stay on one line.
  const dense = cols >= 5;
  // A plain tab stays lit on its sub-pages (a client's page keeps
  // Clients lit); the deepest matching tab wins, and top-level homes
  // like /admin only light up on themselves.
  const prefixTo = barPrefixMatch(items, pathname);
  return (
    <nav
      data-mobile-bottom-nav
      className={cn(
        "fixed inset-x-0 bottom-0 z-50 border-t md:hidden",
        overFeed ? "dark border-white/10 bg-black text-foreground" : "border-border/70 bg-background",
      )}
      // the home indicator's room (styles.css --mobile-bar-pad: less on the iPhone home-screen app's short layout)
      style={{ paddingBottom: "var(--mobile-bar-pad)" }}
    >
      <div className={cn("mx-auto grid h-[var(--mobile-bar-h)] max-w-[560px]", dense ? "px-0.5" : "px-1", gridCols)}>
        {items.map((item) =>
          item.to === MORE_BAR_TO ? (
            <MoreNavSlot key="more" dense={dense} active={moreOpen} onOpenMore={onOpenMore} />
          ) : (
            <BottomNavSlot
              key={(item.children ? "g:" : "") + item.to + ":" + item.label}
              item={item}
              pathname={pathname}
              search={search}
              hash={hash}
              navBadges={navBadges}
              onNavigate={onNavigate}
              onRetap={onRetap}
              dense={dense}
              prefixActive={prefixTo === item.to}
            />
          ),
        )}
      </div>
    </nav>
  );
}

// Every bar slot shares one box, so icons and labels sit on the same lines
// whichever tab is active. The whole column is the tap, the icon dips on press.
const BAR_SLOT =
  "group/slot relative flex h-full min-w-0 flex-col items-center justify-center gap-[3px] px-0.5 transition-colors touch-manipulation select-none";
const BAR_ICON_BOX = "relative grid h-6 w-6 place-items-center transition-transform duration-150 group-active/slot:scale-90";
/** 24px, a little heavier when it's the tab you're on (TikTok's / Instagram's bolder active icon). */
const barIcon = (active?: boolean) => cn("h-6 w-6", active ? "stroke-[2.3]" : "stroke-[1.8]");
const barLabel = (dense?: boolean, active?: boolean) =>
  // leading after the size: tailwind-merge drops a line-height that comes before a font size.
  cn("w-full truncate text-center tracking-tight", dense ? "text-[10px]" : "text-[10.5px]", "leading-3", active ? "font-semibold" : "font-medium");

function BottomNavBadge({ badge }: { badge?: { count?: number; dot?: boolean } }) {
  if (!badge) return null;
  if (badge.count != null && badge.count > 0) {
    return (
      <span className="absolute -right-2 -top-1.5 grid h-[16px] min-w-[16px] place-items-center rounded-full bg-destructive px-1 text-[9px] font-bold leading-none text-destructive-foreground ring-2 ring-background">
        {badge.count > 9 ? "9+" : badge.count}
      </span>
    );
  }
  if (badge.dot) {
    return <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-destructive ring-2 ring-background" />;
  }
  return null;
}

function BottomNavSlot({ item, pathname, search, hash = "", navBadges, onNavigate, onRetap, dense, prefixActive }: {
  item: NavItem;
  pathname: string;
  search?: Record<string, unknown>;
  hash?: string;
  navBadges: Record<string, { count?: number; dot?: boolean }>;
  onNavigate: (to: string) => void;
  onRetap?: (to: string) => void;
  /** True when 6 columns share the bar — tightens icon/label sizing. */
  dense?: boolean;
  /** This tab is the deepest prefix of the current page (see barPrefixMatch). */
  prefixActive?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const Icon = item.icon;
  const badge = navBadgeFor(item, navBadges);
  // Inside the workout logger: when the last tap on this tab only scrolled up.
  const lastTopTapRef = useRef(0);

  if (!item.children) {
    if (item.to === "__search__") {
      return (
        <button
          type="button"
          onClick={() => { try { window.dispatchEvent(new CustomEvent("open-command-palette")); } catch {} }}
          style={{ WebkitTapHighlightColor: "transparent" }}
          className={cn(BAR_SLOT, "text-muted-foreground hover:text-foreground")}
          aria-label="Search keywords"
        >
          <div className={BAR_ICON_BOX}>
            <Icon className={barIcon()} />
          </div>
          <span className={barLabel(dense)}>{item.label}</span>
        </button>
      );
    }
    if (item.to === "__client_pov__") {
      return (
        <button
          type="button"
          onClick={() => { try { window.dispatchEvent(new CustomEvent("open-client-pov-picker")); } catch {} }}
          style={{ WebkitTapHighlightColor: "transparent" }}
          className={cn(BAR_SLOT, "text-warning hover:text-warning/80")}
          aria-label="Open Client POV picker"
        >
          <div className={BAR_ICON_BOX}>
            <Icon className={barIcon()} />
          </div>
          <span className={barLabel(dense)}>{item.label}</span>
        </button>
      );
    }
    // Some bottom-nav items (e.g. "Messages" → /admin/messages) actually
    // render inside the unified /admin/communication workspace under a
    // specific ?tab=. Honour that alias so the active state stays lit while
    // inside the inbox or any open conversation.
    const tabAlias =
      item.to === "/admin/messages"
        ? { path: "/admin/communication", tab: "messages" }
        : item.to === "/admin/tasks"
          ? { path: "/admin/content", tab: "tasks" }
          : null;
    const active =
      pathname === item.to ||
      !!prefixActive ||
      onPages(item.activeOn, pathname) ||
      (tabAlias != null &&
        pathname === tabAlias.path &&
        (search?.tab === tabAlias.tab ||
          // No tab in URL → workspace falls back to "messages" by default.
          (typeof search?.tab === "undefined" && tabAlias.tab === "messages")));
    return (
      <Link
        to={item.to}
        // the router's own "active" is any page under the tab's address, so every portal
        // page read as Home to a screen reader; the tab says it's current only when `active` does
        activeOptions={{ exact: true, includeSearch: false }}
        onClick={(e) => {
          // Tapping the tab you're already on goes back to the top and refreshes
          // the page, like every app with a feed. With nothing in the URL to clear
          // (Crew's #rankings is), the router stays out of it, so its own scroll
          // reset never cuts the smooth trip up short.
          if (pathname === item.to) {
            if (!hash) e.preventDefault();
            if (onRetap) onRetap(item.to);
            else {
              try {
                window.scrollTo({ top: 0, behavior: "smooth" });
                window.dispatchEvent(new CustomEvent("nav-retap", { detail: item.to }));
              } catch {}
            }
          } else if (prefixActive && topFirstPage(pathname)) {
            // In a workout: the first tap goes back to its top, the next one
            // (or a quick double tap) to the Workouts list.
            const now = Date.now();
            if (topFirstTap(pageScrolledPx(), now - lastTopTapRef.current) === "top") {
              e.preventDefault();
              lastTopTapRef.current = now;
              scrollPageToTop();
              return;
            }
            lastTopTapRef.current = 0;
          }
          onNavigate(item.to);
        }}
        style={{ WebkitTapHighlightColor: "transparent" }}
        className={cn(BAR_SLOT, active ? "text-primary" : "text-muted-foreground hover:text-foreground")}
        aria-current={active ? "page" : undefined}
        aria-label={badge?.count ? `${item.label}, ${badge.count} new` : undefined}
      >
        <div className={BAR_ICON_BOX}>
          <Icon className={barIcon(active)} />
          <BottomNavBadge badge={badge} />
        </div>
        <span className={barLabel(dense, active)}>{item.label}</span>
      </Link>
    );
  }

  const childActive = item.children.some((c) => pathname === c.to || pathname.startsWith(c.to + "/"));
  const childCount = item.children.length;
  const gesture = useHoldDragSelect({
    enabled: true,
    onOpen: () => setOpen(true),
    onSelect: (id) => {
      setOpen(false);
      onNavigate(id);
      if (id === "__search__") {
        try { window.dispatchEvent(new CustomEvent("open-command-palette")); } catch {}
      } else if (id === "__client_pov__") {
        try { window.dispatchEvent(new CustomEvent("open-client-pov-picker")); } catch {}
      } else {
        navigate({ to: id });
      }
    },
    // Radix's PopoverTrigger already toggles `open` via `onOpenChange` when the
    // trigger button is tapped. Don't toggle again here or the two updates
    // cancel out and the menu flickers ("glitches") on tap.
    onShortTap: () => {},
  });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onPointerDown={gesture.onPointerDown}
          onClick={gesture.onClick}
          onContextMenu={(e) => e.preventDefault()}
          style={{ WebkitTapHighlightColor: "transparent" }}
          className={cn(BAR_SLOT, childActive ? "text-primary" : "text-muted-foreground")}
          aria-label={item.label}
        >
          <div className={BAR_ICON_BOX}>
            <Icon className={barIcon(childActive)} />
            <BottomNavBadge badge={badge} />
            {/* multi-option indicator dots */}
            <span className="pointer-events-none absolute -top-1 left-1/2 flex -translate-x-1/2 gap-[2px]">
              {Array.from({ length: Math.min(3, childCount) }).map((_, i) => (
                <span key={i} className={cn("h-[3px] w-[3px] rounded-full", childActive ? "bg-primary/80" : "bg-muted-foreground/60")} />
              ))}
            </span>
          </div>
          <span className={barLabel(dense, childActive)}>{item.label}</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="center"
        className="w-52 p-1.5"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <div className="px-2 py-1 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">{item.label}</div>
        <ul className="flex flex-col gap-0.5">
          {item.children.map((c) => {
            const CIcon = c.icon;
            const active = pathname === c.to || pathname.startsWith(c.to + "/");
            const cb = navBadges[c.to];
            const highlighted = gesture.highlight === c.to;
            if (c.to === "__search__") {
              return (
                <li key={c.to}>
                  <button
                    type="button"
                    data-bar-option={c.to}
                    onClick={() => {
                      setOpen(false);
                      try { window.dispatchEvent(new CustomEvent("open-command-palette")); } catch {}
                    }}
                    style={{ WebkitTapHighlightColor: "transparent" }}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2.5 text-sm font-medium transition-colors select-none text-left",
                      highlighted ? "bg-accent text-accent-foreground scale-[1.01]" : "hover:bg-accent",
                    )}
                  >
                    <div className="relative">
                      <CIcon className="h-4 w-4" />
                    </div>
                    <span className="flex-1 truncate">{c.label}</span>
                  </button>
                </li>
              );
            }
            if (c.to === "__client_pov__") {
              return (
                <li key={c.to}>
                  <button
                    type="button"
                    data-bar-option={c.to}
                    onClick={() => {
                      setOpen(false);
                      try { window.dispatchEvent(new CustomEvent("open-client-pov-picker")); } catch {}
                    }}
                    style={{ WebkitTapHighlightColor: "transparent" }}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-md px-2.5 py-2.5 text-sm font-medium transition-colors select-none text-left",
                      highlighted ? "bg-accent text-accent-foreground scale-[1.01]" : "hover:bg-accent text-warning",
                    )}
                  >
                    <div className="relative">
                      <CIcon className="h-4 w-4" />
                    </div>
                    <span className="flex-1 truncate">{c.label}</span>
                  </button>
                </li>
              );
            }
            return (
              <li key={c.to}>
                <Link
                  to={c.to}
                  data-bar-option={c.to}
                  onClick={() => { onNavigate(c.to); setOpen(false); }}
                  style={{ WebkitTapHighlightColor: "transparent" }}
                  className={cn(
                    "flex items-center gap-2.5 rounded-md px-2.5 py-2.5 text-sm font-medium transition-colors select-none",
                    active
                      ? "bg-primary/15 text-primary"
                      : highlighted
                      ? "bg-accent text-accent-foreground scale-[1.01]"
                      : "hover:bg-accent",
                  )}
                >
                  <div className="relative">
                    <CIcon className="h-4 w-4" />
                    <BottomNavBadge badge={cb} />
                  </div>
                  <span className="flex-1 truncate">{c.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
}

function MoreNavSlot({ active, onOpenMore, dense }: { active: boolean; onOpenMore: () => void; dense?: boolean }) {
  return (
    <button
      type="button"
      onClick={onOpenMore}
      style={{ WebkitTapHighlightColor: "transparent" }}
      className={cn(BAR_SLOT, active ? "text-primary" : "text-muted-foreground hover:text-foreground")}
      aria-label="More"
    >
      <div className={BAR_ICON_BOX}>
        <MoreHorizontal className={barIcon(active)} />
      </div>
      <span className={barLabel(dense, active)}>More</span>
    </button>
  );
}

/**
 * A page's back button: back through the app's own history when there is
 * some (the router's own count, never `window.history.length`, which also
 * counts pages from before the app and forward entries), otherwise to
 * `backTo` (opened from a link, a refresh or a notification). The fallback
 * replaces, so a later back never returns to the page that was left.
 */
export function usePageBack(backTo?: string): () => void {
  const navigate = useNavigate();
  const router = useRouter();
  return () => {
    if (router.history.canGoBack()) {
      router.history.back();
      return;
    }
    if (backTo) void navigate({ href: backTo, replace: true });
  };
}

/**
 * The JF Effect mark centred in the phone bar, drawn like Crew's (the logo and
 * the italic name), so every screen opens under the same brand. A staff
 * shell's own name (Admin, Coach, Finance) sits small underneath.
 */
function ShellBrand({ title, compact }: { title: string; compact?: boolean }) {
  const sub = title && title.trim().toLowerCase() !== "jf effect" ? title : null;
  return (
    <div className="flex min-w-0 items-center justify-center gap-2 max-[359px]:gap-1.5" data-shell-brand>
      <img
        src={logoSmall}
        alt="JF Effect"
        className="h-[26px] w-[26px] shrink-0 rounded-[7px] object-cover max-[359px]:h-[22px] max-[359px]:w-[22px] max-[359px]:rounded-[6px]"
      />
      <div className={cn("flex min-w-0 flex-col items-start", compact && "max-[359px]:hidden")}>
        {/* italic letters lean past their box: a little room on the right so the T isn't clipped */}
        <span className="truncate pr-[3px] text-[19px] font-bold uppercase italic leading-[1.1] tracking-[-0.035em] max-[359px]:text-[16px]">
          JF Effect
        </span>
        {sub && (
          <span className="truncate text-[9px] font-bold uppercase leading-none tracking-[0.18em] text-muted-foreground">{sub}</span>
        )}
      </div>
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  actions,
  backTo,
  backLabel,
  breadcrumbs,
  actionsInline = false,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  /**
   * Phones: the actions sit on the title's own row (right side) instead of a
   * row of their own above it, the subtitle full width under both. For a page
   * with no back button and a few small actions (Workouts).
   */
  actionsInline?: boolean;
  /** Parent route fallback if no in-app history is available. */
  backTo?: string;
  /** Label shown on the back button. Defaults to "Back". */
  backLabel?: string;
  /** Optional compact breadcrumb trail (hidden on mobile). */
  breadcrumbs?: Crumb[];
}) {
  const handleBack = usePageBack(backTo);
  const showBack = !!backTo;
  if (actionsInline && !showBack) {
    return (
      <div className="border-b border-border/60 bg-background px-4 py-2 md:px-5 xl:px-6 xl:py-3" data-page-header-inline>
        <div className="flex min-h-10 items-center justify-between gap-2">
          <h1 className="min-w-0 truncate text-lg font-bold leading-tight tracking-tight md:text-xl xl:text-2xl">{title}</h1>
          <div className="flex shrink-0 items-center gap-1.5">
            {actions}
          </div>
        </div>
        {subtitle ? <p className="text-xs text-muted-foreground xl:text-sm break-words">{subtitle}</p> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 border-b border-border/60 bg-background px-4 py-2 md:flex-row md:flex-wrap md:items-center md:justify-between md:gap-3 md:px-5 md:py-2 xl:px-6 xl:py-3">
      <div className="order-2 min-w-0 w-full md:order-1 md:flex-1">
        {showBack && (
          <div className="mb-1 hidden items-center gap-2 md:flex">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2 h-8 gap-1.5 px-2 text-muted-foreground hover:text-foreground"
              onClick={handleBack}
              aria-label={backLabel || "Back"}
            >
              <ArrowLeft className="h-4 w-4" />
              <span className="text-xs font-medium">{backLabel || "Back"}</span>
            </Button>
            {breadcrumbs && breadcrumbs.length > 0 && (
              <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-1 text-xs text-muted-foreground md:flex">
                {breadcrumbs.map((c, i) => (
                  <span key={i} className="flex min-w-0 items-center gap-1">
                    {i > 0 && <span className="text-muted-foreground/60">/</span>}
                    {c.to ? (
                      <Link to={c.to} className="truncate hover:text-foreground">{c.label}</Link>
                    ) : (
                      <span className="truncate">{c.label}</span>
                    )}
                  </span>
                ))}
              </nav>
            )}
          </div>
        )}
        <h1 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-lg font-bold leading-tight tracking-tight md:text-xl xl:text-2xl break-words">{title}</h1>
        {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground xl:text-sm break-words">{subtitle}</p> : null}
      </div>
      {/* Mobile: back button and the actions share ONE compact nav row. No
          notifications bell: what it listed lives where it belongs now (coach
          chats and workout notes in Messages, likes/comments/follows in Crew
          Activity). */}
      <div className="order-1 flex items-center justify-between gap-2 md:order-2 md:w-auto md:justify-end">
        {showBack ? (
          <button
            type="button"
            onClick={handleBack}
            aria-label={backLabel || "Back"}
            className="inline-flex h-10 min-w-[44px] shrink-0 items-center gap-1.5 rounded-full border border-border bg-muted/50 px-3 text-sm font-semibold text-foreground transition hover:bg-muted active:scale-[0.98] md:hidden"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>{backLabel || "Back"}</span>
          </button>
        ) : <span className="md:hidden" />}
        {/* No Crew "N new" pill here: Crew's count is on its own menu row and bar tab. */}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {actions}
        </div>
      </div>
    </div>
  );
}

/**
 * Mobile full-screen navigation drawer.
 *
 * Two views:
 *  - Root: real destinations shown immediately, grouped by section label, with
 *    a right-side chevron ONLY on categories that have secondary pages.
 *  - Submenu: replaces the root when a chevron is tapped; shows a `< Back`
 *    row plus the parent's children as a flat list (respecting `child.section`
 *    dividers). No accordions, no nested indentation.
 *
 * Search always renders a flat result list and short-circuits both views.
 */
function MobileNavDrawer({
  open, onOpenChange, title, grouped, activeTo, pathname, navBadges,
  query, setQuery, filteredResults, account, focusSearch = false, onBar,
}: {
  /** Pages with a tab in the bottom bar (their rows are left out; search still finds them). */
  onBar?: ReadonlySet<string>;
  /** Opened from the top bar's search: the search field takes focus, not the first button. */
  focusSearch?: boolean;
  /** Shown at the top of the root list (client portal: the account row). */
  account?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  grouped: { label: string | undefined; items: NavItem[] }[];
  activeTo: string | null;
  pathname: string;
  navBadges: Record<string, { count?: number; dot?: boolean }>;
  query: string;
  setQuery: (q: string) => void;
  filteredResults: { item: NavItem; group: string }[] | null;
}) {
  const [submenu, setSubmenu] = useState<NavItem | null>(null);
  // Reset submenu when the drawer closes so reopening always lands on root.
  useEffect(() => {
    if (!open) setSubmenu(null);
  }, [open]);

  const close = () => onOpenChange(false);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const view = useVisualViewportBox(open);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          side="bottom"
          hideCloseButton
          className="flex h-[100dvh] max-h-[100dvh] w-full flex-col gap-0 overflow-hidden p-0 md:hidden data-[state=open]:animate-none data-[state=closed]:animate-none transition-none"
          // Pin both edges to the visible screen, including iOS's focus-induced pan.
          // Inline overflow/maxHeight also beat the phone-column landscape defaults.
          style={{ top: view?.top ?? 0, bottom: "auto", height: view?.height ?? "100dvh", maxHeight: "none", overflow: "hidden" }}
          onOpenAutoFocus={(e) => {
            if (!focusSearch || !searchRef.current) return;
            e.preventDefault();
            // This drawer opens in place: focus never lands on a sliding input.
            searchRef.current.focus({ preventScroll: true });
          }}
        >
          <SheetHeader
            className="shrink-0 border-b border-border px-4 pb-3"
            style={{ paddingTop: `calc(max(0px, env(safe-area-inset-top) - ${view?.top ?? 0}px) + 0.75rem)` }}
          >
            <div className="flex items-center gap-2">
              {submenu ? (
                <button
                  type="button"
                  onClick={() => setSubmenu(null)}
                  className="inline-flex h-10 min-w-[72px] items-center justify-center gap-1 rounded-full border border-border bg-background/90 px-3 text-sm font-semibold text-foreground shadow-sm ring-offset-background backdrop-blur transition hover:bg-secondary active:bg-secondary/80"
                  aria-label="Back"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span>Back</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenChange(false)}
                  className="inline-flex h-10 min-w-[72px] items-center justify-center gap-1 rounded-full border border-border bg-background/90 px-3 text-sm font-semibold text-foreground shadow-sm ring-offset-background backdrop-blur transition hover:bg-secondary active:bg-secondary/80"
                  aria-label="Back"
                >
                  <ChevronLeft className="h-4 w-4" />
                  <span>Back</span>
                </button>
              )}
              <SheetTitle className="flex-1 truncate text-left text-base font-bold tracking-tight">
                {submenu ? submenu.label : title}
              </SheetTitle>
            </div>
          </SheetHeader>

        {!submenu && (
          <div className="shrink-0 border-b border-border px-3 py-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={searchRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search pages…"
                className="h-10 pl-8 text-base"
                aria-label="Search pages"
                data-more-search
              />
            </div>
          </div>
        )}

        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2"
          style={{
            paddingBottom: view?.keyboard ? "1.5rem" : "calc(env(safe-area-inset-bottom) + 1.5rem)",
          }}
        >
          {submenu ? (
            <MobileSubmenu
              parent={submenu}
              pathname={pathname}
              onNavigate={close}
            />
          ) : filteredResults ? (
            <ul className="space-y-0.5">
              {filteredResults.length === 0 && (
                <li className="px-3 py-6 text-center text-sm text-muted-foreground">No matches.</li>
              )}
              {filteredResults.map(({ item, group }) => {
                const Icon = item.icon;
                return (
                  <li key={`${group}:${item.to}:${item.label}`}>
                    <Link
                      to={item.to}
                      onClick={() => { setQuery(""); close(); }}
                      className="flex min-h-[52px] items-center gap-3 rounded-md px-3 py-3 text-base hover:bg-sidebar-accent active:bg-sidebar-accent/70"
                    >
                      <Icon className="h-5 w-5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="truncate font-semibold">{item.label}</div>
                        {group && (
                          <div className="truncate text-[12px] text-muted-foreground">{group}</div>
                        )}
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : (
            <>
            {account}
            <MobileRoot
              grouped={grouped}
              activeTo={activeTo}
              pathname={pathname}
              navBadges={navBadges}
              onOpenCategory={setSubmenu}
              onNavigate={close}
              onBar={onBar}
            />
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function MobileRoot({
  grouped, activeTo, pathname, navBadges, onOpenCategory, onNavigate, onBar,
}: {
  grouped: { label: string | undefined; items: NavItem[] }[];
  activeTo: string | null;
  pathname: string;
  navBadges: Record<string, { count?: number; dot?: boolean }>;
  onOpenCategory: (item: NavItem) => void;
  onNavigate: () => void;
  /** Pages the bottom bar already has a tab for: no row of their own here (More's search still finds them). */
  onBar?: ReadonlySet<string>;
}) {
  // a row that only repeats a tab under your thumb is left out; one with pages of its own stays
  const shown = grouped
    .map((g) => ({ ...g, items: g.items.filter((i) => !(onBar?.has(i.to) && listedChildren(i).length === 0)) }))
    .filter((g) => g.items.length > 0);
  return (
    <div className="space-y-3">
      {shown.map((group) => (
        <div key={group.label ?? "default"}>
          {group.label && (
            <div className="px-3 pb-1 pt-1 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
              {group.label}
            </div>
          )}
          <ul className="space-y-0.5">
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = item.to === activeTo;
              const hasChildren = listedChildren(item).length > 0;
              const b = navBadgeFor(item, navBadges);
              return (
                <li key={item.to} className="relative flex items-stretch">
                  <Link
                    to={item.to}
                    onClick={onNavigate}
                    className={cn(
                      "flex min-h-[52px] flex-1 items-center gap-3 rounded-md px-3 py-3 text-base font-medium transition-colors",
                      hasChildren && "pr-14",
                      active
                        ? "bg-primary/15 text-primary font-semibold"
                        : "text-foreground hover:bg-sidebar-accent active:bg-sidebar-accent/70",
                    )}
                  >
                    <div className="relative">
                      <Icon className="h-5 w-5 shrink-0" />
                      <SidebarBadge badge={b} isCollapsed={true} />
                    </div>
                    <span className="truncate flex-1">{item.label}</span>
                    {!hasChildren && <SidebarBadge badge={b} isCollapsed={false} />}
                  </Link>
                  {hasChildren && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onOpenCategory(item);
                      }}
                      aria-label={`Open ${item.label} submenu`}
                      className="absolute right-1 top-1/2 grid h-11 w-11 -translate-y-1/2 place-items-center rounded-md text-muted-foreground hover:bg-sidebar-accent hover:text-foreground active:bg-sidebar-accent/70"
                      style={{ WebkitTapHighlightColor: "transparent" }}
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}

function MobileSubmenu({
  parent, pathname, onNavigate,
}: {
  parent: NavItem;
  pathname: string;
  onNavigate: () => void;
}) {
  const kids = listedChildren(parent);
  const primary = kids.filter((c) => !c.section);
  const sections: { label: string; items: NavItem[] }[] = [];
  for (const c of kids) {
    if (!c.section) continue;
    const existing = sections.find((s) => s.label === c.section);
    if (existing) existing.items.push(c);
    else sections.push({ label: c.section, items: [c] });
  }
  const renderRow = (c: NavItem) => {
    const CIcon = c.icon;
    const active = pathname === c.to || pathname.startsWith(c.to + "/");
    return (
      <li key={c.to}>
        <Link
          to={c.to}
          onClick={onNavigate}
          className={cn(
            "flex min-h-[52px] items-center gap-3 rounded-md px-3 py-3 text-base font-medium transition-colors",
            active
              ? "bg-primary/15 text-primary font-semibold"
              : "text-foreground hover:bg-sidebar-accent active:bg-sidebar-accent/70",
          )}
        >
          <CIcon className="h-5 w-5 shrink-0" />
          <span className="truncate">{c.label}</span>
        </Link>
      </li>
    );
  };
  return (
    <div className="space-y-2">
      <div className="px-3 pb-1 pt-1 text-[10px] font-bold uppercase tracking-widest text-muted-foreground">
        {parent.label}
      </div>
      <ul className="space-y-0.5">{primary.map(renderRow)}</ul>
      {sections.map((s) => (
        <div key={s.label} className="pt-2">
          <div className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/80">
            {s.label}
          </div>
          <ul className="space-y-0.5">{s.items.map(renderRow)}</ul>
        </div>
      ))}
    </div>
  );
}