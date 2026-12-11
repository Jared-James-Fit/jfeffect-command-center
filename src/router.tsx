import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { routeTree } from "./routeTree.gen";
import { RouterErrorFallback } from "./components/router-error-fallback";
import { portalTabScrollKey } from "./lib/portal-tab-scroll";
import { RoutePending } from "./components/route-pending";
import { queryRetryDelay, shouldRetryQuery } from "./lib/loading/load-state";

import { DIRECTORY_CACHE_MS, DIRECTORY_QUERY_PREFIXES } from "@/lib/directory-query";
export const getRouter = () => {
  // Sensible defaults so the same data doesn't get refetched on every mount,
  // tab focus, or remount during a single client/member session. Individual
  // queries can still opt in to fresher behaviour by overriding staleTime.
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 2 * 60_000,       // treat data as fresh for 2min
        gcTime: 10 * 60_000,         // keep cached data for 10min after unmount
        // Refetch stale data (older than staleTime) when the app comes back to
        // the foreground. Without this an installed iPhone PWA keeps showing
        // whatever it loaded before it was backgrounded, so changes made on
        // desktop never appear until a hard reload.
        refetchOnWindowFocus: true,
        refetchOnReconnect: "always",
        // Retry only what can get better (lib/loading/load-state.ts): no access,
        // gone or a bad request shows at once; a dropped connection, a timeout
        // or a server hiccup gets two more tries with a 1 s / 2 s backoff (gym
        // wifi); anything else one, as before.
        retry: shouldRetryQuery,
        retryDelay: (attempt) => queryRetryDelay(attempt),
      },
    },
  });

  // The Clients and Members lists keep their last answer for the next open (it paints at once,
  // then refreshes), so their saved copy must outlive the 10-minute default.
  for (const prefix of DIRECTORY_QUERY_PREFIXES) queryClient.setQueryDefaults([prefix], { gcTime: DIRECTORY_CACHE_MS });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    getScrollRestorationKey: portalTabScrollKey,
    // Preload the next route's code + loader data the moment a user
    // hovers or touch-starts a link. This is the single biggest win for
    // "toggling between pages feels slow" — by the time they actually
    // tap, the data is usually already in cache.
    defaultPreload: "intent",
    defaultPreloadDelay: 50,
    defaultPreloadStaleTime: 0,
    // Keep the previous page on screen briefly while the next one
    // resolves, instead of flashing a blank/skeleton frame. Anything
    // slower than 400ms still shows the route's pendingComponent.
    defaultPendingMs: 400,
    defaultPendingMinMs: 200,
    // Every route gets its own pending boundary, so a slow page waits inside
    // the shell (skeleton) instead of throwing up to the signed-in layout's
    // boundary and swapping the whole app for the full-screen splash.
    defaultPendingComponent: RoutePending,
    defaultErrorComponent: RouterErrorFallback as unknown as import("@tanstack/react-router").ErrorRouteComponent,
  });

  return router;
};
