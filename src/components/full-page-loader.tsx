import type { ReactNode } from "react";
import logoMark from "@/assets/brand/logo-256.webp";
import { SlowLoadHint } from "@/components/slow-load-hint";
import { Button } from "@/components/ui/button";
import { useShowAfter } from "@/hooks/use-load-phase";

type Props = {
  label?: string;
  onRetry?: () => void;
  recoveryAction?: ReactNode;
};

/** The launch mark stays centered as the app moves between session and access checks. */
export function FullPageLoader({ label = "Loading JF Effect", onRetry, recoveryAction }: Props) {
  const stalled = useShowAfter(true, 30_000);
  return (
    <div className="jf-app-loader" data-app-loader>
      <div className="jf-app-loader-mark" role="status">
        <span className="sr-only">{label}</span>
        <img src={logoMark} alt="" width={84} height={84} fetchPriority="high" draggable={false} />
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
    </div>
  );
}
