/**
 * The check-in reply's versions and Re-create (Nov 25 2026). The first
 * version is the recap's own suggested reply (written in the same call as the
 * recap, from the week's autopilot assessment, in the coach's saved voice:
 * My Voice, `voicePromptForClient`; no second voice profile). Re-create
 * refreshes the original check-in's dated workout and weight records before
 * writing from the stored assessment, answers and current wording,
 * with an optional style (Make shorter / More like me / More direct / More
 * supportive / Custom). Every version is kept (`autopilot_reply_versions`,
 * append-only: a version's words are never rewritten), the newest becomes the
 * card's suggested reply, and nothing already sent in the chat is touched.
 * Server only.
 */
import { assessmentForReply } from "@/lib/autopilot/assess";
import { CHECKIN_TEXT_STYLE, prepareCheckinReply, replyKindFor, replyLengthRule, styleInstruction, type ReplyStyle } from "@/lib/autopilot/reply";
import { wordCount } from "@/lib/autopilot/publish";
import { internalCheckinReply } from "@/lib/autopilot/internal-reply";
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

/** Refresh the original week's records and rewrite the reply without applying coaching decisions. */
export async function recreateReply(sb: Db, x: { checkinId: string; style: ReplyStyle; custom?: string | null; userId: string }): Promise<{ version: ReplyVersion | null; body: string }> {
  const { data: row, error } = await sb.from("messenger_checkins").select("id, client_id, task_type, answers, ai_analysis, ai_status, ai_error, status, updated_at, occurrence_id, created_at, submitted_at, context_snapshot").eq("id", x.checkinId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!row) throw new Error("Check-in not found.");
  if (row.status !== "completed") throw new Error("This check-in hasn't been submitted.");
  const old = row.ai_analysis ?? {};
  const repairRecap = row.ai_status === "failed" && !String(old.suggested_response ?? "").trim();
  const a = repairRecap
    ? (await import("@/lib/messenger-checkins.functions")).inAppRecap(row.task_type, row.answers ?? {}).ai_analysis
    : old;
  const current = String(a.suggested_response ?? "").trim();
  const fresh = row.task_type === "weekly_checkin"
    ? await (await import("@/lib/messenger-checkins.functions")).refreshCheckinContextSnapshot(sb, row)
    : null;
  const training = fresh as any;
  const hasVerifiedSchedule = training?.workout_schedule_source === "canonical" || training?.workout_schedule_source === "legacy";
  const allTrainingDone = hasVerifiedSchedule && Number(training.planned_workouts_this_checkin_period) > 0
    && training.completed_workouts_this_checkin_period === training.planned_workouts_this_checkin_period;
  // Full adherence is a verified win, not something the model may omit or infer.
  const trainingWin = allTrainingDone ? "Nice work getting all your training days in!" : "";
  const withTrainingWin = (draft: string) => trainingWin && draft ? `${trainingWin}\n\n${draft}` : draft;
  const { data: dec } = await sb.from("autopilot_decisions").select("*").eq("checkin_id", x.checkinId).maybeSingle();
  const assessment = dec ? assessmentFromRow(dec) : null;
  const protectedDecision = !!assessment && (assessment.category === "intervene" || assessment.protections.length > 0);
  const kind = replyKindFor({ taskType: row.task_type, redFlags: Array.isArray(a.red_flags) ? a.red_flags.length : 0, protectedDecision, helpAsked: !!String(row.answers?.help ?? "").trim() });

  const { withInternalAiFallback } = await import("@/lib/ai-consent/execution.server");
  const { AiRouteUnavailable } = await import("@/lib/ai/ai-errors");
  const { voicePromptForClient, loadCoachVoice } = await import("@/lib/coach-voice.functions");
  const { body, model, usage } = await withInternalAiFallback<{ body: string; model: string | null; usage: { input: number | null; output: number | null } | null }>(async () => {
    const { askRoute } = await import("@/lib/ai/route-call.server");
    const { casualize } = await import("@/lib/coach-voice");
    const voice = await voicePromptForClient(sb, row.client_id);
    const system = [
      "You write a fresh strength and nutrition coach's reply to the original check-in. Preserve the coach's approved decision and meaningful safety advice. Use freshly verified dated app records for workout completion and bodyweight; they override older counts or trends in the saved recap, assessment or previous wording. Never use another week's data. Do not infer completed days from ratings or partial logs. If no verified schedule is available, do not claim full adherence. Omit report-only metrics and never invent facts.",
      trainingWin ? "The app separately adds an opening sentence recognizing that all scheduled training days were completed. Do not repeat or contradict that sentence. Focus on the other important concern, next step and safety advice." : "",
      replyLengthRule(kind),
      styleInstruction(x.style, x.custom),
      "Use the client’s actual wins, concerns and goals when available; avoid generic praise or questions they already answered. Write a genuinely different draft from the current wording without inventing facts.",
      "Never diagnose. Never promise a plan change the assessment doesn't say was published.",
      voice,
      CHECKIN_TEXT_STYLE,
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
      fresh ? `REFRESHED ORIGINAL CHECK-IN RECORDS (authoritative for workout completion and weight, use these dates only):\n${JSON.stringify(fresh)}` : "",
      assessment ? `STORED COACH DECISION (preserve safety and approved action; older factual counts are not authoritative):\n${assessmentForReply(assessment)}` : "",
      recap.join("\n"),
      "CLIENT ANSWERS:",
      answers,
      current ? `PREVIOUS DRAFT (for avoiding repetition only, not a source of workout counts):\n${current}` : "",
      "Write the new version.",
    ]
      .filter(Boolean)
      .join("\n\n");
    let input = 0, output = 0;
    let hasInput = false, hasOutput = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await askRoute("coach_write", {
        system,
        prompt: attempt ? prompt + "\n\nWrite a genuinely different, shorter first-person text; retain important safety concerns and decisions. No report labels, lists or data dump." : prompt,
        timeoutMs: 45_000, tag: "checkin_recreate",
      }, { sb, scope: { clientId: row.client_id }, openaiOnly: true });
      if (result.usage?.input != null) { input += result.usage.input; hasInput = true; }
      if (result.usage?.output != null) { output += result.usage.output; hasOutput = true; }
      const body = withTrainingWin(prepareCheckinReply(casualize(String(result.text ?? "").replace(/^["']|["']$/g, "").trim()), kind));
      if (!body || body === current) continue;
      return { body, model: result.model, usage: { input: hasInput ? input : null, output: hasOutput ? output : null } };
    }
    throw new AiRouteUnavailable("No usable new wording came back.");
  }, async () => ({
    body: protectedDecision || (Array.isArray(a.red_flags) && a.red_flags.length > 0) ? "" : withTrainingWin(internalCheckinReply({
      answers: row.answers ?? {},
      current,
      style: x.style,
      custom: x.custom,
      voice: await loadCoachVoice(sb),
    })),
    model: null,
    usage: null,
  }));
  if (!body || body.trim() === current) throw new Error("No new wording is available from this check-in. Your current draft is kept; you can edit it directly.");
  const style = x.style === "initial" ? "redo" : x.style;
  // the first version (if the recap was written before versions were kept) goes on record first
  const prior = await listReplyVersions(sb, x.checkinId);
  if (!prior.length && current) await recordReplyVersion(sb, { clientId: row.client_id, checkinId: x.checkinId, decisionId: dec?.id ?? null, body: current, style: "initial", model: null, usage: null, userId: null });
  // Keep the check-in's original answers, decisions, version history and
  // previously sent messages. Save the fresh facts and draft together.
  let update = sb.from("messenger_checkins").update({
    ...(fresh ? { context_snapshot: { ...(row.context_snapshot ?? {}), ...fresh } } : {}),
    ai_analysis: { ...a, suggested_response: body, reply_source: model ? null : "in_app" },
    ...(repairRecap ? { ai_status: "ready" } : {}),
    ai_error: null,
    updated_at: new Date().toISOString(),
  }).eq("id", x.checkinId);
  if (row.updated_at) update = update.eq("updated_at", row.updated_at);
  const { data: saved, error: saveError } = await update.select("id").maybeSingle();
  if (saveError) throw new Error(saveError.message);
  if (!saved) throw new Error("This check-in changed while the reply was being written. Open the latest draft and try again.");
  const version = await recordReplyVersion(sb, { clientId: row.client_id, checkinId: x.checkinId, decisionId: dec?.id ?? null, body, style, customNote: x.style === "custom" ? x.custom ?? null : null, model, usage, userId: x.userId });
  if (dec?.id && model && usage) {
    const { addUsage } = await import("@/lib/autopilot/cost");
    await sb.from("autopilot_decisions").update({ cost: addUsage(dec.cost, { model, ...usage }) }).eq("id", dec.id);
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
