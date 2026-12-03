/**
 * One way of saying where a piece of work stands, shared by every task the app
 * runs for someone: Cleo's actions, generation runs and anything new that
 * works in steps. Pure.
 *
 * Nothing here makes a number up: a step is "done" only when the server said
 * so, a time left is only ever worked out from measured past runs of the same
 * work (`typicalDuration`), and a task is only "completed" once what it was
 * meant to change was read back from the database (`TaskVerification`).
 */

export type TaskStatus =
  | "pending"
  | "working"
  | "awaiting_approval"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled"
  | "declined"
  | "undone";

export type StepState = "pending" | "working" | "done" | "failed" | "skipped";

export type TaskStep = {
  key: string;
  label: string;
  state: StepState;
  startedAt?: string | null;
  doneAt?: string | null;
};

/** One thing a task changed, said for a person: "Bench Press: 3 x 8 → 4 x 6". */
export type TaskChange = {
  label: string;
  before?: string | null;
  after?: string | null;
  kind?: "added" | "removed" | "changed";
};

export type TaskCheck = { label: string; ok: boolean; detail?: string | null };

/**
 * What reading the database back after the work found.
 * - verified: everything it was meant to change is saved as intended.
 * - partial: some of it is saved, some isn't.
 * - failed: none of it is saved.
 * - unverifiable: it was handed to something outside the database (an email,
 *   a text) that confirms later; said as such, never as delivered.
 */
export type VerificationStatus = "verified" | "partial" | "failed" | "unverifiable";

export type TaskVerification = {
  status: VerificationStatus;
  checks: TaskCheck[];
  at: string;
};

/** A verification's status from its checks (empty = nothing could be checked). */
export function verificationFrom(checks: TaskCheck[], at = new Date().toISOString(), opts: { external?: boolean } = {}): TaskVerification {
  if (!checks.length) return { status: "unverifiable", checks, at };
  const ok = checks.filter((c) => c.ok).length;
  const status: VerificationStatus = ok === checks.length ? (opts.external ? "unverifiable" : "verified") : ok === 0 ? "failed" : "partial";
  return { status, checks, at };
}

/** Steps with the one at `index` working, the ones before it done and the rest pending. */
export function stepsAt(defs: Array<{ key: string; label: string }>, index: number, at = new Date().toISOString(), previous?: TaskStep[] | null): TaskStep[] {
  return defs.map((d, i) => {
    const prev = previous?.find((p) => p.key === d.key);
    if (i < index) return { ...d, state: "done", startedAt: prev?.startedAt ?? at, doneAt: prev?.doneAt ?? at };
    if (i === index) return { ...d, state: "working", startedAt: prev?.state === "working" ? prev.startedAt ?? at : at, doneAt: null };
    return { ...d, state: "pending", startedAt: null, doneAt: null };
  });
}

/** Every step done (a task that finished), or the working one failed. */
export function stepsFinished(steps: TaskStep[], outcome: "done" | "failed", at = new Date().toISOString()): TaskStep[] {
  if (outcome === "done") return steps.map((s) => ({ ...s, state: s.state === "skipped" ? "skipped" : "done", doneAt: s.doneAt ?? at, startedAt: s.startedAt ?? at }));
  let failed = false;
  return steps.map((s) => {
    if (s.state === "working" && !failed) {
      failed = true;
      return { ...s, state: "failed", doneAt: at };
    }
    return s;
  });
}

export type StepProgress = {
  done: number;
  total: number;
  /** The step being worked on now (or the one that failed), null when none. */
  current: TaskStep | null;
  /** 1-based position of `current`, else how many are done. */
  position: number;
};

export function stepProgress(steps: TaskStep[] | null | undefined): StepProgress {
  const list = (steps ?? []).filter((s) => s.state !== "skipped");
  const done = list.filter((s) => s.state === "done").length;
  const idx = list.findIndex((s) => s.state === "working" || s.state === "failed");
  return { done, total: list.length, current: idx >= 0 ? list[idx] : null, position: idx >= 0 ? idx + 1 : done };
}

