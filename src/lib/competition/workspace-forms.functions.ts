import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { applyAttemptAlternatives, applyAttemptChoices, attemptAlternativesSchema, attemptChoicesSchema, ATTEMPTS,
  confirmationIssue, confirmationSchema, competitionFormContext, isAssignedToCompetition, LIFT_LABEL } from "./attempt-confirmation";
import { checkGameplan, LIFTS, readGameplan } from "./gameplan";
import { readRules } from "./rules";
import type { GameplanDoc } from "./gameplan";
import type { NfQuestion } from "@/lib/native-forms";
import type { Json } from "@/integrations/supabase/types";

type SnapshotQuestion = Omit<NfQuestion, "validation"> & { validation: Record<string, Json> };

const uuid = z.string().uuid();
const meetInput = z.object({ competitionId: uuid });
const formInput = meetInput.extend({ formId: uuid });

async function competitionAccess(context: any, competitionId: string, requireStaff = false) {
  const { supabaseAdmin: sb } = await import("@/integrations/supabase/client.server");
  const { data: comp, error } = await sb.from("competitions")
    .select("id,client_id,status,federation,rules").eq("id", competitionId).maybeSingle();
  if (error || !comp) throw new Error("Competition not found");
  const { data: own } = await context.supabase.from("clients").select("id").eq("id", comp.client_id)
    .eq("user_id", context.userId).maybeSingle();
  if (requireStaff || !own) {
    const { assertStaffReachesClient } = await import("@/lib/staff-client-access.server");
    await assertStaffReachesClient(context.supabase, context.userId, comp.client_id);
  }
  return { sb: sb as any, comp, self: !!own };
}

export const competitionFormsFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput).handler(async ({ data, context }) => {
    const { sb, comp } = await competitionAccess(context, data.competitionId);
    const { readAssignedCompetitionForms } = await import("./workspace-forms.server");
    return readAssignedCompetitionForms(sb, comp.id, comp.client_id);
  });

export const competitionFormSnapshotFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(formInput.extend({ submissionId: uuid.optional() })).handler(async ({ data, context }) => {
    const { sb, comp } = await competitionAccess(context, data.competitionId);
    const [assignment, submission] = await Promise.all([
      sb.from("nf_assignments").select("settings").eq("form_id", data.formId).eq("client_id", comp.client_id).maybeSingle(),
      sb.from("nf_submissions").select("id,form_version_id").eq("form_id", data.formId).eq("client_id", comp.client_id)
        .eq("competition_id", comp.id).maybeSingle(),
    ]);
    if (assignment.error || submission.error) throw new Error(assignment.error?.message || submission.error?.message);
    if (data.submissionId && data.submissionId !== submission.data?.id) throw new Error("Response not found for this competition.");
    if (!submission.data && !isAssignedToCompetition(assignment.data?.settings, comp.id)) throw new Error("Form not assigned for this competition.");
    const assigned = competitionFormContext(assignment.data?.settings, comp.id);
    const versionId = submission.data?.form_version_id ?? assigned?.version_id;
    const version = versionId ? await sb.from("nf_form_versions").select("questions_snapshot,form_snapshot")
      .eq("id", versionId).eq("form_id", data.formId).maybeSingle() : null;
    if (version?.error) throw new Error(version.error.message);
    const snapshot = version?.data?.form_snapshot;
    const { data: live, error } = await sb.from("nf_forms").select("title,description,kind,allow_updates,settings")
      .eq("id", data.formId).maybeSingle();
    if (error) throw new Error(error.message);
    return {
      questions: (version?.data?.questions_snapshot ?? null) as SnapshotQuestion[] | null,
      form: live ? { ...live, title: snapshot?.title ?? live.title, description: snapshot?.description ?? live.description,
        allow_updates: comp.status === "upcoming" && (snapshot?.allow_updates ?? live.allow_updates) } : null,
      readOnly: comp.status !== "upcoming",
    };
  });

