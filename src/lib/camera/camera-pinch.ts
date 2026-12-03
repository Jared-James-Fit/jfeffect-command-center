/**
 * Keep the browser's page pinch out of the full-screen camera. React's delegated
 * touch listeners can be passive, so use native cancelable listeners. Do not
 * change the viewport meta tag or disable accessibility zoom elsewhere.
 */
export function containCameraPinch(root: HTMLElement): () => void {
  const doc = root.ownerDocument;
  const options = { capture: true, passive: false } as const;
  const cancelMultiTouch = (event: TouchEvent) => {
    if (event.touches.length > 1 && event.cancelable) event.preventDefault();
  };
  // WebKit may send its proprietary gesture events to the document instead of
  // the touched element. The camera is a modal; intercept only while mounted.
  const cancelGesture = (event: Event) => {
    if (event.cancelable) event.preventDefault();
  };
  root.addEventListener("touchstart", cancelMultiTouch, options);
  root.addEventListener("touchmove", cancelMultiTouch, options);
  const gestures = ["gesturestart", "gesturechange", "gestureend"];
  for (const type of gestures) doc.addEventListener(type, cancelGesture, options);
  return () => {
    root.removeEventListener("touchstart", cancelMultiTouch, options);
    root.removeEventListener("touchmove", cancelMultiTouch, options);
    for (const type of gestures) doc.removeEventListener(type, cancelGesture, options);
  };
}
