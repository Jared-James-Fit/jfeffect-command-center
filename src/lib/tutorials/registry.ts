/**
 * Tutorials: short, skippable first-use guidance, only for what the person has
 * (Nov 25 2026). Each one opens by itself once, the first time its screen is
 * opened, and never again on any device once it's finished or skipped (stored
 * server-side in feature_announcement_views as `tutorial:<id>`, and
 * `tutorial:<id>:done` when finished). Account → Help & Tutorials replays any
 * of them. Main screens also expose contextual Help. Pure and tested
 * (tutorials.test.ts); the words match the support knowledge base.
 *
 * The workout logger's own tutorial is "Fastest way to log" (`QuickLogTips`),
 * which the workout opens once per account itself (workout_view_prefs); the
 * hub replays it, it isn't repeated here.
 */
export type TutorialTier = "self_serve" | "coaching";
export type TutorialStep = { title: string; body: string };
export type Tutorial = {
  id: string;
  title: string;
  /** The screen whose first visit opens it (exact path or its sub-pages); none = replay only. */
  route?: string;
  /** Who has the feature; absent = everyone. */
  tiers?: TutorialTier[];
  steps: (tier: TutorialTier) => TutorialStep[];
  /** Opened by its own screen (the logger's), so the gate never opens it. */
  ownTrigger?: boolean;
};

