import { useEffect, useMemo, useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { isChunkLoadError, attemptChunkReload } from "@/lib/chunk-recovery";
import { reportLovableError } from "@/lib/lovable-error-reporting";
import { supabase } from "@/integrations/supabase/client";
import { clearPersistedQueryCache } from "@/lib/query-persister";
import { noteReloadReason } from "@/lib/demo-crumb";

type Props = {
  error: Error;
  reset: () => void;
};

const MAX_AUTO_RETRIES = 2;
/** Once per app session: a failing page clears the saved data and reloads fresh. */
const CACHE_RESET_KEY = "jf:route-error-cache-reset";

/**
 * Default error UI for route/loader failures. Most failures on the published
 * site are transient SSR/cold-start cancellations from the edge runtime, so we
 * auto-retry with backoff before showing the fallback UI.
 *
 * Error categories are kept strictly separate:
 * - Failed/outdated JS chunk (stale deployment) → one guarded recovery reload,
 *   then a "Refresh App" screen (the ONLY screen with a hard reload).
 * - Ordinary route/loader failure → quiet auto-retries in place, then a
 *   "Try again" screen. No hard reload is offered until retries are exhausted.
 */
export function RouterErrorFallback({ error, reset }: Props) {
  const router = useRouter();
  const retryKey = useMemo(() => {
    const route = typeof window !== "undefined" ? window.location.pathname : "unknown";
    const message = error?.message ?? String(error);
    return `jf:route-error-retries:${route}:${message.slice(0, 120)}`;
  }, [error]);
  const [retryCount, setRetryCount] = useState(() => {
    if (typeof window === "undefined") return 0;
    try { return Number(window.sessionStorage.getItem(retryKey) ?? "0") || 0; }
    catch { return 0; }
  });
  const chunkError = isChunkLoadError(error);
  /** The "Refresh App" screen is up (the one-time recovery reload was already spent). */
  const [chunkScreen, setChunkScreen] = useState(false);

  useEffect(() => {
    reportLovableError(error, {
      boundary: "router_error_fallback",
      retryCount,
    });
  }, [error, retryCount]);

  useEffect(() => {
    if (!chunkError) return;
    // Try a one-time recovery reload. If the guard is already set,
    // attemptChunkReload returns false and we fall through to the
    // "Refresh App" UI below — no infinite loop.
    if (!attemptChunkReload("router-error-boundary")) setChunkScreen(true);
  }, [chunkError]);

  useEffect(() => {
    if (chunkError) return;
    if (retryCount >= MAX_AUTO_RETRIES) return;
    // Surface the underlying error so we can see why routes fail in
    // production logs (Sentry/console). Without this the fallback UI is
    // the only signal that something went wrong.
    // eslint-disable-next-line no-console
    console.error("[router-error]", error);
    const id = window.setTimeout(() => {
      const next = retryCount + 1;
      try { window.sessionStorage.setItem(retryKey, String(next)); } catch {}
      setRetryCount(next);
      void router.invalidate().then(() => reset());
    }, 600 * (retryCount + 1));
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retryCount, chunkError, retryKey]);

  // Retries are spent and the error screen is up: record what broke (support
  // alert, deduped per user/route/message by the database) so the cause can be
  // read in Support instead of guessed. Best effort; never blocks the screen.
  const showing = !chunkError && retryCount >= MAX_AUTO_RETRIES;
  // The page still fails after the quiet retries. If a fresh browser would load
  // it, the culprit is what this device saved (an offline snapshot from an
  // older build the new screen trips over), which survives every reload. Clear
  // it and reload once per session; the guard means a real outage still lands
  // on the screen below instead of reload-looping.
  const [resetting, setResetting] = useState(false);
  useEffect(() => {
    if (!showing || typeof window === "undefined") return;
    let done = false;
    try { done = window.sessionStorage.getItem(CACHE_RESET_KEY) === "1"; } catch { done = true; }
    if (done) return;
    try { window.sessionStorage.setItem(CACHE_RESET_KEY, "1"); } catch { return; }
    setResetting(true);
    clearPersistedQueryCache();
    try { window.sessionStorage.removeItem(retryKey); } catch {}
    noteReloadReason(`page error: ${(error?.message ?? String(error)).slice(0, 120)}`);
    window.location.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showing]);
  // The "Refresh App" screen is reported too: it used to log nothing, so a
  // device stuck on it left no trace of which file failed.
  const reportable = (showing && !resetting) || chunkScreen;
  useEffect(() => {
    if (!reportable || typeof window === "undefined") return;
    const nav = window.navigator as Navigator & { standalone?: boolean };
    void (supabase as any)
      .rpc("report_page_error", {
        _route: window.location.pathname,
        _message: error?.message ?? String(error),
        _stack: error?.stack ?? null,
        _device: { ua: nav.userAgent, standalone: !!nav.standalone, w: window.innerWidth, h: window.innerHeight },
      })
      .then(() => {}, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportable]);

  if (chunkError) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center px-4">
        <div className="max-w-md text-center">
          <h2 className="text-xl font-semibold text-foreground">
            The app needs to refresh to finish updating.
          </h2>
          <p className="mt-2 text-sm text-muted-foreground">
            A new version is available. Tap below to load it.
          </p>
          <div className="mt-6 flex justify-center">
            <button
              type="button"
              onClick={() => {
                try {
                  window.sessionStorage.removeItem("jfe_chunk_reload_v1");
                } catch {}
                window.location.reload();
              }}
              className="inline-flex items-center justify-center rounded-md bg-primary px-6 py-3 text-base font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Refresh App
            </button>
          </div>
        </div>
      </div>
    );
  }


  if (retryCount < MAX_AUTO_RETRIES) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center px-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
          <p className="text-sm text-muted-foreground">
            {retryCount === 0 ? "Loading…" : "Still loading — retrying…"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="max-w-md text-center">
        <h2 className="text-xl font-semibold text-foreground">
          Something went wrong loading this page
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {error?.message
            ? "The page couldn't load. This is usually a temporary network hiccup."
            : "Please try again in a moment."}
        </p>
        {/* The message, open, for a screenshot to support; the stack trace only in
            development (it's already in the error report, `_stack`): code on screen reads
            as an unfinished app to App Review (guideline 2.1). */}
        {error?.message && (
          <details open className="mt-3 rounded-md border border-border bg-muted/30 p-2 text-left text-[11px] text-muted-foreground">
            <summary className="cursor-pointer select-none font-medium">
              Error details
            </summary>
            <pre className="mt-2 whitespace-pre-wrap break-words">
              {error.message}
              {import.meta.env.DEV && error.stack ? `\n\n${error.stack}` : ""}
            </pre>
          </details>
        )}
        <div className="mt-6 flex justify-center gap-3">
          <button
            type="button"
            onClick={() => {
              void router.invalidate().then(() => reset());
            }}
            className="inline-flex items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
          >
            Try again
          </button>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="inline-flex items-center justify-center rounded-md border border-border bg-background px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
          >
            Reload page
          </button>
        </div>
      </div>
    </div>
  );
}