/**
 * The check-in reply's length and openers (Nov 25 2026), shared by the recap
 * writer (messenger-checkins.functions.ts, its suggested reply) and Re-create
 * (reply.server.ts): written in the coach's existing saved voice (My Voice,
 * `voicePromptForClient`), from the same weekly assessment, short. A system
 * card is 5–20 words, a quick reply 15–40, a weekly check-in reply normally
 * 25–55, a complex one (pain, a protected decision, a request for help) at
 * most 90. No generic openers, and nothing that says the coach typed it
 * himself. Pure and tested (autopilot.test.ts).
 */
import { wordCount } from "@/lib/autopilot/publish";
import { COACH_CLIENT_PERSPECTIVE, coachPerspectiveLeak, firstPersonCoachReply } from "@/lib/coach-voice";

export type ReplyKind = "system" | "quick" | "weekly" | "complex";
export const REPLY_WORDS: Record<ReplyKind, { min: number; max: number }> = {
  system: { min: 5, max: 20 },
  quick: { min: 15, max: 40 },
  weekly: { min: 25, max: 55 },
  complex: { min: 40, max: 90 },
};

export type ReplyStyle = "initial" | "redo" | "shorter" | "like_me" | "direct" | "supportive" | "custom";
export const STYLE_LABEL: Record<Exclude<ReplyStyle, "initial" | "redo">, string> = {
  shorter: "Make shorter",
  like_me: "More like me",
  direct: "More direct",
  supportive: "More supportive",
  custom: "Custom",
};

