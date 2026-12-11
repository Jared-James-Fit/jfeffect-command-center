import { tutorialsFor, type TutorialStep, type TutorialTier } from "./registry";

type Faq = readonly [question: string, answer: string];
export type PageGuide = {
  id: string;
  title: string;
  steps: TutorialStep[];
  faq: Faq[];
};

const step = (title: string, body: string): TutorialStep => ({ title, body });
const guide = (id: string, title: string, steps: TutorialStep[], faq: Faq[]): PageGuide => ({ id, title, steps, faq });
const matches = (path: string, root: string) => path === root || path.startsWith(root + "/");

const FAQ: Record<string, Faq[]> = {
  workouts: [
    ["What do the colours and stripes mean?", "Colours estimate muscle fatigue from your logs; the legend explains the colours. Striped marks indicate reported symptoms, not a diagnosis."],
    ["Can I report pain on a rest day?", "Yes. Use Report symptom on Workouts, even when there is no scheduled session. If symptoms are severe or persistent, seek appropriate medical care."],
    ["Does a recovery score change my program?", "No. It is an estimate, not a measurement or medical advice. Use it alongside how you feel and your coach's guidance."],
    ["Can I fix a previous activity?", "Open Log activity and its history to review, edit or delete an entry where available."],
  ],
  analytics: [
    ["Why are some charts empty?", "They need logged sessions or measurements in the selected period. Check the filter and the source logs."],
    ["Is estimated strength the same as a tested max?", "No. An estimated max is calculated from logged performance. Records and actual tested lifts provide separate evidence."],
    ["Why does the recovery view change?", "The estimate changes with recent training and reported symptoms. It is not a diagnosis."],
  ],
  nutrition: [
    ["What if the label uses a different serving size?", "Use the quantity and unit you actually ate. Review the calculated macros and calories before saving."],
    ["Are AI food estimates exact?", "No. Check the numbers against a label or known portion and correct them when needed."],
    ["Why can't I see a meal plan or some tools?", "Features depend on your membership or coaching plan. Macro targets and an assigned meal plan are not the same thing."],
  ],
  messages: [
    ["Who should I contact?", "Use JF Effect Support for app and account issues. If you have a coach, use their chat for coaching questions."],
    ["Can I revisit a conversation?", "Open it from your message list; use the available conversation controls."],
  ],
  programs: [["Will changing my program erase past workouts?", "Previous logged sessions stay in your history. Review the new schedule before starting."]],
  progress: [["Why compare consistent dates and conditions?", "Daily changes can reflect water, food and lighting. Compare trends rather than single readings."]],
  calendar: [["Can I move a session?", "Use the available controls for that session. A booked appointment may have different rules from your own workout."]],
  crew: [["Do I have to share workouts?", "No. Review sharing options and privacy before posting."]],
  cardio: [["What if I did less or more than planned?", "Log the actual session. Accurate logs are more useful than copying the target."]],
  checkins: [["What if I missed the check-in?", "Open the assigned form if it is still available, or contact your coach for the next step."]],
  goals: [["Should I change my goal when progress is slow?", "Discuss the trend and your circumstances with your coach before changing the target."]],
  competition: [["Are suggested attempts final?", "No. Confirm the final attempt choices with your handler based on meet-day readiness and rules."]],
  account: [["Where do I find tutorials again?", "Account → Help & Tutorials. You can also use the help icon or More menu on supported pages."]],
  exercises: [["What if I cannot perform a movement?", "Ask your coach for a suitable substitution, or choose a suitable variation if managing your own plan."]],
  membership: [["When does a plan change take effect?", "Review the effective date and any payment details shown before confirming. Ask support if unclear."]],
};

const home = guide("home", "Your dashboard", [
  step("Start with today", "Review your upcoming sessions, current plan and any outstanding setup items."),
  step("Log progress consistently", "Use the bodyweight, water or progress tools available to your account."),
  step("Open a main tool", "Use Workouts, Nutrition, Messages or More to go straight to what you need."),
], [["Do I have to finish every setup item now?", "Use the setup checklist when convenient, unless the app identifies a required account step."]]);

