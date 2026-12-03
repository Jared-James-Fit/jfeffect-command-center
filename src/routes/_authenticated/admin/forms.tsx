import { createFileRoute } from "@tanstack/react-router";
import { DEFAULT_TAB, LEGACY_SUB, LEGACY_TAB_ALIAS, LAST_TAB_KEY, isRequirementView, isTab, type RequirementView, type TabKey } from "@/route-pages/_authenticated/admin/forms-tabs";
import { FormsWorkspacePage } from "@/route-pages/_authenticated/admin/forms";

// Requests open on one form (the inbox's Weekly / Nutrition strip); Submissions
// open on one kind (Coaching Hub's old Progress tab lands on progress).
const KINDS = ["weekly_checkin", "nutrition_update", "form", "progress"] as const;
type Kind = (typeof KINDS)[number];
// Agreements opens on one view (`view`): people, the requirements or the documents.
type FormsSearch = { tab: TabKey; sub?: string; kind?: Kind; status?: "to_review"; view?: RequirementView };

export const Route = createFileRoute("/_authenticated/admin/forms")({
  validateSearch: (raw: Record<string, unknown>): FormsSearch => {
    const t = raw?.tab;
    let sub = typeof raw?.sub === "string" ? (raw.sub as string) : undefined;
    // Requests tracker opened on one form (the inbox's Weekly / Nutrition strip).
    const kind = KINDS.includes(raw?.kind as Kind) ? (raw.kind as Kind) : undefined;
    // Submissions opened on "To review" (the dashboard's Check-ins to review → All).
    if (t === "submissions" && raw?.status === "to_review") return { tab: "submissions", kind, status: "to_review" };
    // The old Submissions → "Fillout only" is the Fillout inbox now.
    if (t === "submissions" && sub === "fillout") return { tab: "fillout" };
    if (typeof t === "string" && LEGACY_TAB_ALIAS[t]) {
      return { tab: LEGACY_TAB_ALIAS[t], sub: LEGACY_SUB[t] ?? sub, kind };
    }
    const view = raw?.view;
    if (t === "requirements") return { tab: t, view: isRequirementView(view) ? view : undefined };
    if (isTab(t)) return { tab: t, sub, kind };
    // URL takes priority; only consult localStorage when search is missing.
    if (typeof t === "undefined" && typeof window !== "undefined") {
      try {
        const stored = window.localStorage.getItem(LAST_TAB_KEY);
        if (stored && LEGACY_TAB_ALIAS[stored]) return { tab: LEGACY_TAB_ALIAS[stored], sub: LEGACY_SUB[stored] ?? sub, kind };
        if (isTab(stored)) return { tab: stored, sub, kind };
      } catch {}
    }
    return { tab: DEFAULT_TAB, sub, kind };
  },
  component: FormsWorkspacePage,
});