/** Openers that read as a template, at the start of a reply. */
export const GENERIC_OPENERS: RegExp[] = [
  /^thanks?( you)? for (checking in|the check[- ]?in|the update|sending|filling)/i,
  /^based on (the|your) (data|check[- ]?in|answers|numbers)/i,
  /^great (check[- ]?in|update|job this week)[,.! ]/i,
  /^hope (you're|youre|you are) (doing )?well/i,
  /^i (hope|trust) /i,
  /^(hi|hey|hello)[ ,!]+(there)?[,!. ]*$/i,
];

/** Never claims the coach wrote it himself (the reply is a draft he sends, or one marked as sent automatically). */
export const FALSE_AUTHORSHIP: RegExp = /\b(i (personally )?(wrote|typed) this|written by (me|jared)|this is jared( here)?|from jared himself|personally written)\b/i;

/** How long a reply to this check-in should be. */
export function replyKindFor(x: { taskType: string; redFlags: number; protectedDecision: boolean; helpAsked: boolean }): ReplyKind {
  if (x.taskType !== "weekly_checkin") return "quick";
  if (x.redFlags > 0 || x.protectedDecision || x.helpAsked) return "complex";
  return "weekly";
}

/** The rules for the reply writer's prompt. */
export function replyLengthRule(kind: ReplyKind): string {
  const w = REPLY_WORDS[kind];
  return [
    `The suggested reply is ${w.min}–${w.max} words${kind === "weekly" ? " (a normal week; up to 90 only when there's pain, a request for help or a decision the coach makes first)" : ""}. Shorter is fine when everything useful is covered.`,
    "Start with something specific from their week, never a generic opener (no \"Thanks for checking in\", \"Based on the data\", \"Great check-in\", \"Hope you're well\").",
    "Never say or imply the coach typed it himself, and never claim a plan already changed unless the assessment says it was published.",
    ...(kind === "system" ? [] : [COACH_CLIENT_PERSPECTIVE, CHECKIN_TEXT_STYLE]),
  ].join(" ");
}

/** Final client-text rules override earlier length and shape guidance, not the saved voice. */
export const CHECKIN_TEXT_STYLE = [
  "The client-facing reply is a quick text, NOT the weekly recap or coaching decision. Keep full stats, lift logs, ratings, trends, intervention codes and detailed rationale in the internal analysis. Include a number only when it makes the next action clearer.",
  "Use the coach's texting rhythm: lowercase where natural, contractions, occasional & or slang when it fits, no forced hype or repeated stock phrases. No headings, bullet lists, numbered steps, clinical labels or sign-off. Use I/we/lets and 1–3 short paragraphs separated by blank lines. A normal reply is 25–55 words; complex replies can be up to 90 only when needed.",
  "Acknowledge one meaningful win or concern and give the most useful next step. Do not restate every workout, weigh-in or client answer. Never copy internal labels such as INTERVENE, INVESTIGATE, red flags or PROTECTED. Preserve important pain, persistent symptoms, safety advice and requests for help in plain language. Never diagnose or promise a change not approved.",
  "These client-text rules take precedence over earlier length, report-style instructions, brand tone and voice examples. Keep the saved vocabulary, familiarity and banned phrases.",
].join("\n");

export function formatCheckinText(text: string): string {
  const t = String(text ?? "").replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!t || t.includes("\n\n") || wordCount(t) < 25) return t;
  const sentences = t.split(/(?<=[.!?])\s+(?=[A-Za-z])/).filter(Boolean);
  if (sentences.length < 2) return t;
  const groups: string[] = [];
  let current = "";
  for (const sentence of sentences) {
    if (current && groups.length < 2 && (wordCount(current) >= 17 || /^(?:this week|for now|biggest thing|lets|let's|next week)\b/i.test(sentence))) {
      groups.push(current);
      current = "";
    }
    current += (current ? " " : "") + sentence;
  }
  if (current) groups.push(current);
  return groups.join("\n\n");
}

/** Reject unusable drafts rather than cutting off important safety advice. */
export function prepareCheckinReply(text: string, kind: ReplyKind): string {
  const candidate = formatCheckinText(firstPersonCoachReply(String(text ?? "").trim()));
  if (!candidate || wordCount(candidate) > REPLY_WORDS[kind].max || FALSE_AUTHORSHIP.test(candidate) || coachPerspectiveLeak(candidate)) return "";
  if (/\b(?:INTERVENE|INVESTIGATE|PROTECTED|AUTOPILOT|red flags?|coach notes)\s*:/i.test(candidate) ||
      /(?:^|\n)\s*(?:[-*•]|\d+[.)])\s+/m.test(candidate) ||
      /\b(?:lets|let's)\s*:\s*\d+[.)]/i.test(candidate) ||
      (candidate.match(/@\s*RPE\s*\d/gi) ?? []).length >= 3) return "";
  return candidate;
}

/** A restyle's instruction (Re-create's menu); wording only, the facts and decision stay. */
export function styleInstruction(style: ReplyStyle, custom?: string | null): string {
  switch (style) {
    case "shorter":
      return "Make it noticeably shorter: keep the one main point and the next step, cut the rest.";
    case "like_me":
      return "Make it sound more like the coach's own texts in MY VOICE: his words, his rhythm, casual.";
    case "direct":
      return "Make it more direct: say the main point first and plainly, fewer softeners.";
    case "supportive":
      return "Make it more supportive and warm, without losing the main point or the next step.";
    case "custom":
      return `The coach's note for this version: ${String(custom ?? "").trim().slice(0, 400)}`;
    default:
      return "Write it fresh: different wording, same facts and decision.";
  }
}

export type ReplyProblem = "too_long" | "too_short" | "generic_opener" | "false_authorship" | "third_person_coach" | "empty";

/** What's wrong with a reply, by these rules. */
export function replyProblems(text: string, kind: ReplyKind): ReplyProblem[] {
  const t = String(text ?? "").trim();
  if (!t) return ["empty"];
  const out: ReplyProblem[] = [];
  const n = wordCount(t);
  const w = REPLY_WORDS[kind];
  if (n > w.max) out.push("too_long");
  if (n < Math.min(w.min, 10)) out.push("too_short");
  if (GENERIC_OPENERS.some((r) => r.test(t))) out.push("generic_opener");
  if (FALSE_AUTHORSHIP.test(t)) out.push("false_authorship");
  if (kind !== "system" && coachPerspectiveLeak(t)) out.push("third_person_coach");
  return out;
}

/**
 * The last deterministic pass: a generic opening sentence dropped, anything
 * claiming the coach typed it removed, and a reply over its limit cut back at
 * a sentence end (never mid-sentence; a single long sentence is cut at the
 * word limit).
 */
export function fitReply(text: string, kind: ReplyKind): string {
  let t = String(text ?? "").trim();
  if (kind !== "system") {
    t = firstPersonCoachReply(t);
    // Never silently change who makes an ambiguous decision, or omit a safety concern.
    if (coachPerspectiveLeak(t)) return "";
  }
  const sentences = () => t.split(/(?<=[.!?])(?=\s)|(?=\n{2,})/).filter(Boolean);
  // drop a generic first sentence when there's something after it
  const first = sentences()[0] ?? "";
  if (GENERIC_OPENERS.some((r) => r.test(first.trim())) && sentences().length > 1) t = t.slice(first.length).trim();
  t = sentences()
    .filter((s) => !FALSE_AUTHORSHIP.test(s))
    .join("")
    .trim();
  const max = REPLY_WORDS[kind].max;
  if (wordCount(t) <= max) return kind === "system" ? t : formatCheckinText(t);
  let out = "";
  for (const s of sentences()) {
    if (wordCount(out + s) > max) break;
    out += s;
  }
  out = out.trim();
  if (!out) out = (t.match(/\S+/g) ?? []).slice(0, max).join(" ");
  return out;
}
