import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { THEME_BOOT_SCRIPT, THEME_COLOR, THEME_COLOR_SCRIPT, useResolvedTheme, useThemeSync } from "@/lib/theme";
import { IOS_WEB_APP_BOOT_SCRIPT } from "@/lib/ios-edge";
import { installShakeUndoGuard } from "@/lib/shake-undo-guard";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import {
  createQueryPersister,
  QUERY_PERSIST_BUSTER,
  QUERY_PERSIST_MAX_AGE,
  shouldPersistQuery,
} from "@/lib/query-persister";
import { Toaster } from "@/components/ui/sonner";
import { PortraitLock } from "@/components/portrait-only";
import { AppPulse } from "@/components/app-pulse";
import { PHONE_BOOT_SCRIPT } from "@/lib/portrait-only";
import { LAUNCH_BOOT_SCRIPT } from "@/lib/landing-launch";
import { NATIVE_SHELL_BOOT_SCRIPT, setShellStaff, shellRedirect } from "@/lib/native-purchases";
import { AuthProvider, useAuth } from "@/lib/auth";
import { getCoachPovBoot } from "@/lib/pov/coach-pov-browser";
import { saveLastRoute } from "@/lib/route-persistence";
import { ClientImpersonationProvider } from "@/lib/client-impersonation";
import { ProgressDrawer } from "@/components/progress-drawer";
import { GlobalHighlight } from "@/components/global-highlight";
import { MediaViewerProvider, MediaViewerRoot } from "@/components/media-viewer";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  redirect,
  useRouter,
  useLocation,
  HeadContent,
  Scripts,
} from "@tanstack/react-router";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { supabase } from "../integrations/supabase/client";

import appCss from "../styles.css?url";
import { reportLovableError } from "../lib/lovable-error-reporting";
// Side-effect import: registers the global beforeinstallprompt listener early
// so the install prompt can be captured before the user reaches /install.
import "@/hooks/use-pwa-install";
import { registerServiceWorker } from "@/lib/pwa/register-sw";
import { initNativeShell, syncNativeChrome } from "@/platform/native-init";
import { initChunkRecovery } from "@/lib/chunk-recovery";
import { useAppFreshness } from "@/hooks/use-app-freshness";
import { RUNNING_BUILD } from "@/lib/app-freshness";
import { OnlineOfflineBanner } from "@/components/pwa/online-offline-banner";
// Side-effect import: registers durable-queue handlers for cross-feature
// offline writes (bodyweight, water, …) so pending items can drain at boot.
import "@/lib/offline/data-handlers";
import "@/lib/offline/workout-completion-sync";
import { DEFAULT_SHARE_DESCRIPTION, SITE_NAME, shareImageMeta, shareMeta } from "@/lib/share-meta";
// The HTML5 drag-and-drop polyfill for touch screens is loaded only by the one
// screen that drags natively (the program template editor, useDragDropTouch),
// never here: its document-wide touch listeners made every touch in the app
// wait on the main thread (Nov 23 2026).

function NotFoundComponent() {
  // counted for the admin's Analytics (Technical → pages not found); the path only, ids taken out
  useEffect(() => {
    void import("@/lib/app-pulse/telemetry").then((m) => m.recordNotFound()).catch(() => null);
  }, []);
  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4">
      <div className="max-w-md text-center">
        <h1 className="text-7xl font-bold text-foreground">404</h1>
        <h2 className="mt-4 text-xl font-semibold text-foreground">Page not found</h2>
        <p className="mt-2 text-sm text-muted-foreground">
          The page you're looking for doesn't exist or has been moved.
        </p>
        <div className="mt-6">
          <Link
            to="/"
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Go home
          </Link>
        </div>
      </div>
    </div>
  );
}

