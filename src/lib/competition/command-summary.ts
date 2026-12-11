import { readSchedule } from "./event-timeline";
import { isMeetExecutionLive } from "./meet-day-mode";
import { addDays, type PrepItem } from "./prep-checklist";

export function meetDayEntry(meet: { status: string; meet_date: string; meet_end_date?: string | null; schedule: unknown }, today: string, hasAttempts: boolean) {
  if (meet.status !== "upcoming") return { state: "history", label: "Review competition results" } as const;
  if (isMeetExecutionLive(readSchedule(meet.schedule), hasAttempts, today, meet.meet_date)) {
    return { state: "live", label: "Resume Meet Day" } as const;
  }
  if (today >= meet.meet_date && today <= (meet.meet_end_date ?? meet.meet_date)) {
    return { state: "ready", label: "Open Meet Day" } as const;
  }
  return { state: "preview", label: "Preview Meet Day" } as const;
}

export function competitionCommand(input: {
  today: string;
  entry: ReturnType<typeof meetDayEntry>["state"];
  essentials: PrepItem[];
  forms: { status: string }[] | undefined;
  finalVersion?: number;
  sharedVersion?: number;
  hasDraft: boolean;
  hasLogin: boolean;
}) {
  const { essentials, forms, entry, finalVersion, sharedVersion, hasDraft, hasLogin, today } = input;
  const due = essentials.find(item => item.due <= addDays(today, 7));
  const review = forms?.filter(form => form.status === "needs_review").length ?? 0;
  const awaiting = forms?.filter(form => form.status === "awaiting" || form.status === "in_progress").length ?? 0;
  const plan = finalVersion != null
    ? sharedVersion === finalVersion ? `Final v${finalVersion} shared`
      : sharedVersion != null ? `Final v${finalVersion} private · Athlete has v${sharedVersion}` : `Final v${finalVersion} private`
    : hasDraft ? "Working strategy saved" : "Gameplan to prepare";
  const next = entry === "live" || entry === "ready" || entry === "history" ? "gameday"
    : review ? "forms"
    : due ? "preparation"
    : finalVersion == null || hasDraft || (hasLogin && finalVersion !== sharedVersion) ? "gameplan"
    : awaiting ? "forms" : "gameday";
  const label = next === "forms" ? review ? "Review athlete forms" : "Check pending forms"
    : next === "preparation" ? "Review essential preparation"
    : next === "gameplan" ? hasDraft && finalVersion != null ? "Review working changes"
      : finalVersion != null ? "Review sharing" : "Review gameplan"
    : null;
  return { next, label, plan: hasDraft && finalVersion != null ? `${plan} · New working changes` : plan, review, awaiting } as const;
}
