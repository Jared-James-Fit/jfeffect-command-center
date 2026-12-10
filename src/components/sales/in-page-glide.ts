import { useCallback, type MouseEvent } from "react";
import { useRouter } from "@tanstack/react-router";
import { glidePlan, inPageTarget } from "@/lib/public-nav";

/**
 * In-page links on the public pages glide to their section instead of
 * snapping there (glidePlan: near is one glide, far is a jump to a screen
 * short and a glide the rest, reduced motion a jump). The section's own
 * scroll-margin keeps it clear of the fixed header. One handler on the page's
 * frame (SalesPageShell) catches every `#section` link, plain or the
 * router's, before the link itself runs; a link to another page is left to
 * the router. The address gets the #section (replaced, so Back leaves the
 * page instead of retracing jumps).
 */
export function useInPageGlide() {
  const router = useRouter();
  return useCallback(
    (e: MouseEvent<HTMLElement>) => {
      if (typeof window === "undefined" || e.defaultPrevented) return;
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || (link.target && link.target !== "_self") || link.hasAttribute("download")) return;
      const id = inPageTarget(link.getAttribute("href") ?? "", window.location);
      if (!id) return;
      const section = document.getElementById(id);
      if (!section) return;
      e.preventDefault();
      void router.navigate({
        to: ".",
        search: true,
        hash: id,
        replace: true,
        resetScroll: false,
        hashScrollIntoView: false,
      } as never);
      // from the phone menu: wait for it to let go of the page's scroll first
      if (link.closest("[data-public-menu]")) afterScrollUnlock(() => glideTo(section));
      else glideTo(section);
    },
    [router],
  );
}

export function glideTo(section: HTMLElement) {
  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
  const margin = parseFloat(getComputedStyle(section).scrollMarginTop) || 0;
  const to = Math.max(0, section.getBoundingClientRect().top + window.scrollY - margin);
  const plan = glidePlan(window.scrollY, to, window.innerHeight || 800, reduced);
  if (plan.jumpTo != null) window.scrollTo({ top: plan.jumpTo, left: 0, behavior: "auto" });
  window.scrollTo({ top: to, left: 0, behavior: plan.smooth ? "smooth" : "auto" });
}

/** Runs once an open dialog has released the page's scroll (or after half a second). */
function afterScrollUnlock(run: () => void) {
  const start = performance.now();
  const check = () => {
    const locked = document.body.hasAttribute("data-scroll-locked");
    if (!locked || performance.now() - start > 500) run();
    else window.requestAnimationFrame(check);
  };
  window.requestAnimationFrame(check);
}
