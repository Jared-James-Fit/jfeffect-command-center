/**
 * One account's history, read from the records that already keep it (Cleo's
 * actions, program and nutrition versions, cardio versions, schedule moves,
 * profile and goal changes, account events, coach notes, Autopilot), never a
 * second copy: `activity_feed()` (20271207090000_cleo_tasks_activity.sql)
 * returns these rows and this file says them for a person. Pure.
 */
import type { TaskChange } from "@/lib/tasks/task-model";

export const ACTIVITY_AREAS = ["training", "nutrition", "cardio", "schedule", "goals", "profile", "account", "notes", "messages", "tasks", "billing", "competition", "other"] as const;
export type ActivityArea = (typeof ACTIVITY_AREAS)[number];

/** Who did it: Cleo (a card someone confirmed, or an approved Cleo proposal), a person, the client, an automation, the system. */
export type ActivityVia = "cleo" | "person" | "client" | "automation" | "system";

export type ActivityStatus = "done" | "partial" | "failed" | "undone" | "scheduled" | "running";

export type ActivityRow = {
  id: string;
  at: string;
  client_id: string | null;
  client_name: string | null;
  area: ActivityArea | string;
  /** Where it came from and what it was: "cleo:edit_program_day", "program_version:ai_edit", "cardio_version"… */
  kind: string;
  detail: string | null;
  via: ActivityVia | string;
  actor_id: string | null;
  actor_name: string | null;
  status: ActivityStatus | string;
  verification: string | null;
  changes: TaskChange[] | null;
  link: string | null;
  source: string;
  record_id: string | null;
};

const CLEO_TITLES: Record<string, string> = {
  edit_program_day: "Workout edited",
  add_workout: "Workout added",
  remove_workout: "Workout removed",
  move_workout: "Workout moved",
  build_program: "Program built",
  assign_program_template: "Program assigned",
  publish_program: "Program visibility changed",
  correct_logged_exercise: "Logged exercise corrected",
  restore_program_version: "Change undone",
  set_nutrition_targets: "Nutrition targets updated",
  send_message: "Message sent",
  schedule_message: "Message scheduled",
  add_client_note: "Coach note added",
  mark_check_ins_reviewed: "Check-ins marked reviewed",
  create_task: "Task added",
  complete_task: "Task completed",
  record_payment: "Payment recorded",
  send_payment_link: "Payment link sent",
  book_appointment: "Appointment booked",
  link_openipf: "OpenIPF linked",
  approve_goal_target: "Goal target approved",
  recover_meeting_goals: "Meeting goals read again",
  update_client_identity: "Name updated",
  update_meet_from_attachment: "Competition logistics updated",
};

const KIND_TITLES: Record<string, string> = {
  "program_version:ai_edit": "Program adjusted",
  "program_version:undo": "Change undone",
  cardio_version: "Cardio plan published",
  nutrition_revision: "Nutrition plan changed",
  "nutrition_revision:undo": "Nutrition change undone",
  nutrition_edit: "Nutrition plan adjusted",
  context: "Profile updated",
  goal: "Goal",
  lifecycle: "Account",
  schedule: "Workouts rescheduled",
  note: "Coach note",
  autopilot: "Coaching update published",
};

