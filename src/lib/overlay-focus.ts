/**
 * Where focus lands when a sheet or dialog opens.
 *
 * Radix focuses the first focusable element, which is almost always a Back /
 * close button. iOS Safari paints a focus ring on that programmatic focus, so
 * every sheet opened by a tap showed a ring around Back. Focus the sheet
 * itself instead: still inside the dialog for screen readers and keyboards
 * (Tab reaches Back next). A sheet that opens on a field (search, amount)
 * keeps that field's autofocus.
 */
const FOCUSABLE =
  'button:not([disabled]), a[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusOverlayOnOpen(e: Event, userHandler?: (e: Event) => void) {
  userHandler?.(e);
  if (e.defaultPrevented) return;
  const container = e.target as HTMLElement | null;
  if (!container || typeof container.querySelector !== "function") return;
  const first = container.querySelector<HTMLElement>(FOCUSABLE);
  // The dialog's default dismiss action used to follow the content. Keep
  // autofocus on a leading field even when that action sits in the header.
  if (first?.hasAttribute?.("data-dialog-dismiss")) {
    const selector = FOCUSABLE.replace("button:not([disabled])", "button:not([disabled], [data-dialog-dismiss])");
    const next = container.querySelector<HTMLElement>(selector);
    e.preventDefault();
    if (next && /^(INPUT|TEXTAREA|SELECT)$/.test(next.tagName)) next.focus({ preventScroll: true });
    else container.focus({ preventScroll: true });
    return;
  }
  if (first && /^(INPUT|TEXTAREA|SELECT)$/.test(first.tagName)) return;
  e.preventDefault();
  container.focus({ preventScroll: true });
}

/**
 * A tap on a toast (its Undo) is never a tap outside the sheet or dialog
 * that's open: without this, undoing something from inside a sheet closed
 * the sheet (or asked to discard it) in the same tap.
 */
export function keepOpenForToasts<E extends { target: EventTarget | null; preventDefault: () => void }>(e: E, next?: (e: E) => void): void {
  const t = e.target as Element | null;
  if (t && typeof t.closest === "function" && t.closest("[data-sonner-toaster]")) {
    e.preventDefault();
    return;
  }
  next?.(e);
}
