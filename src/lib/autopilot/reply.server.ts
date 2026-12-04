/**
 * The check-in reply's versions and Re-create (Nov 25 2026). The first
 * version is the recap's own suggested reply (written in the same call as the
 * recap, from the week's autopilot assessment, in the coach's saved voice:
 * My Voice, `voicePromptForClient`; no second voice profile). Re-create
 * writes new wording only, from what's stored: the assessment (or, for an
 * older check-in, the recap), the client's answers and the current wording,
 * with an optional style (Make shorter / More like me / More direct / More
 * supportive / Custom). Every version is kept (`autopilot_reply_versions`,
 * append-only: a version's words are never rewritten), the newest becomes the
 * card's suggested reply, and nothing already sent in the chat is touched.
 * Server only.
 */
import { assessmentForReply } from "@/lib/autopilot/assess";
import { fitReply, replyKindFor, replyLengthRule, styleInstruction, type ReplyStyle } from "@/lib/autopilot/reply";
import { wordCount } from "@/lib/autopilot/publish";
import type { AutopilotAssessment } from "@/lib/autopilot/types";

type Db = any;

export type ReplyVersion = {
  id: string;
  version_no: number;
  style: ReplyStyle;
  custom_note: string | null;
  body: string;
  words: number;
  model: string | null;
  status: "draft" | "sent" | "discarded";
  created_at: string;
};

async function available(sb: Db): Promise<boolean> {
  const { error } = await sb.from("autopilot_reply_versions").select("id").limit(1);
  return !error;
}

export async function recordReplyVersion(
  sb: Db,
  x: { clientId: string; checkinId: string; decisionId: string | null; body: string; style: ReplyStyle; customNote?: string | null; model: string | null; usage: { input: number | null; output: number | null } | null; userId: string | null },
): Promise<ReplyVersion | null> {
  if (!(await available(sb))) return null;
  const { data: last } = await sb.from("autopilot_reply_versions").select("version_no, body").eq("checkin_id", x.checkinId).order("version_no", { ascending: false }).limit(1).maybeSingle();
  // the same words again (a recap redone to the same answer) aren't a new version
  if (last && last.body === x.body) return null;
  const { data, error } = await sb
    .from("autopilot_reply_versions")
    .insert({
      client_id: x.clientId,
      checkin_id: x.checkinId,
      decision_id: x.decisionId,
      version_no: (last?.version_no ?? 0) + 1,
      style: x.style,
      custom_note: x.customNote ?? null,
      body: x.body,
      words: wordCount(x.body),
      model: x.model,
      input_tokens: x.usage?.input ?? null,
      output_tokens: x.usage?.output ?? null,
      created_by: x.userId,
    })
    .select("*")
    .single();
  if (error) return null;
  return data as ReplyVersion;
}

export async function listReplyVersions(sb: Db, checkinId: string): Promise<ReplyVersion[]> {
  if (!(await available(sb))) return [];
  const { data } = await sb.from("autopilot_reply_versions").select("id, version_no, style, custom_note, body, words, model, status, created_at").eq("checkin_id", checkinId).order("version_no", { ascending: false }).limit(30);
  return (data ?? []) as ReplyVersion[];
}

/** The stored decision read back as an assessment, for the reply writer. */
export function assessmentFromRow(row: any): AutopilotAssessment {
  return {
    category: row.category,
    headline: row.headline,
    rationale: row.rationale ?? "",
    expected: row.expected_outcome ?? null,
    reassessOn: row.reassess_on,
    evidence: row.evidence ?? [],
    protections: row.protected ?? [],
    missing: row.missing ?? [],
    domains: row.domains,
  };
}