const logger = guide("workout-logger", "Workout logging", [
  step("Log the actual set", "Check the prescribed reps and RPE, then enter the weight you lifted. Review any automatically filled sets."),
  step("Adjust your logging style", "Use the logger settings and Suggest if available. If you turn auto-fill off, log each set separately."),
  step("Correct or skip a set", "Use the set controls to edit or skip it. The logger's Log faster guide demonstrates the main shortcuts."),
  step("Finish the session", "Complete the workout review and check your recorded sets before leaving."),
], [["Will the demo save a workout?", "No. The Log faster demo uses a mock exercise card."], ["What if my sets were different?", "Edit the actual weight, reps or effort for each set. Do not leave an inaccurate auto-filled value."]]);

const selfProgram = guide("assigned-program", "Training program", [
  step("Review your plan", "Open your current program and review the training days and blocks."),
  step("Follow your schedule", "Open Workouts to log the prescribed sessions on the assigned days."),
  step("Discuss changes", "If you are coached, talk to your coach before switching the plan."),
], [["Where is workout history?", "Use the training plan or workout history where available."]]);

const staffClient = guide("staff-client", "Athlete workspace", [
  step("Open the correct athlete", "Check the athlete's identity, current plan and relevant account details."),
  step("Choose the right workspace tab", "Use Training, Nutrition, Cardio, Metrics or Competition for the task rather than searching across unrelated screens."),
  step("Review before changing", "Check recent logs and the existing plan before saving an update. Use View as client when available to inspect their experience."),
], [["Can I see what the athlete sees?", "Use the available View as client action. Preview and editing permissions depend on your role."]]);

const staffTraining = guide("staff-training", "Athlete training", [
  step("Review the current plan", "Check the active program, weekly schedule, prescribed sets and adherence."),
  step("Inspect recent workouts", "Open completed sessions or analytics to compare actual performance with prescriptions."),
  step("Review recovery and adjust", "Check logged activity and symptom reports. Edit the program only after reviewing relevant context and the athlete's feedback."),
], [["Does the recovery map prescribe changes?", "No. It estimates fatigue; reported symptoms and athlete feedback need separate consideration."], ["Can I log symptoms for an athlete?", "Use their reports and coaching tools. Independent activity and symptom logging is reserved for the account holder."]]);

const staffNutrition = guide("staff-nutrition", "Athlete nutrition", [
  step("Check the goal and targets", "Review current bodyweight trends, the goal and assigned calories and macros."),
  step("Compare plan with actual intake", "Use available food logs, adherence and meal-plan information to evaluate consistency."),
  step("Update deliberately", "Review the targets and plan before saving a change; communicate significant changes to the athlete."),
], [["Should I adjust after one weigh-in?", "Use a consistent trend and intake history, not a single daily fluctuation."], ["Why are tools different for this athlete?", "Access and assigned nutrition features depend on their account and service plan."]]);

const staffAnalytics = guide("staff-analytics", "Athlete analytics", [
  step("Set the comparison period", "Select the relevant dates or training block."),
  step("Review performance and adherence", "Compare logged training, strength trends, records and bodyweight or measurements where available."),
  step("Check the 3D recovery view", "Where available, inspect estimated fatigue and reported symptoms separately. Review the underlying data before changing the plan."),
], FAQ.analytics);

const staffCompetition = guide("staff-competition", "Competition management", [
  step("Confirm meet information", "Review the athlete, event date and requirements."),
  step("Prepare the game plan", "Review attempt choices, warm-ups, timeline and checklists; confirm the athlete's readiness."),
  step("Review and share", "Verify the final plan and use the available sharing or export options."),
], FAQ.competition);

const staffCardio = guide("staff-cardio", "Athlete cardio", [
  step("Review the assignment", "Check current cardio targets, frequency and intensity."),
  step("Review actual sessions", "Compare logged cardio with the assigned target and the athlete's feedback."),
  step("Update the plan", "Save changes to the relevant target after considering recovery and goals."),
], FAQ.cardio);

