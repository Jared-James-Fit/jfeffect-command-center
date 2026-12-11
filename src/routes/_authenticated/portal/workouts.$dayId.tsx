import { createFileRoute } from "@tanstack/react-router";
import { preloadPortalWorkoutDay } from "@/components/workout-day/load-portal-workout-day";

export const Route = createFileRoute("/_authenticated/portal/workouts/$dayId")({
  // Preload the logger with the route even though the portal owns its mount.
  loader: async () => { await preloadPortalWorkoutDay(); },
  validateSearch: (s: Record<string, unknown>): { readonly?: 1; edit?: 1; review?: 1; recap?: 1; instance?: string; focus?: string } => ({
    readonly: s.readonly === 1 || s.readonly === "1" || s.readonly === true ? 1 : undefined,
    // Coach- or client-initiated "open in edit mode" — auto-unlocks past workouts
    // and auto-opens the feedback sheet when the user wants to edit a review.
    edit: s.edit === 1 || s.edit === "1" || s.edit === true ? 1 : undefined,
    review: s.review === 1 || s.review === "1" || s.review === true ? 1 : undefined,
    recap: s.recap === 1 || s.recap === "1" || s.recap === true ? 1 : undefined,
    // Slice 2b: pl_scheduled_workouts.id of the specific calendar
    // instance this URL is opening. When present, the client adapter
    // scopes completion reads/writes by scheduled_workout_id so two
    // instances of the same source day keep independent state.
    instance: typeof s.instance === "string" && s.instance.length > 0 ? s.instance : undefined,
    // Exercise row to scroll to on open (exercise-note notifications).
    focus: typeof s.focus === "string" && s.focus.length > 0 ? s.focus : undefined,
  }),
});