/** Private, deterministic wording for an in-app starter. No model or external data transfer. */
function localReplyStarter(a: any, answers: Record<string, unknown>, current: string): string {
  const win = typeof answers.win === "string" ? answers.win.trim().slice(0, 240) : "";
  const training = Number(answers.training_rating);
  const nutrition = Number(answers.nutrition_rating);
  const strengths = [training >= 4 && training <= 5 ? "training" : "", nutrition >= 4 && nutrition <= 5 ? "nutrition" : ""].filter(Boolean);
  const detail = strengths.length ? ` Good work with your ${strengths.join(" and ")} this week.` : "";
  const specific = win ? ` You mentioned “${win}” — that's worth building on.` : detail;
  const pain = Array.isArray(a.red_flags) && a.red_flags.length > 0;
  const help = typeof answers.help === "string" && Boolean(answers.help.trim());
  const goal = Array.isArray(a.goals) && a.goals.length > 0;
  const questions = pain
    ? ["How is the pain feeling now, and is it limiting your training?", "Can you update me on the pain and what movements are affected?", "How has the pain changed since your check-in?"]
    : help
      ? ["What's the biggest thing you need my help with this week?", "What would make the issue you flagged easier to manage this week?", "Let's narrow down what you need most from me this week."]
      : goal
        ? ["What's one action you can take toward your goal this week?", "How are you planning to work toward that goal this week?", "What's the first step toward the goal you set?"]
        : ["What helped things go well, and what can we carry into next week?", "Is there anything you want us to adjust or focus on this week?", "What's one thing you want to keep consistent this coming week?"];
  const variants = [
    `Appreciate the update.${specific}${detail && win ? detail : ""} ${questions[0]}`,
    `Thanks for the check-in.${detail}${win ? specific : ""} ${questions[1]}`,
    `Good to hear from you.${specific} ${questions[2]}`,
  ];
  const next = variants.indexOf(current);
  return variants[(next + 1) % variants.length];
}