const staffGuides: readonly [string, PageGuide][] = [
  ["/admin/clients", guide("roster", "Client roster", [
    step("Find an athlete", "Search or filter your roster and open the correct profile."),
    step("Review what needs attention", "Use available status and attention filters before opening the athlete's workspace."),
    step("Manage the roster", "Use the available add-client or management controls for your role; confirm the details before saving."),
  ], [["Why can't I see an athlete?", "Check your filters, roster assignment and role permissions. Contact the account admin if needed."]])],
  ["/admin/programming", guide("program-builder", "Programming", [
    step("Select the program", "Open or create a program for the intended athlete or template."),
    step("Build the blocks", "Review training days, exercises, sets, reps, load prescriptions and progression."),
    step("Validate before assigning", "Review any missing or inconsistent prescriptions and confirm the schedule before assigning."),
  ], [["Will an edit change the athlete's plan?", "Check whether you are editing a template or an assigned program before saving."]])],
  ["/admin/messages", guide("staff-messages", "Coach messages", [
    step("Find the conversation", "Open the correct athlete or group conversation."),
    step("Review the context", "Read the recent messages or check-in before replying."),
    step("Review and send", "Check any generated draft for accuracy, tone and the correct recipient before sending."),
  ], [["Why is a conversation missing?", "Check the account, work/personal context and access permissions."]])],
  ["/admin/calendar", guide("staff-calendar", "Coach calendar", [
    step("Choose the date", "Review the relevant week or day and upcoming sessions."),
    step("Open the event", "Check the athlete, time and booking details before changing it."),
    step("Confirm updates", "Review the final date and time, and communicate any change to the athlete."),
  ], FAQ.calendar)],
  ["/admin/forms", guide("forms", "Forms & workflows", [
    step("Choose a form or workflow", "Review its purpose, audience and current configuration."),
    step("Check assignments and timing", "Review recipients, schedules and requirements before enabling or updating."),
    step("Review submissions", "Inspect the athlete's answers and confirm any follow-up or drafted response."),
  ], [["Can I send a form to everyone?", "Review the recipients and scope before sending or enabling a recurring workflow."]])],
  ["/admin/team", guide("team", "Team management", [
    step("Open a team member", "Confirm their role, status and roster."),
    step("Review permissions", "Assign only the access needed for their responsibilities."),
    step("Confirm changes", "Review affected clients and account access before saving any role or status change."),
  ], [["Can every coach see every client?", "Access depends on role and roster assignment; the help guide does not grant access."]])],
  ["/admin/coaches", guide("coaches", "Coach management", [
    step("Find the coach", "Open the correct coaching account and review the roster."),
    step("Check account access", "Review role and available tools. Use preview if offered."),
    step("Manage assignments", "Confirm affected clients and permissions before saving a change."),
  ], [["Why is an action unavailable?", "Some tools are restricted by role, account status or assignment."]])],
  ["/admin/community", guide("staff-crew", "Crew", [
    step("Review the feed", "Open posts or activity from the community."),
    step("Use available moderation tools", "Review the post and its context before taking a moderation action."),
    step("Share deliberately", "Check visibility and content before publishing."),
  ], FAQ.crew)],
  ["/admin/tasks", guide("staff-tasks", "Tasks", [
    step("Review priorities", "Check your assigned and overdue tasks."),
    step("Open a task", "Review its owner, due date and context."),
    step("Update status", "Record the work and mark complete only when finished."),
  ], [["Why is a task not visible?", "Check filters and assignment permissions."]])],
  ["/admin/settings", guide("staff-settings", "Coach settings", [
    step("Review your account", "Check profile details and preferences."),
    step("Review team or app settings", "Only use controls available to your role."),
    step("Save and verify", "Confirm the changed setting without modifying unrelated preferences."),
  ], [["Can I change business-wide settings?", "Only if your role has access. Check the scope before saving."]])],
  ["/admin/competition", staffCompetition],
  ["/admin/athlete-records", staffAnalytics],
  ["/admin/cardio-targets", staffCardio],
  ["/admin/exercises", guide("staff-exercises", "Exercise library", [step("Search the library", "Open the intended movement or variation."), step("Review exercise details", "Check instructions, equipment and existing aliases."), step("Verify edits", "Review changes before using them in a program.")], FAQ.exercises)],
  ["/admin/recipes", guide("staff-recipes", "Recipe library", [step("Choose a recipe", "Review ingredients and serving size."), step("Check nutrition", "Verify macros and calories against the ingredients."), step("Save carefully", "Confirm the serving information before using the recipe in an athlete's plan.")], FAQ.nutrition)],
  ["/admin/league", guide("staff-league", "League", [step("Choose the period", "Review the relevant rankings and competition period."), step("Inspect results", "Check the underlying athlete activity and records."), step("Verify before changing", "Review the data and applicable rules before making any available administrative update.")], [["Why did the ranking change?", "Check the selected period and the underlying logged activity."]])],
];