function words(s: string): string {
  const t = s.replace(/_/g, " ").trim();
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function activityTitle(row: Pick<ActivityRow, "kind" | "detail">): string {
  if (row.kind.startsWith("cleo:")) return CLEO_TITLES[row.kind.slice(5)] ?? words(row.kind.slice(5));
  if (KIND_TITLES[row.kind]) return KIND_TITLES[row.kind];
  const [base, sub] = row.kind.split(":");
  if (base === "goal" && sub) return `Goal ${sub.replace(/_/g, " ")}`;
  if (base === "lifecycle" && sub) return words(sub.replace(/^account_/, "Account "));
  if (base === "program_version" && sub) return words(sub);
  return KIND_TITLES[base] ?? words(base);
}

export function viaWord(row: Pick<ActivityRow, "via" | "actor_name" | "kind">): string {
  const who = row.actor_name?.trim() || null;
  switch (row.via) {
    case "cleo":
      // Cleo carried it out on someone's say-so: both are said.
      return who ? `Cleo for ${who}` : "Cleo";
    case "client":
      return who ? `${who} (client)` : "The client";
    case "automation":
      return "Automation";
    case "system":
      return "The app";
    default:
      return who ?? "Staff";
  }
}

export function statusWord(row: Pick<ActivityRow, "status" | "verification">): string | null {
  if (row.status === "failed") return "Didn't work";
  if (row.status === "partial") return "Partly done";
  if (row.status === "undone") return "Undone";
  if (row.status === "running") return "In progress";
  if (row.status === "scheduled") return "Scheduled";
  if (row.verification === "verified") return "Verified";
  if (row.verification === "unverifiable") return "Sent";
  return null;
}

const TAB_WORDS: Record<string, string> = { "goals-setup": "goals", info: "profile", purchases: "billing" };

/** Where to see it now: the record's own link when it has one, else the client's tab for its area. */
export function activityLink(row: Pick<ActivityRow, "link" | "client_id" | "area">): { href: string; label: string } | null {
  if (row.link && row.link.startsWith("/")) return { href: row.link, label: "Open" };
  if (!row.client_id) return null;
  const tab: Partial<Record<string, string>> = {
    training: "training",
    schedule: "training",
    nutrition: "nutrition",
    cardio: "cardio",
    goals: "goals-setup",
    profile: "info",
    notes: "notes",
    billing: "purchases",
    competition: "competition",
    account: "account",
  };
  const t = tab[row.area];
  return { href: `/admin/clients/${row.client_id}${t ? `?tab=${t}` : ""}`, label: t ? `Open ${TAB_WORDS[t] ?? t}` : "Open client" };
}

/** Filters a person picks: an area, or who did it. */
export type ActivityFilter = "all" | "cleo" | "people" | "client" | "training" | "nutrition" | "cardio" | "profile" | "goals" | "account";

export const ACTIVITY_FILTERS: Array<{ key: ActivityFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "cleo", label: "Cleo" },
  { key: "people", label: "People" },
  { key: "client", label: "Client" },
  { key: "training", label: "Training" },
  { key: "nutrition", label: "Nutrition" },
  { key: "cardio", label: "Cardio" },
  { key: "goals", label: "Goals" },
  { key: "profile", label: "Profile" },
  { key: "account", label: "Account" },
];

/** A filter as the database function's arguments. */
export function filterArgs(f: ActivityFilter): { areas: string[] | null; via: string | null } {
  switch (f) {
    case "all":
      return { areas: null, via: null };
    case "cleo":
      return { areas: null, via: "cleo" };
    case "people":
      return { areas: null, via: "person" };
    case "client":
      return { areas: null, via: "client" };
    case "training":
      return { areas: ["training", "schedule"], via: null };
    case "account":
      return { areas: ["account", "billing", "messages", "notes", "tasks"], via: null };
    default:
      return { areas: [f], via: null };
  }
}

/** Rows grouped under their day in the business's time zone, newest day first. */
export function groupByDay(rows: ActivityRow[], tz = "America/Winnipeg", now = new Date()): Array<{ day: string; label: string; rows: ActivityRow[] }> {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const today = fmt.format(now);
  const yesterday = fmt.format(new Date(now.getTime() - 86_400_000));
  const groups: Array<{ day: string; label: string; rows: ActivityRow[] }> = [];
  for (const r of rows) {
    const d = fmt.format(new Date(r.at));
    let g = groups[groups.length - 1];
    if (!g || g.day !== d) {
      const label =
        d === today
          ? "Today"
          : d === yesterday
          ? "Yesterday"
          : new Intl.DateTimeFormat("en-CA", { timeZone: tz, weekday: "short", month: "short", day: "numeric", ...(d.slice(0, 4) !== today.slice(0, 4) ? { year: "numeric" } : {}) }).format(new Date(r.at));
      g = { day: d, label, rows: [] };
      groups.push(g);
    }
    g.rows.push(r);
  }
  return groups;
}

/** Cleo reads a client's history as text: what happened, when, by whom, labelled as history. */
export function activityText(rows: ActivityRow[], tz = "America/Winnipeg"): string {
  if (!rows.length) return "No recorded changes.";
  const when = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return rows
    .map((r) => {
      const head = `${when.format(new Date(r.at))} · ${activityTitle(r)} · ${viaWord(r)}${statusWord(r) ? ` · ${statusWord(r)}` : ""}`;
      const detail = r.detail ? `\n  ${r.detail.replace(/\s+/g, " ").slice(0, 300)}` : "";
      const changes = (r.changes ?? []).slice(0, 6).map((c) => `\n  - ${c.label}${c.before != null || c.after != null ? `: ${c.before ?? "—"} → ${c.after ?? "—"}` : ""}`).join("");
      return head + detail + changes;
    })
    .join("\n");
}