/** New wording for a check-in's reply; the facts and decision stay as they were. */
export async function recreateReply(sb: Db, x: { checkinId: string; style: ReplyStyle; custom?: string | null; userId: string }): Promise<{ version: ReplyVersion | null; body: string }> {
  const { data: row } = await sb.from("messenger_checkins").select("id, client_id, task_type, answers, ai_analysis, status").eq("id", x.checkinId).maybeSingle();
  if (!row) throw new Error("Check-in not found.");
  if (row.status !== "completed") throw new Error("This check-in hasn't been submitted.");
  // The client's answers go to OpenAI only with their permission (5.1.2(i), src/lib/ai-consent). Without it
  // (or when it can't be read: fails closed) no new wording is written, nothing reaches the client, and the
  // check-in's card says why (`ai_error`, like a recap that couldn't be written).
  const { clientAllowsAi, AiConsentError } = await import("@/lib/ai-consent/consent.server");
  const consent = await clientAllowsAi(row.client_id);
  if (!consent.ok && row.ai_analysis?.source === "in_app" && x.style === "redo") {
    const a = row.ai_analysis;
    const current = String(a.suggested_response ?? "").trim();
    const body = localReplyStarter(a, row.answers ?? {}, current);
    const prior = await listReplyVersions(sb, x.checkinId);
    if (!prior.length && current) {
      await recordReplyVersion(sb, { clientId: row.client_id, checkinId: x.checkinId, decisionId: null, body: current, style: "initial", model: null, usage: null, userId: null });
    }
    const version = await recordReplyVersion(sb, { clientId: row.client_id, checkinId: x.checkinId, decisionId: null, body, style: "redo", model: null, usage: null, userId: x.userId });
    const { error } = await sb.from("messenger_checkins").update({
      ai_analysis: { ...a, suggested_response: body },
      ai_error: null,
      updated_at: new Date().toISOString(),
    }).eq("id", x.checkinId);
    if (error) throw new Error(error.message);
    return { version, body };
  }
  if (!consent.ok) {
    const { coachConsentMessage } = await import("@/lib/ai-consent/consent");
    const words = coachConsentMessage(consent.name);
    await sb.from("messenger_checkins").update({ ai_error: words, updated_at: new Date().toISOString() }).eq("id", x.checkinId);
    throw new AiConsentError(words);
  }
  const a = row.ai_analysis ?? {};
  const current = String(a.suggested_response ?? "").trim();
  const { data: dec } = await sb.from("autopilot_decisions").select("*").eq("checkin_id", x.checkinId).maybeSingle();
  const assessment = dec ? assessmentFromRow(dec) : null;
  const protectedDecision = !!assessment && (assessment.category === "intervene" || assessment.protections.length > 0);
  const kind = replyKindFor({ taskType: row.task_type, redFlags: Array.isArray(a.red_flags) ? a.red_flags.length : 0, protectedDecision, helpAsked: !!String(row.answers?.help ?? "").trim() });

  const { voicePromptForClient } = await import("@/lib/coach-voice.functions");
  const { askRoute } = await import("@/lib/ai/route-call.server");
  const { casualize } = await import("@/lib/coach-voice");
  const voice = await voicePromptForClient(sb, row.client_id);
  const system = [
    "You rewrite a strength and nutrition coach's reply to a client's check-in. Wording only: keep every fact, number and decision exactly as given, add nothing new.",
    replyLengthRule(kind),
    styleInstruction(x.style, x.custom),
    "Use the client’s actual wins, concerns and goals when available; avoid generic praise or questions they already answered. Write a genuinely different draft from the current wording without inventing facts.",
    "Never diagnose. Never promise a plan change the assessment doesn't say was published.",
    voice,
    "Return only the reply text, no quotes, no preamble.",
  ].join("\n\n");
  const recap = [
    a.summary ? `Recap: ${a.summary}` : "",
    Array.isArray(a.wins) && a.wins.length ? `Wins: ${a.wins.join("; ")}` : "",
    Array.isArray(a.focus) && a.focus.length ? `Focus: ${a.focus.join("; ")}` : "",
    Array.isArray(a.goals) && a.goals.length ? `Goals: ${a.goals.join("; ")}` : "",
    Array.isArray(a.red_flags) && a.red_flags.length ? `Red flags: ${a.red_flags.join("; ")}` : "",
  ].filter(Boolean);
  const answers = Object.entries(row.answers ?? {})
    .filter(([, v]) => v != null && v !== "" && (!Array.isArray(v) || v.length))
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : String(v)}`)
    .slice(0, 30)
    .join("\n");
  const prompt = [
    assessment ? assessmentForReply(assessment) : "",
    recap.join("\n"),
    "CLIENT ANSWERS:",
    answers,
    current ? `CURRENT WORDING:\n${current}` : "",
    "Write the new version.",
  ]
    .filter(Boolean)
    .join("\n\n");
  const result = await askRoute("coach_write", { system, prompt, timeoutMs: 45_000, tag: "checkin_recreate" }, { sb, openaiOnly: true });
  const body = fitReply(casualize(String(result.text ?? "").replace(/^["']|["']$/g, "").trim()), kind);
  if (!body) throw new Error("No new wording came back. Try again in a minute.");
  const style = x.style === "initial" ? "redo" : x.style;
  // the first version (if the recap was written before versions were kept) goes on record first
  const prior = await listReplyVersions(sb, x.checkinId);
  if (!prior.length && current) await recordReplyVersion(sb, { clientId: row.client_id, checkinId: x.checkinId, decisionId: dec?.id ?? null, body: current, style: "initial", model: null, usage: null, userId: null });
  const version = await recordReplyVersion(sb, { clientId: row.client_id, checkinId: x.checkinId, decisionId: dec?.id ?? null, body, style, customNote: x.style === "custom" ? x.custom ?? null : null, model: result.model, usage: { input: result.usage?.input ?? null, output: result.usage?.output ?? null }, userId: x.userId });
  // the card shows the newest wording (the recap's facts are untouched)
  const { error: saveError } = await sb.from("messenger_checkins").update({ ai_analysis: { ...a, suggested_response: body }, ai_error: null, updated_at: new Date().toISOString() }).eq("id", x.checkinId);
  if (saveError) throw new Error(saveError.message);
  if (dec?.id) {
    const { addUsage } = await import("@/lib/autopilot/cost");
    await sb.from("autopilot_decisions").update({ cost: addUsage(dec.cost, { model: result.model, input: result.usage?.input ?? null, output: result.usage?.output ?? null }) }).eq("id", dec.id);
  }
  return { version, body };
}

/** Show an earlier version again (it becomes the card's suggested reply; nothing is deleted). */
export async function pickReplyVersion(sb: Db, x: { checkinId: string; versionId: string }) {
  const { data: v } = await sb.from("autopilot_reply_versions").select("body, checkin_id").eq("id", x.versionId).maybeSingle();
  if (!v || v.checkin_id !== x.checkinId) throw new Error("That version wasn't found.");
  const { data: row } = await sb.from("messenger_checkins").select("ai_analysis").eq("id", x.checkinId).maybeSingle();
  await sb.from("messenger_checkins").update({ ai_analysis: { ...(row?.ai_analysis ?? {}), suggested_response: v.body }, updated_at: new Date().toISOString() }).eq("id", x.checkinId);
  return { body: v.body as string };
}