/**
 * The usual length of a piece of work, from its own past runs: the median,
 * only when there are at least `min` of them (never a guess).
 */
export function typicalDuration(samplesMs: number[], min = 3): number | null {
  const xs = samplesMs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (xs.length < min) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
}

export type Eta =
  | { kind: "none" }
  | { kind: "left"; ms: number }
  /** Longer than usual: how long it has been going instead of a time left. */
  | { kind: "slow"; elapsedMs: number };

/**
 * Time left on a task from when it started and its measured usual length.
 * Past `slowFactor` × usual it says how long it's been, never a made-up time.
 */
export function etaFor(opts: { startedAt?: string | null; typicalMs: number | null; now?: number; slowFactor?: number }): Eta {
  const { typicalMs } = opts;
  const started = opts.startedAt ? Date.parse(opts.startedAt) : NaN;
  if (!typicalMs || !Number.isFinite(started)) return { kind: "none" };
  const elapsed = Math.max(0, (opts.now ?? Date.now()) - started);
  if (elapsed > typicalMs * (opts.slowFactor ?? 1.5)) return { kind: "slow", elapsedMs: elapsed };
  return { kind: "left", ms: Math.max(0, typicalMs - elapsed) };
}

/** "a few seconds", "about 20 s", "about 2 min". */
export function durationWords(ms: number): string {
  if (ms < 8_000) return "a few seconds";
  if (ms < 55_000) return `about ${Math.round(ms / 5_000) * 5} s`;
  const min = Math.round(ms / 60_000);
  return `about ${Math.max(1, min)} min`;
}

export function etaWords(eta: Eta): string | null {
  if (eta.kind === "left") return eta.ms < 2_000 ? "Almost done" : `${durationWords(eta.ms)} left`;
  if (eta.kind === "slow") return `Taking longer than usual (${durationWords(eta.elapsedMs).replace(/^about /, "")} so far)`;
  return null;
}

/** Cleo's card statuses (cleo_actions.status) as task statuses. */
export function cleoTaskStatus(status: string, undone = false): TaskStatus {
  if (undone) return "undone";
  switch (status) {
    case "proposed":
      return "pending";
    case "running":
      return "working";
    case "awaiting_approval":
      return "awaiting_approval";
    case "done":
      return "completed";
    case "partial":
      return "partial";
    case "failed":
      return "failed";
    case "declined":
      return "declined";
    default:
      return "cancelled";
  }
}

export function taskStatusWord(status: TaskStatus, approver = "the owner"): string {
  switch (status) {
    case "pending":
      return "Waiting for you";
    case "working":
      return "Working on it";
    case "awaiting_approval":
      return `Waiting on ${approver}`;
    case "completed":
      return "Completed";
    case "partial":
      return "Partly completed";
    case "failed":
      return "Didn't work";
    case "cancelled":
      return "Cancelled";
    case "declined":
      return `${approver} said no`;
    case "undone":
      return "Undone";
  }
}

/** The design system's meaning: green done, amber needs attention, red failed, neutral the rest. */
export function taskTone(status: TaskStatus): "positive" | "attention" | "negative" | "neutral" | "accent" {
  switch (status) {
    case "completed":
      return "positive";
    case "partial":
    case "awaiting_approval":
      return "attention";
    case "failed":
    case "declined":
      return "negative";
    case "pending":
      return "accent";
    default:
      return "neutral";
  }
}

export const TONE_CLASS: Record<ReturnType<typeof taskTone>, string> = {
  positive: "text-emerald-600 dark:text-emerald-400",
  attention: "text-amber-600 dark:text-amber-400",
  negative: "text-destructive",
  neutral: "text-muted-foreground",
  accent: "text-primary",
};

export function verificationWord(v: TaskVerification | null | undefined): string | null {
  if (!v) return null;
  switch (v.status) {
    case "verified":
      return "Checked: saved as intended";
    case "partial":
      return `Checked: ${v.checks.filter((c) => c.ok).length} of ${v.checks.length} saved`;
    case "failed":
      return "Checked: not saved";
    case "unverifiable":
      return "Sent; delivery is confirmed later";
  }
}
