/**
 * The Forms dashboard's view (grid of previews, or the compact list), kept on
 * this device. Pure apart from localStorage, which may be missing (private mode).
 */
export type FormsView = "grid" | "list";
export const FORMS_VIEW_KEY = "jf-forms-view-v1";
/** "Recent" = sent, answered or edited in the last two weeks. */
export const RECENT_DAYS = 14;

export function parseFormsView(raw: string | null | undefined): FormsView {
  return raw === "list" ? "list" : "grid";
}

export function readFormsView(): FormsView {
  if (typeof window === "undefined") return "grid";
  try {
    return parseFormsView(window.localStorage.getItem(FORMS_VIEW_KEY));
  } catch {
    return "grid";
  }
}

export function saveFormsView(v: FormsView) {
  try {
    window.localStorage.setItem(FORMS_VIEW_KEY, v);
  } catch {
    /* private mode: it's the default next time */
  }
}
