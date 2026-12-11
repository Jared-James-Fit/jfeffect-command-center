/**
 * The template gallery's catalog (pure, tested in form-templates.test.ts):
 * ready-to-use coaching and business forms in eight categories, written in the
 * app's own question types so every one renders, prefills, branches and reads
 * in the review exactly like a form built by hand.
 *
 * Reuse first: a template that JF Effect already runs as a live form (the
 * competition calendar, the meet-day checklist, the pre-call questions, the
 * Final Prep lift review, the Nutrition Update) is matched to that form
 * (`existing`) and the gallery copies the real one, never a second version of
 * it. Agreements that are signed through the legal centre are links there, not
 * forms. Using a template always makes the coach's own draft; nothing reaches a
 * client until it's sent.
 */

export const GALLERY_CATEGORIES = [
  "Onboarding",
  "Check-ins",
  "Powerlifting",
  "Training",
  "Nutrition",
  "Coaching calls",
  "Business",
  "Agreements",
] as const;
export type GalleryCategory = (typeof GALLERY_CATEGORIES)[number];

/** The library category a form made from a gallery category lands in (form-library.ts' suggestions). */
export const LIBRARY_CATEGORY: Record<GalleryCategory, string> = {
  Onboarding: "Client Onboarding",
  "Check-ins": "Weekly Check-Ins",
  Powerlifting: "Powerlifting & Competitions",
  Training: "Training Feedback",
  Nutrition: "Nutrition",
  "Coaching calls": "Coaching Calls",
  Business: "Business",
  Agreements: "Agreements",
};

export type TemplateQuestion = {
  label: string;
  question_type: string;
  required?: boolean;
  help_text?: string;
  options?: string[];
  validation?: Record<string, unknown>;
  /** Show only when the question at this index (in this template) equals the value. */
  show_if?: { index: number; equals: string };
};

export type ExistingMatch = { form_type?: string[]; lift_request?: boolean; title?: RegExp };

export type FormTemplate = {
  key: string;
  category: GalleryCategory;
  title: string;
  description: string;
  /** About how long it takes a client, in minutes (said on the card). */
  minutes: number;
  questions: TemplateQuestion[];
  /** A live JF Effect form this template is: the gallery copies that one instead. */
  existing?: ExistingMatch;
  /** Signed through the legal centre, not a form: the card links there. */
  link?: { to: string; label: string };
  /** Keeps answering after it's sent (a checklist). */
  allowUpdates?: boolean;
};

// ── tiny builders, so the catalog reads like the forms it makes ──────────────
const req = (label: string, question_type: string, extra: Partial<TemplateQuestion> = {}): TemplateQuestion => ({ label, question_type, required: true, ...extra });
const opt = (label: string, question_type: string, extra: Partial<TemplateQuestion> = {}): TemplateQuestion => ({ label, question_type, required: false, ...extra });
const choice = (label: string, options: string[], required = true): TemplateQuestion => ({ label, question_type: "single_choice", required, options });
const multi = (label: string, options: string[], required = false): TemplateQuestion => ({ label, question_type: "multi_choice", required, options });
const heading = (label: string, help_text?: string): TemplateQuestion => ({ label, question_type: "info", help_text });
const scale = (label: string, minLabel: string, maxLabel: string, required = true): TemplateQuestion => ({ label, question_type: "slider", required, validation: { min: 1, max: 10, step: 1, min_label: minLabel, max_label: maxLabel } });
const bodyweight = (): TemplateQuestion => ({ label: "Bodyweight this morning", question_type: "number", required: false, validation: { prefill: "bodyweight", units: ["kg", "lb"] } });
const YES_NO = ["Yes", "No"];