function ErrorComponent({ error, reset }: { error: Error; reset: () => void }) {
  console.error(error);
  const router = useRouter();
  const [role, setRole] = useState<string | null>(null);
  const [userId, setUserId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (cancelled) return;
        const uid = session?.user?.id ?? null;
        setUserId(uid);
        if (!uid) return;
        const { data: roleRows } = await supabase
          .from("user_roles")
          .select("role")
          .eq("user_id", uid);
        if (cancelled) return;
        const roles = (roleRows ?? []).map((r: any) => r.role as string);
        setRole(
          roles.includes("admin") ? "admin"
          : roles.includes("coach") ? "coach"
          : roles.includes("client") ? "client"
          : null,
        );
      } catch {
        // ignore — diagnostic role is best-effort
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const isStaff = role === "admin" || role === "coach";
  const errorId = useMemo(
    () => `err_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
    [error],
  );
  const pathname = typeof window !== "undefined" ? window.location.pathname : "";
  const search = typeof window !== "undefined" ? window.location.search : "";
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    reportLovableError(error, {
      boundary: "tanstack_root_error_component",
      errorId,
      route: pathname + search,
      role,
      userId,
    });
    // eslint-disable-next-line no-console
    console.error("[ErrorBoundary]", {
      errorId,
      route: pathname + search,
      role,
      userId,
      message: error?.message,
      stack: error?.stack,
    });
  }, [error, errorId, pathname, search, role, userId]);

  const diagnostics = [
    `Error ID: ${errorId}`,
    `When: ${new Date().toISOString()}`,
    `Route: ${pathname}${search}`,
    `Role: ${role ?? "anonymous"}`,
    `User: ${userId ?? "—"}`,
    `Message: ${error?.message ?? String(error)}`,
    `UserAgent: ${typeof navigator !== "undefined" ? navigator.userAgent : "—"}`,
    "",
    "Stack:",
    error?.stack ?? "(no stack)",
  ].join("\n");

  async function copyDiagnostics() {
    try {
      await navigator.clipboard.writeText(diagnostics);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // fallback
      const ta = document.createElement("textarea");
      ta.value = diagnostics;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch {}
      ta.remove();
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-xl">
        <div className="text-center">
          <h1 className="text-xl font-semibold tracking-tight text-foreground">
            This page didn't load
          </h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {isStaff
              ? "Something crashed. Diagnostics below — copy them if you need to share with support."
              : "Something went wrong on our end. You can try again or head back home."}
          </p>
          {isStaff && (
            <p className="mt-1 text-xs text-muted-foreground">
              Error ID: <span className="font-mono">{errorId}</span>
            </p>
          )}
        </div>

        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <button
            onClick={() => { router.invalidate(); reset(); }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <button
            onClick={() => { if (typeof window !== "undefined") window.history.back(); }}
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go back
          </button>
          <a
            href={isStaff ? "/admin" : "/portal"}
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Dashboard
          </a>
          <a
            href="/"
            className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-accent"
          >
            Go home
          </a>
        </div>

        {isStaff && (
          <div className="mt-6 rounded-md border border-border bg-card p-3 text-left">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                Admin diagnostics
              </div>
              <button
                onClick={copyDiagnostics}
                className="inline-flex items-center justify-center rounded-md border border-input bg-background px-2 py-1 text-xs font-medium text-foreground hover:bg-accent"
              >
                {copied ? "Copied!" : "Copy details"}
              </button>
            </div>
            <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded bg-muted/40 p-3 text-[11px] leading-snug text-foreground">
{diagnostics}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  // The iPhone app never opens a sales, pricing, checkout or billing page (native-purchases.ts);
  // on the web and on the server this does nothing.
  beforeLoad: ({ location }) => {
    const to = shellRedirect(location.pathname);
    if (to) throw redirect({ to: "/", replace: true });
    // the root adds nothing to the route context
    return undefined as never;
  },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "jf-build", content: RUNNING_BUILD },
      { name: "jf-release-revision", content: typeof __APP_RELEASE_REVISION__ === "undefined" ? "unknown" : __APP_RELEASE_REVISION__ },
      { name: "jf-release-source", content: typeof __JF_RELEASE_SOURCE__ === "undefined" ? undefined : __JF_RELEASE_SOURCE__ ?? undefined },
      { title: "JF Effect" },
      { name: "description", content: DEFAULT_SHARE_DESCRIPTION },
      { name: "author", content: "Jared James Fit | JF Effect" },
      // the page's own colour (THEME_COLOR); THEME_COLOR_SCRIPT sets the dark one before the first frame
      { name: "theme-color", content: THEME_COLOR.dark },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-title", content: "JF Effect" },
      // solid: the home-screen app starts right under the clock, with nothing under the status bar for iOS to blur (ios-edge.ts)
      { name: "apple-mobile-web-app-status-bar-style", content: "default" },
      // A sent link's card (iMessage, texts, Instagram…): "JF Effect" and the
      // logo unless the page says more (share-meta.ts). No og:url here: each
      // page names its own, or a share would point at the home page.
      ...shareMeta({ title: SITE_NAME }),
      ...shareImageMeta(),
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: SITE_NAME },
      { property: "og:locale", content: "en_CA" },
    ],
    links: [
      { rel: "manifest", href: "/manifest.json" },
      // Safari keeps tab and Home Screen icons separately. Both use the same red mark.
      { rel: "apple-touch-icon", sizes: "180x180", href: "/favicon-jf-red.png" },
      { rel: "icon", type: "image/x-icon", sizes: "16x16 32x32 48x48", href: "/favicon-jf-red.ico" },
      { rel: "icon", type: "image/png", sizes: "180x180", href: "/favicon-jf-red.png" },
      { rel: "mask-icon", color: "#a31a19", href: "/safari-pinned-tab.svg" },
      {
        rel: "stylesheet",
        href: appCss,
      },
    ],
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "Organization",
          "@id": "https://jfeffect.com/#organization",
          name: "JF Effect",
          alternateName: "Jared James Fit",
          description: "The training app built by Team Canada powerlifter Jared McIntyre, and his 1:1 online coaching for strength, muscle, fat loss and powerlifting.",
          url: "https://jfeffect.com",
          logo: "https://jfeffect.com/logo.png",
          image: "https://jfeffect.com/logo.png",
          email: "hello@jfeffect.com",
          founder: { "@type": "Person", name: "Jared McIntyre", jobTitle: "Online coach and powerlifter", url: "https://jfeffect.com/about" },
          sameAs: ["https://jaredjamesfit.com", "https://www.instagram.com/jaredmcintyre_/", "https://www.youtube.com/@jared.mcintyre"],
          areaServed: "Worldwide",
        }),
      },
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "WebSite",
          name: "JF Effect",
          url: "https://jfeffect.com",
        }),
      },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent as unknown as import("@tanstack/react-router").ErrorRouteComponent,
});

/**
 * Keeps the light/dark theme in step with the current page, and remembers the
 * signed-in person's screen so a launch mid-workout goes back to that workout
 * (route-persistence.ts). Renders nothing.
 */
function RouteTracker() {
  const { user, loading } = useAuth();
  const location = useLocation();
  useThemeSync(location.pathname);
  useEffect(() => {
    if (loading || !user?.id || getCoachPovBoot()) return;
    saveLastRoute(user.id, location.pathname, location.searchStr ?? "");
  }, [user?.id, loading, location.pathname, location.searchStr]);
  return null;
}

/**
 * The iPhone app's purchase guard, after hydration (native-purchases.ts): staff keep
 * their payment tools, and a blocked page the server rendered (a cold open) goes to "/".
 * Renders nothing.
 */
function ShellPurchaseGuard() {
  const { accountRole, loading } = useAuth();
  const location = useLocation();
  const router = useRouter();
  useEffect(() => {
    if (!loading) setShellStaff(accountRole);
  }, [accountRole, loading]);
  useEffect(() => {
    const to = shellRedirect(location.pathname);
    if (to) void router.navigate({ to: "/", replace: true });
  }, [location.pathname, router]);
  return null;
}

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Applies the saved light/dark preference before first paint. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        {/* The iPhone home-screen app: top bars start below iOS's own blur (ios-edge.ts). */}
        <script dangerouslySetInnerHTML={{ __html: IOS_WEB_APP_BOOT_SCRIPT }} />
        {/* A phone keeps the phone layout in every orientation (data-phone, portrait-only.ts). */}
        <script dangerouslySetInnerHTML={{ __html: PHONE_BOOT_SCRIPT }} />
        {/* "/": the app launch for anyone signed in or in the installed app, the landing page for everyone else (landing-launch.ts). */}
        <script dangerouslySetInnerHTML={{ __html: LAUNCH_BOOT_SCRIPT }} />
        {/* The iPhone app: <html data-native-shell> (hides data-web-only), and no blocked page opened cold (native-purchases.ts). */}
        <script dangerouslySetInnerHTML={{ __html: NATIVE_SHELL_BOOT_SCRIPT }} />
        <HeadContent />
        {/* The status bar takes the theme's colour from the first frame (the tags above exist now). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_COLOR_SCRIPT }} />
      </head>
      <body>
        {/* iOS 26 blurs whatever web content sits under the status bar (its
            scroll edge effect) unless a fixed, full-width element with an
            opaque colour is at the top edge, and it decides from the first
            frame. This strip is that element on every screen, splash included:
            invisible (styles.css .ios-status-band), only its colour is read. */}
        <div className="ios-status-band" aria-hidden="true" />
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  // Toasts and the native status bar follow the theme actually painted on this page (System included).
  const paintedTheme = useResolvedTheme(useLocation().pathname);
  const toastTheme = paintedTheme;
  useEffect(() => {
    void syncNativeChrome(paintedTheme);
  }, [paintedTheme]);
  // Reopening the app picks up a newly published version quietly, never with a prompt (app-freshness.ts).
  useAppFreshness();

  useEffect(() => {
    // Dev-only: app shell is mounted and visible.
    void import("@/lib/perf-timing").then((m) => m.logPerf("app shell visible"));
    // Install one-time recovery for failed/outdated chunk loads (post-deploy).
    initChunkRecovery();
    registerServiceWorker();
    void initNativeShell();
    // Stop iOS "Undo Typing" prompts when the phone gets jolted mid-workout.
    return installShakeUndoGuard();
  }, []);

  // Build the localStorage persister once on the client. On the server we
  // fall back to the plain QueryClientProvider so SSR never touches window.
  const persister = useMemo(() => createQueryPersister(), []);

  const inner = (
    <AuthProvider>
      <ClientImpersonationProvider>
          <MediaViewerProvider>
            {/* Required: nested routes render here. Removing <Outlet /> breaks all child routes. */}
            <Outlet />
            <RouteTracker />
            <ShellPurchaseGuard />
            {!getCoachPovBoot() && <AppPulse />}
            <Toaster theme={toastTheme} />
            <ProgressDrawer />
            <GlobalHighlight />
            <OnlineOfflineBanner />
            {/* Single global media viewer — portalled above every overlay. */}
            <MediaViewerRoot />
            {/* Holds a phone upright where the platform allows; elsewhere it turns and keeps the phone layout (portrait-only.ts) */}
            <PortraitLock />
          </MediaViewerProvider>
      </ClientImpersonationProvider>
    </AuthProvider>
  );

  if (persister) {
    return (
      <PersistQueryClientProvider
        client={queryClient}
        persistOptions={{
          persister,
          maxAge: QUERY_PERSIST_MAX_AGE,
          buster: QUERY_PERSIST_BUSTER,
          dehydrateOptions: {
            shouldDehydrateQuery: shouldPersistQuery,
          },
        }}
      >
        {inner}
      </PersistQueryClientProvider>
    );
  }

  return (
    <QueryClientProvider client={queryClient}>{inner}</QueryClientProvider>
  );
}