const staffHome = guide("staff-home", "Coach dashboard", [
  step("Review what needs attention", "Check the current tasks, athlete updates and messages."),
  step("Open the athlete workspace", "Use Clients to find an athlete and review their training, nutrition or progress."),
  step("Work from the relevant tool", "Use Programs, Calendar, Forms or Messages for the next action."),
], [["Why are some tools missing?", "Your role and account permissions determine which tools you can access."]]);

/** Only recognized app pages get help. No generic popups or help on public/shared windows. */
export function pageGuideFor(pathname: string, searchStr = "", tier?: TutorialTier | null): PageGuide | null {
  const path = pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(searchStr);
  if (path === "/admin") return staffHome;
  if (/^\/admin\/meetings\/[^/]+\/(present|script)$/.test(path)) return null;
  if (/^\/admin\/clients\/[^/]+(?:\/|$)/.test(path)) {
    const tab = params.get("tab");
    if (path.endsWith("/progress") || tab === "metrics") return staffAnalytics;
    if (tab === "training") return staffTraining;
    if (tab === "nutrition") return staffNutrition;
    if (tab === "cardio") return staffCardio;
    if (tab === "competition") return staffCompetition;
    return staffClient;
  }
  if (matches(path, "/admin/client-programs")) return staffTraining;
  if (matches(path, "/admin/communication")) return staffGuides.find(([p]) => p === "/admin/messages")![1];
  if (matches(path, "/admin/programs") || matches(path, "/admin/program-library")) return staffGuides.find(([p]) => p === "/admin/programming")![1];
  if (matches(path, "/admin/check-in-reviews") || matches(path, "/admin/native-forms")) return staffGuides.find(([p]) => p === "/admin/forms")![1];
  if (matches(path, "/admin")) return staffGuides.find(([root]) => matches(path, root))?.[1] ?? null;
  if (!tier || !matches(path, "/portal")) return null;
  if (path === "/portal") return home;
  if (matches(path, "/portal/workouts/prs")) return pageGuideFor("/portal/workouts/analytics", "", tier);
  if (/^\/portal\/workouts\/[^/]+$/.test(path) && path !== "/portal/workouts/analytics") return logger;
  if (matches(path, "/portal/nutrition-studio") || matches(path, "/portal/recipes")) return pageGuideFor("/portal/nutrition-targets", "", tier);
  if (matches(path, "/portal/progress-metrics")) return pageGuideFor("/portal/progress", "", tier);
  if (matches(path, "/portal/check-in")) return pageGuideFor("/portal/check-ins", "", tier);
  if (matches(path, "/portal/plans") || matches(path, "/portal/plan")) return tier === "coaching" ? selfProgram : pageGuideFor("/portal/programs", "", tier);
  if (matches(path, "/portal/programs") && tier === "coaching") return selfProgram;
  if (matches(path, "/portal/support")) return pageGuideFor("/portal/messages", "", tier);
  const tutorial = tutorialsFor(tier).filter(t => t.route && matches(path, t.route) && !t.ownTrigger)
    .sort((a, b) => (b.route?.length ?? 0) - (a.route?.length ?? 0))[0];
  return tutorial ? guide(tutorial.id, tutorial.title, tutorial.steps(tier), FAQ[tutorial.id] ?? []) : null;
}
