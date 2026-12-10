import { useEffect, type ReactNode } from "react";
import logoMark from "@/assets/brand/logo-256.webp";
import { SlowLoadHint } from "@/components/slow-load-hint";
import { Button } from "@/components/ui/button";
import { useShowAfter } from "@/hooks/use-load-phase";

type Props = {
  label?: string;
  onRetry?: () => void;
  recoveryAction?: ReactNode;
};

/** What the brand stands for, said on the launch screen. */
export const BRAND_PILLARS = ["Plan.", "Track.", "Connect."] as const;
export const BRAND_TAGLINE = "Making fitness accessible & simple.";

/**
 * A cold start passes through several loaders in a row (sign-in check, access
 * check, the page's code). The entrance plays once per page load so the hand
 * off between them reads as one still screen, never a restart. Only ever
 * flipped in the browser after mount, so server and hydration markup match.
 */
let introPlayed = false;

/** The launch screen: the mark, the name, what JF stands for and what the app does. */
export function FullPageLoader({ label = "Loading JF Effect", onRetry, recoveryAction }: Props) {
  const stalled = useShowAfter(true, 30_000);
  const settled = typeof window !== "undefined" && introPlayed;
  useEffect(() => {
    introPlayed = true;
  }, []);
  return (
    <div className="jf-app-loader" data-app-loader data-settled={settled || undefined}>
      <div className="jf-app-loader-mark" role="status">
        <span className="sr-only">{label}</span>
        <img src={logoMark} alt="" width={84} height={84} fetchPriority="high" draggable={false} />
        <div className="jf-app-loader-name" aria-hidden="true">
          <span className="jf-app-loader-wordmark">JF Effect</span>
          <span className="jf-app-loader-acronym">
            <b>J</b>ust <b>F</b>itness
          </span>
        </div>
        <span className="jf-app-loader-track" aria-hidden="true" />
      </div>
      <div className="jf-app-loader-help">
        {stalled ? (
          <>
            <p role="status" className="text-sm text-muted-foreground">Taking longer than usual.</p>
            <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
              <Button variant="outline" size="sm" className="min-h-11" onClick={onRetry ?? (() => window.location.reload())}>Try again</Button>
              {recoveryAction}
            </div>
          </>
        ) : <SlowLoadHint />}
      </div>
      <footer className="jf-app-loader-brand" aria-hidden="true">
        <p className="jf-app-loader-pillars">
          {BRAND_PILLARS.map((word) => <span key={word}>{word}</span>)}
        </p>
        <p className="jf-app-loader-tagline">{BRAND_TAGLINE}</p>
      </footer>
    </div>
  );
}
