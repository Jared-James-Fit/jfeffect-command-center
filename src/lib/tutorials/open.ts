/** "Replay this tutorial" from anywhere: the tutorial gate in the portal opens it. Tiny on purpose, so any screen can import it. */
export const OPEN_TUTORIAL_EVENT = "jf:open-tutorial";
export function openTutorial(id: string) {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OPEN_TUTORIAL_EVENT, { detail: id }));
}
