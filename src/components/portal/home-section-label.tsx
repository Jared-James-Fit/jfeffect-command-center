import type { ReactNode } from "react";
import { SectionLabel } from "@/components/ui/section-label";

/**
 * A Home section's name: the app's one section label (SectionLabel), spaced for Home's stack.
 * `data-section-label`: on a flat-sections phone page the section's divider goes above the
 * label, never through it, and the first card under it draws none (styles.css, Flat sections).
 */
export function HomeSectionLabel({ children }: { children: ReactNode }) {
  return (
    <div data-section-label>
      <SectionLabel className="mb-0 px-1 pt-1">{children}</SectionLabel>
    </div>
  );
}