export const TUTORIALS: Tutorial[] = [
  {
    id: "logger",
    title: "Fastest way to log a workout",
    ownTrigger: true,
    steps: () => [],
  },
  {
    id: "workouts",
    title: "Workouts & recovery",
    route: "/portal/workouts",
    steps: () => [
      { title: "Find today's workout", body: "Open the scheduled session from the week. Log the sets you actually perform and complete the workout review." },
      { title: "Read the 3D body", body: "Open Recovery & Performance or Training analytics. Drag to turn, pinch to zoom and tap a muscle for estimated fatigue, recent sets and today's training. Striped marks are symptoms you reported, not estimated fatigue." },
      { title: "Report pain or symptoms", body: "Tap Report symptom. Choose the affected spot or describe it, add the severity and save. You can update an existing report as it changes." },
      { title: "Log other activity", body: "Use Log activity to record activity outside your plan, even on rest days. Review the details and date before saving." },
    ],
  },
  {
    id: "analytics",
    title: "Training analytics",
    route: "/portal/workouts/analytics",
    steps: () => [
      { title: "Choose a time frame", body: "Use the date or program block filter to compare the same period across metrics." },
      { title: "Read your training trends", body: "Use the overview and records to review completed training and personal bests. One bad day is not a trend." },
      { title: "Check recovery", body: "Where available, open the body or recovery details to see what contributed to the estimate and which symptoms were reported." },
    ],
  },
  {
    id: "cardio",
    title: "Cardio",
    route: "/portal/cardio",
    steps: () => [
      { title: "Review your targets", body: "Check the assigned frequency, duration or intensity before starting." },
      { title: "Log what you did", body: "Record the actual session details and review them before saving." },
      { title: "Track consistency", body: "Use your logged sessions to compare adherence with your target." },
    ],
  },
  {
    id: "checkins",
    title: "Weekly check-ins",
    route: "/portal/check-ins",
    tiers: ["coaching"],
    steps: () => [
      { title: "Open your assigned check-in", body: "Choose the current form and review the reporting period." },
      { title: "Give useful feedback", body: "Record what happened, what you struggled with and anything your coach should know." },
      { title: "Submit and follow up", body: "Submit when complete. Check your coach's messages for feedback." },
    ],
  },
  {
    id: "goals",
    title: "Goals & setup",
    route: "/portal/goals-setup",
    tiers: ["coaching"],
    steps: () => [
      { title: "Set your goal", body: "Review your goal, training experience and available training days." },
      { title: "Keep details current", body: "Update your setup if your schedule, equipment or circumstances change." },
      { title: "Tell your coach", body: "Discuss important goal or schedule changes with your coach before adjusting the plan." },
    ],
  },
  {
    id: "competition",
    title: "Competition preparation",
    route: "/portal/competition",
    steps: () => [
      { title: "Review your meet", body: "Confirm the meet details, date and any preparation requirements." },
      { title: "Open the game plan", body: "If your coach has shared one, review attempts, warm-ups and the itinerary." },
      { title: "Check off the essentials", body: "Review the checklist and confirm any outstanding items with your handler." },
    ],
  },
  {
    id: "account",
    title: "Account settings",
    route: "/portal/account",
    steps: () => [
      { title: "Make the app yours", body: "Review your profile, preferred units, training days and appearance." },
      { title: "Review your access", body: "Use the available account or membership controls for your plan and settings." },
      { title: "Find help anytime", body: "Open Help & Tutorials to replay instructions or find support." },
    ],
  },
  {
    id: "exercises",
    title: "Exercise library",
    route: "/portal/exercises",
    steps: () => [
      { title: "Find an exercise", body: "Search by exercise name and open a matching entry." },
      { title: "Review the details", body: "Check the movement, instructions and available demonstration before training." },
      { title: "Use the right variation", body: "Follow the variation assigned in your plan; ask your coach before changing it if you are coached." },
    ],
  },
  {
    id: "membership",
    title: "Membership",
    route: "/portal/membership",
    tiers: ["self_serve"],
    steps: () => [
      { title: "Review your plan", body: "Check your current membership and access." },
      { title: "Manage your plan", body: "Use the available membership controls to review changes and billing dates before confirming." },
      { title: "Need help?", body: "Contact JF Effect Support if your access or billing doesn't look right." },
    ],
  },
  {
    id: "messages",
    title: "Messages and JF Effect Support",
    route: "/portal/messages",
    steps: (tier) => [
      ...(tier === "coaching"
        ? [{ title: "Your coach is first", body: "Your coach's chat is pinned at the top: training, nutrition, check-ins and forms all happen there." }]
        : []),
      { title: "JF Effect Support", body: "Questions about the app or your account go to JF Effect Support. Cleo, JF Effect's assistant, answers first; \"Talk to a person\" reaches the team any time." },
      { title: "Message the crew", body: "Tap the pencil to message another member or start a group. Hold a chat to pin, mute or delete it." },
    ],
  },
  {
    id: "programs",
    title: "Choosing a program",
    route: "/portal/programs",
    tiers: ["self_serve"],
    steps: () => [
      { title: "Pick a plan", body: "Programs has the JF Effect plans, the crew's programs and your own. Open one to see what it is." },
      { title: "Start it", body: "Starting a plan puts its workouts on your calendar on your training days." },
      { title: "Change any time", body: "Switch or end a program from the same page. Everything you've logged stays." },
    ],
  },
  {
    id: "nutrition",
    title: "Nutrition and the food log",
    route: "/portal/nutrition-targets",
    steps: (tier) => [
      { title: "Your targets", body: tier === "coaching" ? "Your targets are at the top, set with your coach." : "Your suggested targets are at the top: estimates to start from, not medical advice." },
      { title: "Log food fast", body: "Open the food log. Choose Saved, Quick add (numbers off a label) or Describe (type what you ate for an estimate). If a label scan is offered, check the detected values before saving." },
      { title: "Check portions and totals", body: "Choose the quantity and unit for what you actually ate, review calories and macros, then save. Edit an entry if the portion was wrong." },
      { title: "Use your plan and tools", body: "Where available, review the day’s meal plan, recipes, grocery list or supplements. Compare logged intake with your targets, not just your plan." },
    ],
  },
  {
    id: "crew",
    title: "The Crew",
    route: "/portal/community",
    steps: () => [
      { title: "The feed", body: "See what the crew is training, newest first. Like and comment like you would anywhere." },
      { title: "Share", body: "Tap + at the top to share a workout or a photo." },
      { title: "Rankings", body: "Rankings shows where you stand, and the League has a new week every week." },
    ],
  },
  {
    id: "progress",
    title: "Tracking progress",
    route: "/portal/progress",
    steps: () => [
      { title: "Everything in one place", body: "Photos, videos, bodyweight and measurements live here." },
      { title: "Compare", body: "Put two dates side by side to see what's changed." },
    ],
  },
  {
    id: "calendar",
    title: "Your calendar",
    route: "/portal/calendar",
    steps: () => [
      { title: "Your week", body: "Your workouts and anything booked, in one calendar." },
      { title: "Move a workout", body: "You can always move your own upcoming workouts. Your usual training days are in Account → Units & training days." },
    ],
  },
];

export const tutorialKey = (id: string) => `tutorial:${id}`;
export const tutorialDoneKey = (id: string) => `tutorial:${id}:done`;

/** The tutorials this person has (the features of their tier). */
export function tutorialsFor(tier: TutorialTier): Tutorial[] {
  return TUTORIALS.filter((t) => !t.tiers || t.tiers.includes(tier));
}

/** The tutorial a screen opens on its first visit, if it has one this person hasn't finished or skipped. */
export function tutorialToShow(pathname: string, tier: TutorialTier, seen: ReadonlySet<string>): Tutorial | null {
  for (const t of tutorialsFor(tier)) {
    if (!t.route || t.ownTrigger) continue;
    const on = pathname === t.route || pathname.startsWith(`${t.route}/`);
    if (on && !seen.has(tutorialKey(t.id)) && t.steps(tier).length > 0) return t;
  }
  return null;
}

export type TutorialStatus = "new" | "skipped" | "done";
export function tutorialStatus(id: string, seen: ReadonlySet<string>): TutorialStatus {
  if (seen.has(tutorialDoneKey(id))) return "done";
  if (seen.has(tutorialKey(id))) return "skipped";
  return "new";
}
