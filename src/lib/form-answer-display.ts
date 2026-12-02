/**
 * How one answer reads in the coach's review (pure, tested in
 * form-answer-display.test.ts): by what it is, never one generic box. Short
 * facts (a number, a choice, a date, a rating) sit in a compact grid; words
 * read as a paragraph; lists as chips; a signature as who signed and when;
 * files and videos are the media strip's. formAnswerText stays the one plain
 * reading, so a change since their last response is judged the same way the
 * chat card and the AI read the answer.
 */
import { formAnswerText, type FormAnswerRow } from "@/lib/form-answer-text";

export type DisplayQuestion = {
  id: string;
  label: string;
  question_type?: string | null;
  order_index?: number | null;
  options?: unknown;
  validation?: unknown;
  archived_at?: string | null;
};

export type AnswerDisplay =
  | { kind: "fact"; text: string }
  | { kind: "scale"; value: number; max: number }
  | { kind: "chips"; items: string[] }
  | { kind: "text"; text: string }
  | { kind: "signature"; name: string; at: string | null; image: string | null }
  | { kind: "sets"; rows: Array<{ label: string; weight: string; reps: string; rpe: string }> }
  | { kind: "media" };

export const MEDIA_TYPES = new Set(["file", "video", "image"]);
/** Short enough to sit in the facts grid beside another answer. */
const FACT_MAX = 48;

function valid(q: DisplayQuestion): Record<string, any> {
  return q.validation && typeof q.validation === "object" ? (q.validation as Record<string, any>) : {};
}

export function sliderMax(q: DisplayQuestion): number {
  const v = valid(q);
  const max = Number(v.max);
  return Number.isFinite(max) && max > 0 ? max : 10;
}

/** What an answer is, for the review. Null when nothing was answered. */
export function answerDisplay(q: DisplayQuestion, a: FormAnswerRow | null | undefined): AnswerDisplay | null {
  const t = q.question_type ?? "";
  if (MEDIA_TYPES.has(t)) return { kind: "media" };
  if (!a) return null;
  const j = a.value_json as any;
  if (t === "signature" || t === "acknowledgement") {
    if (!j || typeof j !== "object" || Array.isArray(j)) {
      const text = formAnswerText(a).trim();
      return text ? { kind: "fact", text } : null;
    }
    const name = typeof j.name === "string" ? j.name.trim() : "";
    const agreed = j.agreed === true || !!name;
    if (!agreed) return null;
    return { kind: "signature", name: name || "Agreed", at: typeof j.at === "string" ? j.at : null, image: typeof j.image === "string" && j.image.startsWith("data:image/") ? j.image : null };
  }
  if (t === "sets") {
    const rows = Array.isArray(j) ? j : [];
    const shown = rows
      .map((r: any, i: number) => ({
        label: typeof r?.label === "string" && r.label.trim() ? r.label.trim() : `Set ${i + 1}`,
        weight: r?.weight != null && String(r.weight).trim() !== "" ? `${r.weight}${r.unit ? ` ${r.unit}` : ""}` : "",
        reps: r?.reps != null ? String(r.reps).trim() : "",
        rpe: r?.rpe != null ? String(r.rpe).trim() : "",
      }))
      .filter((r) => r.weight || r.reps || r.rpe);
    return shown.length ? { kind: "sets", rows: shown } : null;
  }
  if (t === "rating" || t === "slider") {
    const n = Number(a.value_number ?? a.value_text);
    if (!Number.isFinite(n) || (a.value_number == null && !String(a.value_text ?? "").trim())) return null;
    return { kind: "scale", value: n, max: t === "rating" ? 10 : sliderMax(q) };
  }
  if (Array.isArray(j) && (t === "multi_choice" || t === "ranking" || t === "competitions")) {
    const text = formAnswerText(a).trim();
    if (!text) return null;
    if (t === "multi_choice") return { kind: "chips", items: j.map((x: unknown) => String(x)).filter(Boolean) };
    return { kind: "text", text };
  }
  const text = formAnswerText(a).trim();
  if (!text) return null;
  if (t === "long_text" || text.length > FACT_MAX || text.includes("\n")) return { kind: "text", text };
  return { kind: "fact", text };
}

/** "Changed since their last response": the plain readings differ and the earlier one said something. */
export function answerChange(cur: FormAnswerRow | null | undefined, prev: FormAnswerRow | null | undefined): { was: string } | null {
  if (!prev) return null;
  const before = formAnswerText(prev).trim();
  const now = formAnswerText(cur).trim();
  if (!before || before === now) return null;
  return { was: before.length > 80 ? `${before.slice(0, 79)}…` : before };
}

export type ReviewBlock =
  | { kind: "heading"; id: string; label: string }
  | { kind: "facts"; items: Array<{ q: DisplayQuestion; d: AnswerDisplay; a: FormAnswerRow | null }> }
  | { kind: "one"; q: DisplayQuestion; d: AnswerDisplay; a: FormAnswerRow | null };

/**
 * The review laid out by purpose, in form order: consecutive short facts
 * grouped into one compact grid, everything else on its own; a heading only
 * when something under it was answered; a media question only with a file.
 */
export function reviewBlocks(
  questions: DisplayQuestion[],
  answers: FormAnswerRow[],
  hasFiles: (questionId: string) => boolean,
): ReviewBlock[] {
  const byQ = new Map(answers.map((a) => [a.question_id, a]));
  const ordered = [...questions]
    .filter((q) => !q.archived_at || byQ.has(q.id) || hasFiles(q.id))
    .sort((a, b) => (a.order_index ?? 9999) - (b.order_index ?? 9999));
  const out: ReviewBlock[] = [];
  let pendingHeading: ReviewBlock | null = null;
  for (const q of ordered) {
    if (q.question_type === "info") { pendingHeading = { kind: "heading", id: q.id, label: q.label }; continue; }
    const a = byQ.get(q.id) ?? null;
    const d = answerDisplay(q, a);
    if (!d) continue;
    if (d.kind === "media" && !hasFiles(q.id)) continue;
    if (pendingHeading) { out.push(pendingHeading); pendingHeading = null; }
    const last = out[out.length - 1];
    if (d.kind === "fact" || d.kind === "scale") {
      if (last && last.kind === "facts") last.items.push({ q, d, a });
      else out.push({ kind: "facts", items: [{ q, d, a }] });
    } else {
      out.push({ kind: "one", q, d, a });
    }
  }
  return out;
}
