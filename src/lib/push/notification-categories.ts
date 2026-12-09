/**
 * The notification settings each kind of account sees (pure, tested in
 * notification-categories.test.ts). One list of switches would show a client
 * "Coaching Applications" and a coach "Your monthly recap"; each audience gets
 * only the categories that exist for them, worded for what they actually get.
 * The stored preference keys never change (`push_notification_preferences`).
 */

export type NotificationAudience = "admin" | "coach" | "client";

export type PrefKey =
  | "messages" | "check_ins" | "lift_reviews" | "workouts" | "billing"
  | "coaching_apps" | "wins" | "community" | "reminders";

export type CategoryRow = { key: PrefKey; label: string; help: string };

const CLIENT: CategoryRow[] = [
  { key: "messages", label: "Messages", help: "Replies from your coach and your chats" },
  { key: "check_ins", label: "Check-ins & forms", help: "When a check-in or form is due, and your new plans" },
  { key: "lift_reviews", label: "Lift feedback", help: "When your coach reviews a video you sent" },
  { key: "workouts", label: "Workouts", help: "Program updates and schedule changes" },
  { key: "wins", label: "Wins & milestones", help: "Your monthly recap and big moments" },
  { key: "community", label: "Crew activity", help: "Reactions, comments and replies on your posts" },
  { key: "reminders", label: "Daily reminder", help: "One morning nudge at most, only if something's due" },
  { key: "billing", label: "Payments", help: "Payment reminders, receipts and failed payments" },
];

const COACH: CategoryRow[] = [
  { key: "messages", label: "Client messages", help: "New messages from your clients and your group chats" },
  { key: "check_ins", label: "Check-ins to review", help: "Check-ins, forms and nutrition updates your clients send in" },
  { key: "lift_reviews", label: "Set videos", help: "Lift videos your clients send for review" },
  { key: "workouts", label: "Training alerts", help: "Pain flags, program gaps and sessions that change" },
  { key: "community", label: "Crew activity", help: "Reactions, comments and replies on your posts" },
  { key: "reminders", label: "Morning digest", help: "One push a day with what's waiting on you, only when something is" },
  { key: "billing", label: "Client payments", help: "Failed payments from your clients" },
];

const ADMIN: CategoryRow[] = [
  { key: "messages", label: "Messages", help: "Client messages, member Support and group chats" },
  { key: "check_ins", label: "Check-ins & forms", help: "Check-ins, forms and nutrition updates waiting on review" },
  { key: "lift_reviews", label: "Set videos", help: "Lift videos clients send for review" },
  { key: "workouts", label: "Training alerts", help: "Pain flags, program gaps and session changes" },
  { key: "coaching_apps", label: "Applications", help: "New coaching and membership applications" },
  { key: "billing", label: "Billing", help: "Failed payments and subscription changes" },
  { key: "community", label: "Crew activity", help: "Crew reports and reactions on your posts" },
  { key: "reminders", label: "Morning digest", help: "One push a day with what's waiting on you, only when something is" },
];

/** The switches an account sees, in the order they matter to it. */
export function categoriesFor(audience: NotificationAudience): CategoryRow[] {
  return audience === "admin" ? ADMIN : audience === "coach" ? COACH : CLIENT;
}

/** The audience for a signed-in role: anything that isn't an admin or a coach is a client or member. */
export function audienceOf(role: string | null | undefined): NotificationAudience {
  return role === "admin" ? "admin" : role === "coach" ? "coach" : "client";
}

/** The one-line promise under the master switch. */
export function masterHelp(audience: NotificationAudience): string {
  return audience === "client"
    ? "Get workout updates, coach messages, check-in reminders and payment alerts on your phone."
    : "Only what needs you reaches your phone. Everything else waits quietly in the app.";
}
