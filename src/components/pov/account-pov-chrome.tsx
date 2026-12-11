import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Eye, LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";

/** Identical red, non-interactive viewport frame for every account POV. */
export function AccountPovFrame() {
  return (
    <div
      aria-hidden
      data-pov-frame
      className="pointer-events-none fixed inset-0 z-[70] rounded-[inherit]"
      style={{
        boxShadow:
          "inset 0 0 0 3px var(--destructive), inset 0 0 28px 2px color-mix(in oklab, var(--destructive) 22%, transparent)",
      }}
    />
  );
}

const useIsomorphicLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Shared mobile and desktop POV chrome. Mount before the regular AppShell,
 * not inside the scrolling page, so its fixed header (and Crew's own header)
 * always starts under the banner. The notch is included exactly once.
 * This is presentation only: the caller owns authorization and exit.
 */
export function AccountPovBanner({
  name,
  status,
  mode = "view",
  onExit,
  children,
}: {
  name: string;
  status: string;
  mode?: "view" | "edit";
  onExit: () => void;
  children?: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useIsomorphicLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const set = () => root.style.setProperty("--pov-banner-h", `${el.getBoundingClientRect().height}px`);
    set();
    root.setAttribute("data-pov-banner-on", "");
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(set) : null;
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.removeAttribute("data-pov-banner-on");
      root.style.removeProperty("--pov-banner-h");
    };
  }, []);

  return (
    <div
      ref={ref}
      data-pov-banner
      data-pov-mode={mode}
      className="sticky top-0 z-50 w-full border-b border-destructive/40 bg-destructive/10 text-foreground backdrop-blur"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <div className="flex min-h-11 items-center gap-2 px-3 py-1.5 text-sm sm:px-4">
        <Eye className="h-4 w-4 shrink-0 text-destructive" aria-hidden />
        <div className="min-w-0 flex-1 leading-tight">
          <div className="truncate font-semibold" title={name}>Viewing {name}</div>
          <div className="truncate text-[11px] font-medium text-destructive" data-pov-status>
            {status}
          </div>
        </div>
        {children}
        <Button size="sm" className="h-9 shrink-0 gap-1 px-3 text-xs" onClick={onExit} aria-label="Exit and go back to admin" data-pov-exit>
          <LogOut className="h-3.5 w-3.5" aria-hidden />
          <span className="sm:hidden">Exit</span>
          <span className="hidden sm:inline">Back to admin</span>
        </Button>
      </div>
    </div>
  );
}
