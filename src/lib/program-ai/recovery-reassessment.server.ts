/** Bridge the existing recovery worker to the existing program editor.
 * The recovery feedback id is the draft id: retrying the same source cannot
 * create another turn. No program write or automatic approval happens here.
 */
import type { PainEntry } from "@/lib/pain/history";
import { recoveryReassessmentCandidates } from "./recovery-reassessment";
import { userHasFeature } from "@/lib/cleo-capabilities.server";

export async function queueRecoveryReassessment(admin: any, input: {
  clientId: string; coachId: string; feedbackId: string; mode: string;
  focus: PainEntry[]; history: PainEntry[]; today: string;
}): Promise<string | null> {
  if (input.mode !== "approval" && input.mode !== "automatic") return null;
  if (!input.focus.some(e => e.sameIssue && (e.change === "better" || e.change === "worse"))) return null;
  if (!await userHasFeature(admin, input.coachId, "assist.program_suggestions")) return null;
  const { data: allowed, error: permissionError } = await admin.rpc("program_intel_can_coach", { _user: input.coachId, _client: input.clientId });
  if (permissionError || !allowed) return null;
  const { clientAllowsAi } = await import("@/lib/ai-consent/consent.server");
  if (!(await clientAllowsAi(input.clientId)).ok) return null;
  const { data: applied, error: appliedError } = await admin.from("program_ai_edits")
    .select("id,applied_at").eq("client_id", input.clientId).eq("target_kind", "client")
    .eq("status", "applied").not("applied_at", "is", null)
    .order("applied_at", { ascending: false }).limit(1).maybeSingle();
  if (appliedError || !applied) return null;
  const candidates = recoveryReassessmentCandidates(input.focus, input.history, applied.applied_at);
  if (!candidates.length) return null;
  const { data: existing, error: existingError } = await admin.from("program_ai_edits")
    .select("id,status,result").eq("client_id", input.clientId).eq("target_kind", "client")
    .is("focus_block_id", null).in("status", ["pending", "running", "ready"])
    .gte("updated_at", new Date(Date.now() - 21 * 86_400_000).toISOString()).limit(50);
  if (existingError || (existing ?? []).some((e: any) => e.id === input.feedbackId || e.status !== "ready" || e.result?.changes?.some((c: any) => c.ok))) return null;
  const { data: blocks, error: blockError } = await admin.from("pl_blocks")
    .select("id").eq("client_id", input.clientId).eq("archived", false)
    .eq("client_visible", true).not("start_date", "is", null).lte("start_date", input.today)
    .or("end_date.is.null,end_date.gte." + input.today).limit(1);
  if (blockError || !blocks?.length) return null;
  const direction = candidates.map(e => e.region + (e.side ? " (" + e.side + ")" : "") + ": " + e.change + (e.score != null ? ", " + e.score + "/10" : "") + " on " + e.date).join("; ");
  const instruction = "Review the training program following new linked recovery feedback: " + direction +
    ". Compare the applied program edit on " + String(applied.applied_at).slice(0, 10) +
    " with the preceding symptoms and subsequent actual training response. Do not assume that edit addressed this concern or caused the response. " +
    "If relevant, propose only the smallest warranted adjustment to upcoming unlocked workouts. " +
    "If improved, verify movement-specific and delayed tolerance and medical restrictions before increasing any stress; if worse, prioritize safety and appropriate assessment. " +
    "A zero rating is not clearance. If evidence is insufficient or the previous adjustment was unrelated, keep the program and explain the missing evidence. Never apply anything automatically.";
  const { data: inserted, error } = await admin.from("program_ai_edits")
    .upsert({ id: input.feedbackId, target_kind: "client", client_id: input.clientId, created_by: input.coachId,
      instruction, status: "pending", rejected: [] }, { onConflict: "id", ignoreDuplicates: true })
    .select("id").maybeSingle();
  if (error) throw new Error(error.message);
  return inserted?.id ?? null;
}
