/**
 * The full-screen layers a page can open (`?layer=`, `useFullScreenLayer`), kept
 * apart from the pages themselves: a route's validateSearch runs from the route
 * tree, which is in the app's first download, so importing a constant from a
 * page module there pulls the whole page (and everything it imports) into that
 * download (Dec 12 2026: the Workouts page and the admin Coaching updates board
 * were in every visitor's first load, the sign-in page included).
 */
export const WORKOUTS_LAYERS = ["month", "plan", "recovery", "preview"] as const;
export type WorkoutsLayer = (typeof WORKOUTS_LAYERS)[number];

export const AUTOPILOT_LAYER = "autopilot" as const;