export const FORM_TEMPLATES: FormTemplate[] = [
  // ── Onboarding ──────────────────────────────────────────────────────────
  {
    key: "client_intake", category: "Onboarding", title: "Client intake", minutes: 6,
    description: "The basics before you write anything: who they are, what they want, what's in the way.",
    questions: [
      req("Full name", "short_text", { validation: { prefill: "full_name" } }),
      req("Date of birth", "date"),
      req("What's the main thing you want from coaching?", "long_text"),
      choice("How long have you been training consistently?", ["Under 1 year", "1–3 years", "3–5 years", "5+ years"]),
      req("Days a week you can train", "number", { validation: { prefill: "training_days", min: 1, max: 7 } }),
      choice("Where do you train?", ["Commercial gym", "Home gym", "Both"]),
      opt("Injuries or pain we should plan around", "long_text", { validation: { quick: ["None"], quick_exclusive: ["None"] } }),
      opt("Anything else I should know?", "long_text"),
    ],
  },
  {
    key: "goals", category: "Onboarding", title: "Goals & priorities", minutes: 3,
    description: "Their goals in their own words, ranked, with a date when there is one.",
    questions: [
      req("Your number one goal for the next 3 months", "long_text"),
      multi("What else matters to you?", ["Strength", "Muscle", "Fat loss", "Competing", "Health", "Confidence", "Consistency"]),
      opt("Is there a date you're working toward?", "date"),
      scale("How committed are you right now?", "Exploring", "All in"),
      opt("What has stopped you before?", "long_text"),
    ],
  },
  {
    key: "training_history", category: "Onboarding", title: "Training history", minutes: 5,
    description: "What they've done, what worked, and their current numbers.",
    questions: [
      choice("Training experience", ["Under 1 year", "1–3 years", "3–5 years", "5+ years"]),
      opt("Programs or styles you've followed", "long_text"),
      opt("What worked best for you?", "long_text"),
      opt("What didn't work?", "long_text"),
      heading("Recent best lifts", "Leave blank anything you haven't tested."),
      opt("Squat", "sets", { validation: { rows: 1, row_label: "Best" } }),
      opt("Bench press", "sets", { validation: { rows: 1, row_label: "Best" } }),
      opt("Deadlift", "sets", { validation: { rows: 1, row_label: "Best" } }),
    ],
  },
  {
    key: "equipment", category: "Onboarding", title: "Equipment availability", minutes: 2,
    description: "What they can load, so nothing is programmed on equipment they don't have.",
    questions: [
      choice("Where do you train most?", ["Commercial gym", "Home gym", "Powerlifting gym", "Hotel / travel gym"]),
      multi("What do you have?", ["Barbell & plates", "Squat rack", "Bench", "Deadlift platform", "Dumbbells", "Cable stack", "Leg press", "Machines", "Bands", "Treadmill / bike"], true),
      opt("Heaviest dumbbells available", "number", { validation: { units: ["kg", "lb"] } }),
      opt("Photos of your setup (optional)", "image", { validation: { multiple: true, camera: true } }),
      opt("Anything you can't use?", "long_text"),
    ],
  },
  {
    key: "lifestyle", category: "Onboarding", title: "Lifestyle assessment", minutes: 4,
    description: "Sleep, stress, work and schedule: what training has to fit around.",
    questions: [
      choice("What best describes your work?", ["Desk / mostly sitting", "On my feet", "Physical labour", "Shift work", "Student", "Not working"]),
      opt("Hours of sleep on a normal night", "number", { validation: { min: 3, max: 12, unit: "h" } }),
      scale("Stress lately", "Very low", "Very high"),
      opt("When can you usually train?", "time"),
      choice("Steps on a normal day", ["Under 5k", "5–8k", "8–12k", "12k+"], false),
      opt("Anything coming up that will affect training?", "long_text"),
    ],
  },
  {
    key: "health_screening", category: "Onboarding", title: "Health screening", minutes: 3,
    description: "A pre-exercise screen (PAR-Q style). Any yes is a doctor's clearance first.",
    questions: [
      heading("Pre-exercise screening", "Answer honestly. A yes doesn't stop you training; it means we check with your doctor first."),
      choice("Has a doctor ever said you have a heart condition or high blood pressure?", YES_NO),
      choice("Do you feel pain in your chest at rest or during activity?", YES_NO),
      choice("Do you lose balance from dizziness or lose consciousness?", YES_NO),
      choice("Do you have a bone, joint or soft-tissue problem that could get worse with exercise?", YES_NO),
      choice("Are you taking medication for a chronic condition?", YES_NO),
      choice("Are you pregnant or have you given birth in the last 6 months?", ["Yes", "No", "Not applicable"]),
      opt("If you answered yes to any, tell me more", "long_text"),
      req("I've answered truthfully and will tell my coach if anything changes", "acknowledgement"),
    ],
  },

  // ── Check-ins ───────────────────────────────────────────────────────────
  {
    key: "weekly_checkin", category: "Check-ins", title: "Weekly check-in", minutes: 3,
    description: "A short week in review. (The app's automated weekly check-in already goes out on its own; use this for a custom one.)",
    questions: [
      bodyweight(),
      scale("How did training go this week?", "Rough", "Great"),
      scale("Energy", "Drained", "Full of energy"),
      scale("Sleep", "Poor", "Great"),
      scale("Nutrition", "Off plan", "Nailed it"),
      choice("Any pain or injuries?", YES_NO),
      req("Where, and how bad?", "long_text", { show_if: { index: 5, equals: "Yes" } }),
      opt("Win of the week", "short_text"),
      opt("Anything you need from me?", "long_text"),
    ],
  },
  {
    key: "performance_checkin", category: "Check-ins", title: "Performance check-in", minutes: 3,
    description: "How the main lifts moved, with a video of the top set.",
    questions: [
      opt("Top set this week", "sets", { validation: { rows: 3, exercise: true } }),
      scale("How did the heavy sets feel?", "Grindy", "Fast"),
      opt("Video of your top set", "video"),
      opt("Anything technical you noticed?", "long_text"),
    ],
  },
  {
    key: "nutrition_checkin", category: "Check-ins", title: "Nutrition check-in", minutes: 2,
    description: "Adherence and hunger, without asking what the app already knows.",
    questions: [
      bodyweight(),
      scale("How closely did you follow the plan?", "Not at all", "Every day"),
      scale("Hunger", "Never hungry", "Always hungry"),
      multi("What got in the way?", ["Nothing", "Social events", "Travel", "Cravings", "Time to prep", "Appetite"]),
      opt("Anything to change?", "long_text"),
    ],
  },
  {
    key: "recovery_checkin", category: "Check-ins", title: "Recovery check-in", minutes: 2,
    description: "Sleep, soreness and stress, to adjust before it shows up in the lifts.",
    questions: [
      opt("Average sleep", "number", { validation: { min: 3, max: 12, unit: "h" } }),
      scale("Soreness", "None", "Very sore"),
      scale("Stress", "Very low", "Very high"),
      scale("Motivation to train", "None", "Very high"),
      opt("Anything affecting recovery?", "long_text"),
    ],
  },
  {
    key: "accountability", category: "Check-ins", title: "Accountability check-in", minutes: 1,
    description: "Did they do what they said they'd do? Three taps.",
    questions: [
      choice("Did you hit every planned session?", ["Yes", "Missed one", "Missed two or more"]),
      choice("Did you hit your nutrition targets most days?", ["Yes", "Mostly", "No"]),
      opt("What will you do differently next week?", "short_text"),
    ],
  },
  {
    key: "progress_assessment", category: "Check-ins", title: "Progress assessment", minutes: 4,
    description: "Monthly photos, measurements and a self-assessment.",
    questions: [
      bodyweight(),
      opt("Waist", "number", { validation: { unit: "cm" } }),
      opt("Progress photos (front, side, back)", "image", { validation: { multiple: true, camera: true } }),
      scale("How happy are you with your progress?", "Not at all", "Very"),
      opt("What changed this month?", "long_text"),
    ],
  },

  // ── Powerlifting ────────────────────────────────────────────────────────
  {
    key: "competition_setup", category: "Powerlifting", title: "Competition calendar & strategy", minutes: 4,
    description: "Their season: meets considered, the one to peak for, goals and weight class.",
    existing: { form_type: ["competition_strategy"] },
    questions: [
      req("Meet name", "short_text"),
      req("Meet date", "date"),
      choice("Federation", ["CPU / IPF", "CPF / WRPF", "USAPL", "Other"]),
      req("Weight class you'll compete in", "short_text", { validation: { prefill: "weight_class" } }),
      req("Your goal at this meet", "long_text"),
    ],
  },
  {
    key: "final_prep_lifts", category: "Powerlifting", title: "Final prep lift review", minutes: 5,
    description: "Their heaviest recent sets with videos, for attempt selection.",
    existing: { lift_request: true },
    allowUpdates: true,
    questions: [
      heading("Your heaviest recent sets", "Add the sets that best show where you are, with a video of each."),
      req("Squat", "sets", { validation: { rows: 3 } }),
      opt("Squat video", "video", { validation: { multiple: true } }),
      req("Bench press", "sets", { validation: { rows: 3 } }),
      opt("Bench video", "video", { validation: { multiple: true } }),
      req("Deadlift", "sets", { validation: { rows: 3 } }),
      opt("Deadlift video", "video", { validation: { multiple: true } }),
      opt("How are you feeling going into the meet?", "long_text"),
    ],
  },
  {
    key: "meet_checklist", category: "Powerlifting", title: "Meet-day checklist", minutes: 3,
    description: "Gear, documents and logistics, kept up to date until the meet.",
    existing: { form_type: ["meet_checklist"] },
    allowUpdates: true,
    questions: [
      req("Packing list", "checklist", { validation: { items: [
        { key: "singlet", label: "Singlet", priority: "critical" },
        { key: "belt", label: "Belt", priority: "important" },
        { key: "shoes", label: "Squat & deadlift shoes", priority: "critical" },
        { key: "id", label: "Photo ID & membership card", priority: "critical" },
        { key: "food", label: "Food & drinks", priority: "important" },
        { key: "chalk", label: "Chalk & baby powder", priority: "optional" },
      ] } }),
      opt("Handler name and phone", "short_text"),
    ],
  },
  {
    key: "attempt_selection", category: "Powerlifting", title: "Attempt selection", minutes: 3,
    description: "What they think they can open and hit, before the coach decides.",
    questions: [
      heading("Your attempts", "What you'd pick on a normal day. Your coach confirms the final numbers."),
      req("Squat opener", "number", { validation: { units: ["kg", "lb"] } }),
      opt("Squat third you'd like", "number", { validation: { units: ["kg", "lb"] } }),
      req("Bench opener", "number", { validation: { units: ["kg", "lb"] } }),
      opt("Bench third you'd like", "number", { validation: { units: ["kg", "lb"] } }),
      req("Deadlift opener", "number", { validation: { units: ["kg", "lb"] } }),
      opt("Deadlift third you'd like", "number", { validation: { units: ["kg", "lb"] } }),
      choice("How do you want to approach this meet?", ["Safe total", "Balanced", "Go for PRs"]),
    ],
  },
  {
    key: "post_meet", category: "Powerlifting", title: "Post-meet review", minutes: 4,
    description: "What happened, what they learnt, and what's next, while it's fresh.",
    questions: [
      scale("How do you feel about the meet?", "Disappointed", "Thrilled"),
      opt("Results (attempts made / missed)", "long_text"),
      opt("What went well?", "long_text"),
      opt("What would you do differently?", "long_text"),
      opt("Any pain or injuries from the day?", "long_text", { validation: { quick: ["None"], quick_exclusive: ["None"] } }),
      choice("What's next?", ["Another meet soon", "Off-season building", "A break", "Not sure yet"]),
    ],
  },

  // ── Training ────────────────────────────────────────────────────────────
  {
    key: "technique_review", category: "Training", title: "Technique review", minutes: 3,
    description: "A lift on video with its set and what they felt, for a coach's eyes.",
    questions: [
      req("Exercise", "exercise"),
      req("The set", "sets", { validation: { rows: 1 } }),
      req("Video", "video", { validation: { multiple: true } }),
      opt("What did it feel like? Anything you want me to look at?", "long_text"),
    ],
  },
  {
    key: "exercise_feedback", category: "Training", title: "Exercise feedback", minutes: 2,
    description: "How an exercise is going: pain, feel, and whether to keep it.",
    questions: [
      req("Exercise", "exercise"),
      scale("How does it feel?", "Awful", "Great"),
      choice("Any pain doing it?", YES_NO),
      req("Where?", "short_text", { show_if: { index: 2, equals: "Yes" } }),
      choice("Keep it or swap it?", ["Keep it", "Swap it", "Not sure"]),
    ],
  },
  {
    key: "program_feedback", category: "Training", title: "Program feedback", minutes: 3,
    description: "End-of-block feedback on difficulty, enjoyment and what to change.",
    questions: [
      scale("Difficulty of the block", "Too easy", "Too hard"),
      scale("Enjoyment", "Hated it", "Loved it"),
      opt("Favourite exercise", "exercise"),
      opt("Least favourite exercise", "exercise"),
      choice("Session length", ["Too short", "About right", "Too long"]),
      opt("What should change in the next block?", "long_text"),
    ],
  },
  {
    key: "training_availability", category: "Training", title: "Training availability", minutes: 2,
    description: "Days, times and session length for the next block.",
    questions: [
      multi("Days you can train", ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], true),
      opt("Usual start time", "time"),
      choice("Time per session", ["45 min", "60 min", "75 min", "90 min+"]),
      opt("Dates you'll be away", "long_text"),
    ],
  },

  // ── Nutrition ───────────────────────────────────────────────────────────
  {
    key: "nutrition_assessment", category: "Nutrition", title: "Nutrition assessment", minutes: 5,
    description: "Current eating, habits and goal, before a plan.",
    existing: { form_type: ["nutrition_update"], title: /nutrition update/i },
    questions: [
      choice("Nutrition goal", ["Lose fat", "Build muscle", "Maintain", "Make a weight class", "Eat healthier"]),
      bodyweight(),
      opt("Meals a day", "number", { validation: { min: 1, max: 8 } }),
      opt("A normal day of eating", "long_text"),
      scale("How consistent are you now?", "Not at all", "Very"),
      opt("Supplements you take", "long_text", { validation: { quick: ["None"], quick_exclusive: ["None"] } }),
    ],
  },
  {
    key: "food_preferences", category: "Nutrition", title: "Food preferences", minutes: 3,
    description: "What they like, won't eat and can cook, so the plan is followable.",
    questions: [
      multi("Proteins you'll eat", ["Chicken", "Beef", "Pork", "Fish", "Eggs", "Greek yogurt", "Tofu", "Protein powder"], true),
      multi("Carbs you'll eat", ["Rice", "Potatoes", "Oats", "Pasta", "Bread", "Fruit"]),
      opt("Foods you won't eat", "long_text"),
      choice("Cooking", ["Love it", "Basic meals", "As little as possible"]),
    ],
  },
  {
    key: "meal_planning", category: "Nutrition", title: "Meal planning", minutes: 3,
    description: "Schedule, prep and budget for a meal plan that fits their week.",
    questions: [
      opt("When do you usually train?", "time"),
      opt("Meals a day you'd like", "number", { validation: { min: 2, max: 7 } }),
      choice("Meal prep", ["I prep for the week", "I prep a few days", "I cook each meal", "I eat out a lot"]),
      choice("Grocery budget", ["Tight", "Moderate", "Flexible"]),
      opt("Anything about your week I should know?", "long_text"),
    ],
  },
  {
    key: "dietary_restrictions", category: "Nutrition", title: "Dietary restrictions", minutes: 2,
    description: "Allergies, intolerances and diets, kept on their file.",
    questions: [
      multi("Do any apply?", ["None", "Vegetarian", "Vegan", "Gluten-free", "Dairy-free", "Halal", "Kosher", "Low FODMAP"], true),
      opt("Allergies", "long_text", { validation: { quick: ["None"], quick_exclusive: ["None"] } }),
      opt("Intolerances", "long_text", { validation: { quick: ["None"], quick_exclusive: ["None"] } }),
      opt("Medical conditions affecting your diet", "long_text", { validation: { quick: ["None"], quick_exclusive: ["None"] } }),
    ],
  },
  {
    key: "nutrition_adherence", category: "Nutrition", title: "Nutrition adherence", minutes: 1,
    description: "A quick daily-average read of how the plan is going.",
    questions: [
      scale("How many days this week did you hit your targets?", "None", "Every day"),
      choice("Hardest part", ["Protein", "Calories", "Hunger", "Cravings", "Time", "Nothing"]),
      opt("Anything to change?", "short_text"),
    ],
  },

  // ── Coaching calls ──────────────────────────────────────────────────────
  {
    key: "consultation", category: "Coaching calls", title: "Consultation", minutes: 3,
    description: "Before a first call: their goal, history and what they want from coaching.",
    questions: [
      req("Name", "short_text", { validation: { prefill: "full_name" } }),
      req("What made you reach out?", "long_text"),
      choice("Training experience", ["Under 1 year", "1–3 years", "3–5 years", "5+ years"]),
      multi("What are you looking for?", ["A program", "Technique coaching", "Nutrition", "Meet prep", "Accountability"], true),
      opt("Questions for the call", "long_text"),
    ],
  },
  {
    key: "meeting_prep", category: "Coaching calls", title: "Meeting preparation", minutes: 2,
    description: "What they want to cover, so the call starts on what matters.",
    existing: { title: /before our call/i },
    questions: [
      req("What do you want to cover?", "long_text"),
      scale("How's training going?", "Rough", "Great"),
      opt("Anything you'd like me to look at first?", "image", { validation: { multiple: true } }),
    ],
  },
  {
    key: "athlete_feedback", category: "Coaching calls", title: "Athlete feedback", minutes: 2,
    description: "How the coaching itself is going for them.",
    questions: [
      scale("How supported do you feel?", "Not at all", "Very"),
      scale("How clear are your programs and instructions?", "Confusing", "Very clear"),
      opt("What should I keep doing?", "long_text"),
      opt("What should I do differently?", "long_text"),
    ],
  },
  {
    key: "post_call", category: "Coaching calls", title: "Post-call reflection", minutes: 1,
    description: "What they took from the call and their next step, in their words.",
    questions: [
      req("Your main takeaway", "long_text"),
      req("The one thing you'll do this week", "short_text"),
      scale("How useful was the call?", "Not useful", "Very useful", false),
    ],
  },

  // ── Business ────────────────────────────────────────────────────────────
  {
    key: "vacation", category: "Business", title: "Vacation & schedule changes", minutes: 1,
    description: "Time away, so programs and check-ins move with it.",
    questions: [
      req("First day away", "date"),
      req("Last day away", "date"),
      choice("Will you train while away?", ["Yes, full gym", "Yes, limited equipment", "Bodyweight only", "No"]),
      opt("Anything else?", "short_text"),
    ],
  },
  {
    key: "testimonial", category: "Business", title: "Testimonial", minutes: 3,
    description: "Their results and experience, with permission to share.",
    questions: [
      req("What was life like before coaching?", "long_text"),
      req("What's changed?", "long_text"),
      opt("Before and after photos (optional)", "image", { validation: { multiple: true } }),
      choice("May I share this publicly?", ["Yes, with my name", "Yes, first name only", "Yes, anonymously", "No"]),
      req("I agree my words (and photos, if added) may be used as I chose above", "acknowledgement"),
    ],
  },
  {
    key: "service_feedback", category: "Business", title: "Service feedback", minutes: 2,
    description: "Net Promoter-style satisfaction with one open question.",
    questions: [
      scale("How likely are you to recommend JF Effect to a friend?", "Not likely", "Extremely likely"),
      opt("What's the main reason for your score?", "long_text"),
    ],
  },
  {
    key: "application", category: "Business", title: "Coaching application", minutes: 4,
    description: "A custom application (the public site has its own built in).",
    questions: [
      req("Name", "short_text"),
      req("Email", "short_text", { validation: { input: "email" } }),
      req("Phone", "short_text", { validation: { input: "tel" } }),
      req("Main goal", "long_text"),
      choice("When do you want to start?", ["Right away", "Within a month", "Just exploring"]),
    ],
  },
  {
    key: "cancellation", category: "Business", title: "Cancellation request", minutes: 2,
    description: "Why they're leaving and when, so the end is handled cleanly.",
    questions: [
      req("Last day you'd like coaching", "date"),
      choice("Main reason", ["Cost", "Time", "Reached my goal", "Trying something else", "Other"]),
      opt("Anything I could have done better?", "long_text"),
      choice("Would you like to pause instead?", YES_NO, false),
    ],
  },
  {
    key: "survey", category: "Business", title: "General survey", minutes: 2,
    description: "A blank-ish survey to start from.",
    questions: [
      scale("Overall, how are things going?", "Poorly", "Great"),
      opt("What would make the app better?", "long_text"),
      multi("What do you use most?", ["Workouts", "Nutrition", "Crew", "Messages", "Analytics"]),
    ],
  },

  // ── Agreements ──────────────────────────────────────────────────────────
  {
    key: "coaching_agreement", category: "Agreements", title: "Coaching agreement", minutes: 5,
    description: "Signed in the app through the legal centre, versioned and recorded.",
    link: { to: "/admin/coaching-agreements", label: "Open coaching agreements" },
    questions: [],
  },
  {
    key: "membership_agreement", category: "Agreements", title: "Membership agreement", minutes: 3,
    description: "Published from Admin → Legal; members accept it in the app.",
    link: { to: "/admin/legal", label: "Open Legal" },
    questions: [],
  },
  {
    key: "waiver", category: "Agreements", title: "Liability waiver", minutes: 3,
    description: "A training-risk waiver with a signature. Have your lawyer review the wording.",
    questions: [
      heading("Assumption of risk", "Strength training carries a risk of injury. I train within my limits, use proper technique and stop when something hurts."),
      req("I understand and accept the risks of training", "acknowledgement"),
      req("I'll tell my coach about any injury, illness or change in health", "acknowledgement"),
      req("Signature", "signature"),
    ],
  },
  {
    key: "media_release", category: "Agreements", title: "Photo & video release", minutes: 1,
    description: "Permission to use photos and videos, with the scope they choose.",
    questions: [
      choice("Where may photos and videos be used?", ["Anywhere (social, website, ads)", "Social media only", "Only inside the app", "Nowhere"]),
      req("Signature", "signature"),
    ],
  },
  {
    key: "policy_ack", category: "Agreements", title: "Policy acknowledgement", minutes: 1,
    description: "Confirm they've read a policy (cancellations, communication hours, refunds).",
    questions: [
      heading("Policy", "Paste or summarise the policy here."),
      req("I've read and understand this policy", "acknowledgement"),
    ],
  },
];