export const readAttemptConfirmationFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput.extend({ coach: z.boolean().optional() })).handler(async ({ data, context }) => {
    const { sb, comp, self } = await competitionAccess(context, data.competitionId, data.coach);
    const { readConfirmation } = await import("./workspace-forms.server");
    const confirmation = await readConfirmation(sb, comp.id, comp.client_id);
    const finalId = confirmation.response?.competition_review?.final_version_id;
    const loadFinal = finalId ? sb.from("competition_gameplans").select("id,version,plan").eq("id", finalId)
      .eq("competition_id", comp.id).maybeSingle() : Promise.resolve({ data: null });
    const loadWorking = data.coach ? sb.from("competition_gameplans").select("id,version,status,plan")
      .eq("competition_id", comp.id).in("status", ["draft", "approved"]) : Promise.resolve({ data: [] });
    const [final, working] = await Promise.all([loadFinal, loadWorking]);
    if (final.error || working.error) throw new Error(final.error?.message || working.error?.message);
    const base = working.data?.find((row: any) => row.status === "draft") ?? working.data?.find((row: any) => row.status === "approved");
    return { ...confirmation, clientId: comp.client_id, canSubmit: self && comp.status === "upcoming",
      canReview: !!data.coach && comp.status === "upcoming", rules: readRules(comp.rules, comp.federation),
      final: final.data ? { id: final.data.id as string, version: final.data.version as number, attempts: readGameplan(final.data.plan).attempts } : null,
      base: base ? { id: base.id as string, version: base.version as number, plan: readGameplan(base.plan) } : null };
  });

export const submitAttemptConfirmationFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput.extend({ confirmation: confirmationSchema })).handler(async ({ data, context }) => {
    const { sb, comp, self } = await competitionAccess(context, data.competitionId);
    if (!self) throw new Error("Only this athlete can submit these recommendations.");
    const { readConfirmation } = await import("./workspace-forms.server");
    const { shared } = await readConfirmation(sb, comp.id, comp.client_id);
    const issue = confirmationIssue(shared, data.confirmation.choices);
    if (issue) throw new Error(issue);
    const lines = LIFTS.flatMap(lift => ATTEMPTS.flatMap(key => {
      const weight = data.confirmation.choices[lift]?.[key];
      return weight != null && weight !== shared.attempts[lift]?.[key] ? [`${LIFT_LABEL[lift]} ${key} · ${weight} kg`] : [];
    }));
    const summary = [lines.length ? lines.join("\n") : "Agreed with the proposed attempts.", data.confirmation.note].filter(Boolean).join("\n");
    const { data: result, error } = await sb.rpc("competition_submit_attempt_confirmation", {
      _competition: comp.id, _client: comp.client_id, _answer: data.confirmation, _summary: summary,
    }).single();
    if (error) throw new Error(error.message);
    if (result.submitted) {
      const { notifyAppEvent } = await import("@/lib/push/app-events.server");
      await notifyAppEvent(sb, "form_submitted", { clientId: comp.client_id, sourceId: result.saved_submission, actorUserId: context.userId, target: comp.id });
    }
    return { id: result.saved_submission as string };
  });

export const reviewAttemptConfirmationFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput.extend({ expected: uuid, choices: attemptChoicesSchema, alternatives: attemptAlternativesSchema,
    note: z.string().trim().max(600).optional() })).handler(async ({ data, context }) => {
    const { sb, comp } = await competitionAccess(context, data.competitionId, true);
    const { readConfirmation } = await import("./workspace-forms.server");
    const { shared, response } = await readConfirmation(sb, comp.id, comp.client_id);
    if (!response?.submitted_at) throw new Error("Wait for the athlete to submit their recommendations.");
    const { data: version, error: readError } = await sb.from("competition_gameplans").select("plan")
      .eq("id", data.expected).eq("competition_id", comp.id).in("status", ["draft", "approved"]).maybeSingle();
    if (readError || !version) throw new Error("The gameplan changed. Reopen this review to compare with the current version.");
    const rules = readRules(comp.rules, comp.federation);
    const original = readGameplan(version.plan);
    for (const lift of LIFTS) {
      if (data.choices[lift] && !original.attempts[lift]) throw new Error(`Add a ${LIFT_LABEL[lift].toLowerCase()} strategy in Gameplan first.`);
    }
    const withSelections: GameplanDoc = applyAttemptChoices(original, data.choices);
    const plan = applyAttemptAlternatives(withSelections, data.alternatives, rules);
    const issue = checkGameplan(plan, rules).find(problem => problem.severity === "error");
    if (issue) throw new Error(issue.text);
    const { data: result, error } = await sb.rpc("competition_review_attempt_confirmation", {
      _competition: comp.id, _submission: response.id, _expected: data.expected, _shared: shared.versionId,
      _actor: context.userId, _plan: plan, _note: data.note ?? null,
    }).single();
    if (error) throw new Error(error.message);
    let pdfError = false;
    if (result.approved) {
      const { notifyAppEvent } = await import("@/lib/push/app-events.server");
      await notifyAppEvent(sb, "gameplan_approved", { clientId: comp.client_id, sourceId: result.version_id, actorUserId: context.userId });
      try {
        const { fileApprovedGameplan } = await import("./gameplan-files.server");
        await fileApprovedGameplan(sb, comp.id, result.version_id, context.userId);
      } catch {
        pdfError = true;
      }
    }
    return { id: result.version_id as string, pdfError };
  });
