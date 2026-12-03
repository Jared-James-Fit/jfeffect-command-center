/**
 * "Worth a look": what Cleo brings up on its own when it opens, from what's
 * already on file (the same APP snapshot Cleo answers from). Deterministic and
 * pure: a count, where it is, and the question to ask Cleo about it. Each kind
 * follows the admin's Proactive switches (cleo-config). Never a model.
 */
import type { AppSnapshot } from "@/lib/summer-app";
import type { CleoConfig } from "@/lib/cleo-config";

export type BriefingItem = {
  key: "messages" | "reviews" | "leads" | "tasks" | "alerts" | "sessions";
  title: string;
  detail: string;
  href: string;
  ask: string;
  /** Higher first. */
  weight: number;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** `today` is the business day (YYYY-MM-DD); `now` for "overdue". */
export function buildBriefing(app: AppSnapshot, proactive: CleoConfig["proactive"], opts: { today: string; now?: number; staff?: "admin" | "coach" | "finance" }): BriefingItem[] {
  if (!proactive.briefing) return [];
  const now = opts.now ?? Date.now();
  const items: BriefingItem[] = [];
  const unread = app.unread.filter((u) => u.count > 0);
  if (proactive.messages && unread.length) {
    const oldest = unread.reduce((a, b) => (a.lastAt < b.lastAt ? a : b));
    const hours = Math.max(0, Math.round((now - Date.parse(oldest.lastAt)) / 3_600_000));
    items.push({
      key: "messages",
      title: `${plural(unread.length, "client")} waiting on a reply`,
      detail: hours >= 12 ? `The longest has waited about ${hours} hours.` : "All from the last few hours.",
      href: "/admin/messages",
      ask: "Who's waiting on a reply from me, and what do they need?",
      weight: 50 + Math.min(hours, 48),
    });
  }
  if (proactive.reviews && app.reviews.length) {
    items.push({
      key: "reviews",
      title: `${plural(app.reviews.length, "check-in or form", "check-ins and forms")} to review`,
      detail: app.reviews.some((r) => r.priority === "high" || r.priority === "urgent") ? "At least one is marked high priority." : "Waiting on your review.",
      href: "/admin/forms?tab=submissions&status=to_review",
      ask: "Summarize the check-ins waiting for my review, most urgent first.",
      weight: 40 + app.reviews.length,
    });
  }
  if (proactive.leads && opts.staff !== "coach") {
    const fresh = app.applications.filter((a) => a.submittedAt && now - Date.parse(a.submittedAt) < 7 * 86_400_000 && !/declin|archiv|lost|won|approved|client/i.test(a.status ?? ""));
    if (fresh.length) {
      items.push({
        key: "leads",
        title: `${plural(fresh.length, "new coaching application")} this week`,
        detail: fresh.some((a) => /hot/i.test(a.temperature ?? "")) ? "One or more is hot." : "Worth a reply while they're interested.",
        href: "/admin/leads",
        ask: "Which coaching applications should I follow up on first, and what should I say?",
        weight: 45 + fresh.length,
      });
    }
  }
  if (proactive.tasks) {
    const due = app.tasks.filter((t) => t.dueAt && t.dueAt.slice(0, 10) <= opts.today);
    if (due.length) {
      const overdue = due.filter((t) => t.dueAt!.slice(0, 10) < opts.today).length;
      items.push({
        key: "tasks",
        title: `${plural(due.length, "task")} due${overdue ? ` (${overdue} overdue)` : " today"}`,
        detail: due.slice(0, 2).map((t) => t.title).join(" · "),
        href: "/admin/tasks",
        ask: "What's on my task list today, and what should I do first?",
        weight: 30 + overdue * 5,
      });
    }
  }
  if (proactive.sessions) {
    const todays = app.appointments.filter((a) => a.startsAt.slice(0, 10) === opts.today && Date.parse(a.startsAt) > now);
    if (todays.length) {
      items.push({
        key: "sessions",
        title: `${plural(todays.length, "appointment")} still to come today`,
        detail: todays.slice(0, 2).map((a) => a.title ?? a.who ?? a.type ?? "Appointment").join(" · "),
        href: "/admin/calendar",
        ask: "What's left on my calendar today, and is there anything I should prepare?",
        weight: 35,
      });
    }
  }
  if (proactive.alerts && app.alerts.open > 0 && opts.staff === "admin") {
    items.push({
      key: "alerts",
      title: `${plural(app.alerts.open, "open app alert")}`,
      detail: app.alerts.latest[0]?.message?.slice(0, 80) ?? "Something in the app needs a look.",
      href: "/admin/support-alerts",
      ask: "What are the open app alerts about, and do any need me?",
      weight: 20 + app.alerts.open,
    });
  }
  return items.sort((a, b) => b.weight - a.weight).slice(0, 5);
}