/** A live form the template already is, if the library has one (the gallery copies it instead). */
export function existingFor<T extends { form_type?: string | null; title: string; settings?: Record<string, unknown> | null; archived?: boolean | null; kind?: string | null }>(
  t: FormTemplate,
  forms: T[],
): T | null {
  const m = t.existing;
  if (!m) return null;
  const live = forms.filter((f) => !f.archived && f.kind !== "external");
  return (
    live.find((f) => !!m.form_type && !!f.form_type && m.form_type.includes(f.form_type)) ??
    // only a real final-prep request (a lift request can be Attempt Selection, Technique Review…)
    live.find((f) => m.lift_request === true && f.settings?.lift_request === true && f.settings?.dynamic_final_prep === true) ??
    live.find((f) => m.lift_request === true && f.settings?.lift_request === true && /final prep/i.test(f.title)) ??
    live.find((f) => !!m.title && m.title.test(f.title)) ??
    null
  );
}

export type NewQuestionRow = {
  id: string;
  order_index: number;
  question_type: string;
  label: string;
  help_text: string | null;
  required: boolean;
  options: string[];
  validation: Record<string, unknown>;
  conditional_logic: Record<string, unknown>;
};

/** A template's questions as rows (ids made up front so follow-up rules point at the right question). */
export function templateQuestionRows(t: FormTemplate, newId: () => string): NewQuestionRow[] {
  const ids = t.questions.map(() => newId());
  return t.questions.map((q, i) => ({
    id: ids[i],
    order_index: i,
    question_type: q.question_type,
    label: q.label,
    help_text: q.help_text ?? null,
    required: q.question_type === "info" ? false : !!q.required,
    options: q.options ?? [],
    validation: q.validation ?? {},
    conditional_logic: q.show_if ? { show_if: [{ question_id: ids[q.show_if.index], op: "equals", value: q.show_if.equals }], match: "all" } : {},
  }));
}

/** Templates by category in the gallery's order, filtered by what's typed. */
export function galleryGroups(query: string, only?: GalleryCategory | null): Array<{ category: GalleryCategory; templates: FormTemplate[] }> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (t: FormTemplate) => {
    const hay = `${t.title} ${t.description} ${t.category}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  };
  return GALLERY_CATEGORIES.filter((c) => !only || c === only)
    .map((category) => ({ category, templates: FORM_TEMPLATES.filter((t) => t.category === category && hit(t)) }))
    .filter((g) => g.templates.length > 0);
}
