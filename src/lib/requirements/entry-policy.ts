import type { MyRequirement } from "./views";

/** Do not make accepting new documents a condition for cancelling, managing privacy, or contacting support. */
export function isAgreementAccountAccess(path: string): boolean {
  return /^\/portal\/(account|support|plan|membership|purchases)(\/|$)/.test(path);
}

/** Explicit, live account gates only. Submitted forms awaiting staff review do not trap the member. */
export function dueEntryForms(items: readonly MyRequirement[]) {
  return items.filter(r => r.kind === "client" && r.source === "native_form" && r.live &&
    r.enforcement === "gate" && r.blocking && r.status === "outstanding" && !!r.sourceId);
}

/** A requirement can block only if its existing form is actually available to fill out.
 * Routine recurring check-ins and external links aren't safe account gates. */
export function accessibleEntryForms(items: readonly MyRequirement[], forms: readonly {id: string; kind: string; recurrence: string; active: boolean; archived: boolean}[]) {
  const allowed = new Set(forms.filter(f => f.kind === "native" && f.recurrence === "none" && f.active && !f.archived).map(f => f.id));
  return dueEntryForms(items).filter(r => allowed.has(r.sourceId!));
}
