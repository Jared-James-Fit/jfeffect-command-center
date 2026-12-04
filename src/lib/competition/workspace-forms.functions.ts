import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ATTEMPT_CONFIRMATION_FORM, applyReviewedWarmups, applyAttemptAlternatives, applyAttemptChoices, attemptAlternativesSchema, attemptChoicesSchema, ATTEMPTS,
  confirmationIssue, confirmationSchema, competitionFormContext, isAssignedToCompetition, LIFT_LABEL, missingReviewDetails, reviewFieldSchema, reviewNeedsAttention, REVIEW_FIELDS,
  warmupReviewIssue, warmupReviewKey, warmupReviewWeights } from "./attempt-confirmation";
import { checkGameplan, LIFTS, readGameplan, refreshEstimatedWarmups } from "./gameplan";
import { readRules } from "./rules";
import { competitionPriorities, priorityLabel } from "./record-opportunities";
import type { GameplanDoc } from "./gameplan";
import type { NfQuestion } from "@/lib/native-forms";
import type { Json } from "@/integrations/supabase/types";

type SnapshotQuestion = Omit<NfQuestion, "validation"> & { validation: Record<string, Json> };

const uuid = z.string().uuid();
const meetInput = z.object({ competitionId: uuid });
const formInput = meetInput.extend({ formId: uuid });
const selectionInput = z.object({ versionId: uuid.nullable(), workingPlan: z.unknown().optional() });

async function competitionAccess(context: any, competitionId: string, requireStaff = false) {
  const { supabaseAdmin: sb } = await import("@/integrations/supabase/client.server");
  const { data: comp, error } = await sb.from("competitions")
    .select("id,client_id,status,federation,rules,name,meet_date,sport,weight_class").eq("id", competitionId).maybeSingle();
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

/** The registered system review uses the same native form sender and versioning as Forms. */
export const sendMeetReviewFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput.extend({ selection: selectionInput, note: z.string().trim().max(600).optional() }))
  .handler(async ({ data, context }) => {
    const { sb, comp } = await competitionAccess(context, data.competitionId, true);
    const { data: athlete, error } = await sb.from("clients").select("user_id,archived").eq("id", comp.client_id).single();
    if (error) throw new Error(error.message);
    if (athlete.archived) throw new Error("Restore the athlete's account before sending a review.");
    const { meetReviewAvailability, sendCompetitionNativeForm } = await import("./workspace-forms.server");
    const unavailable = await meetReviewAvailability(sb, comp, !!athlete.user_id);
    if (unavailable) throw new Error(unavailable.reason);
    const sent = await sendCompetitionNativeForm(sb, {
      competitionId: comp.id, clientId: comp.client_id, formId: ATTEMPT_CONFIRMATION_FORM,
      actor: context.userId, selection: data.selection,
      meet: { name: comp.name, date: comp.meet_date, weight_class: comp.weight_class },
      chatNote: data.note || `Please review your preparation and strategy for ${comp.name}.`,
    });
    return { sent };
  });

export const readAttemptConfirmationFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput.extend({ coach: z.boolean().optional(), preview: z.boolean().optional(), selection: selectionInput.optional() })).handler(async ({ data, context }) => {
    const { sb, comp, self } = await competitionAccess(context, data.competitionId, data.coach || data.preview);
    const { readConfirmation, captureAttemptStrategy, reviewIsOpen } = await import("./workspace-forms.server");
    if (data.preview) return { name: comp.name, date: comp.meet_date,
      shared: await captureAttemptStrategy(sb, comp.id, context.userId, true, data.selection), response: null, answer: null,
      clientId: comp.client_id, canSubmit: false, canComplete: false, canRevise: false, canReview: false,
      rules: readRules(comp.rules, comp.federation), final: null, base: null };
    const confirmation = await readConfirmation(sb, comp.id, comp.client_id);
    const finalId = confirmation.response?.competition_review?.final_version_id;
    const finalQuery = finalId ? sb.from("competition_gameplans").select("id,version,plan").eq("id", finalId)
      .eq("competition_id", comp.id) : null;
    const loadFinal = finalQuery ? (data.coach ? finalQuery : finalQuery.not("shared_at", "is", null)).maybeSingle() : Promise.resolve({ data: null });
    const loadWorking = data.coach ? sb.from("competition_gameplans").select("id,version,status,plan")
      .eq("competition_id", comp.id).in("status", ["draft", "approved"]) : Promise.resolve({ data: [] });
    const [final, working] = await Promise.all([loadFinal, loadWorking]);
    if (final.error || working.error) throw new Error(final.error?.message || working.error?.message);
    const base = working.data?.find((row: any) => row.status === "draft") ?? working.data?.find((row: any) => row.status === "approved");
    const canRevise = self && comp.status === "upcoming" && await reviewIsOpen(sb, comp.id, confirmation.sentAt, confirmation.response);
    const canComplete = !!confirmation.response?.submitted_at && canRevise &&
      missingReviewDetails(confirmation.shared, confirmation.answer).length > 0;
    return { ...confirmation,
      response: !data.coach && !final.data && confirmation.response
        ? { ...confirmation.response, competition_review: null } : confirmation.response,
      clientId: comp.client_id, canSubmit: canRevise, canComplete, canRevise: canRevise && !!confirmation.response?.submitted_at,
      canReview: !!data.coach && comp.status === "upcoming", rules: readRules(comp.rules, comp.federation),
      final: final.data ? { id: final.data.id as string, version: final.data.version as number, attempts: readGameplan(final.data.plan).attempts } : null,
      base: base ? { id: base.id as string, version: base.version as number, plan: readGameplan(base.plan) } : null };
  });

export const submitAttemptConfirmationFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput.extend({ confirmation: confirmationSchema, draft: z.boolean().optional(), revise: z.boolean().optional(), expected: z.string().nullable().optional() }))
  .handler(async ({ data, context }) => {
    const { sb, comp, self } = await competitionAccess(context, data.competitionId);
    if (!self) throw new Error("Only this athlete can submit the review.");
    const { readConfirmation, reviewIsOpen } = await import("./workspace-forms.server");
    const { shared, sentAt, response, answer } = await readConfirmation(sb, comp.id, comp.client_id);
    if (!(await reviewIsOpen(sb, comp.id, sentAt, response))) throw new Error("This review is closed. Request a change from the approved gameplan.");
    const completion = !!response?.submitted_at;
    const unresolved = missingReviewDetails(shared, answer);
    const allowed = new Set((completion && !data.revise ? unresolved : shared.details ?? []).map(field => field.key));
    const details = Object.fromEntries(Object.entries(data.confirmation.details ?? {}).filter(([key]) => allowed.has(key as keyof typeof REVIEW_FIELDS)));
    const merged = completion && answer && !data.revise
      ? { ...answer, details: { ...answer.details, ...details } }
      : { ...data.confirmation, details };
    const issue = data.draft ? null : confirmationIssue(shared, merged.choices) ?? warmupReviewIssue(shared, merged.choices, merged.annotations);
    if (issue) throw new Error(issue);
    const lines = LIFTS.flatMap(lift => ATTEMPTS.flatMap(key => {
      const weight = merged.choices[lift]?.[key];
      const reason = merged.reasons?.[lift]?.[key];
      if ((weight == null || weight === shared.attempts[lift]?.[key]) && !reason) return [];
      return [[`${LIFT_LABEL[lift]} ${key}`, weight == null ? null : `${weight} kg`, reason].filter(Boolean).join(" · ")];
    }));
    const detailLines = Object.entries(merged.details ?? {}).flatMap(([key, item]) => item
      ? [`${REVIEW_FIELDS[key as keyof typeof REVIEW_FIELDS]} · ${item.value ?? item.state}`] : []);
    const annotationLines = Object.entries(merged.annotations ?? {}).flatMap(([key, item]) => item.note || item.value
      ? [[key.replaceAll(".", " "), item.value, item.note].filter(Boolean).join(" · ")] : []);
    const goalSummary = merged.priorities === undefined ? null : merged.priorities.length
      ? `Proposed goals: ${merged.priorities.map(priorityLabel).join(", ")}` : "Requested clearing the current goals.";
    const summary = [lines.length ? lines.join("\n") : "No changes to the proposed attempts.", ...detailLines, ...annotationLines, goalSummary,
      merged.discuss ? "Would like to discuss the plan." : null, merged.note].filter(Boolean).join("\n");
    const needsReview = reviewNeedsAttention(shared, merged);
    const { data: result, error } = await sb.rpc("competition_save_meet_review", {
      _competition: comp.id, _client: comp.client_id, _actor: context.userId, _answer: merged, _summary: summary,
      _submit: !data.draft, _needs_review: needsReview, _expected: data.expected ?? null,
      _can_complete_details: !!data.revise || unresolved.length > 0,
    }).single();
    if (error) throw new Error(error.message);
    if (result.submitted && result.needs_review) {
      const { notifyAppEvent } = await import("@/lib/push/app-events.server");
      await notifyAppEvent(sb, "form_submitted", { clientId: comp.client_id, sourceId: result.saved_submission, actorUserId: context.userId, target: comp.id });
    }
    return { id: result.saved_submission as string, needsReview };
  });

export const reviewAttemptConfirmationFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput.extend({ expected: uuid, choices: attemptChoicesSchema, alternatives: attemptAlternativesSchema,
    note: z.string().trim().max(600).optional(), acceptDetails: z.array(reviewFieldSchema).max(11).optional(),
    priorities: competitionPriorities.optional(),
    acceptWarmups: z.array(warmupReviewKey).max(42).optional(), warmupWeights: warmupReviewWeights.optional(),
    expectedResponse: z.string(), share: z.boolean().optional() })).handler(async ({ data, context }) => {
    const { sb, comp } = await competitionAccess(context, data.competitionId, true);
    const { readConfirmation } = await import("./workspace-forms.server");
    const { shared, response, answer } = await readConfirmation(sb, comp.id, comp.client_id);
    if (!response?.submitted_at) throw new Error("Wait for the athlete to submit their recommendations.");
    const { data: version, error: readError } = await sb.from("competition_gameplans").select("plan")
      .eq("id", data.expected).eq("competition_id", comp.id).in("status", ["draft", "approved"]).maybeSingle();
    if (readError || !version) throw new Error("The gameplan changed. Reopen this review to compare with the current version.");
    const rules = readRules(comp.rules, comp.federation);
    const original = readGameplan(version.plan);
    const withSelections: GameplanDoc = applyAttemptChoices(original, data.choices);
    const selectedPlan = applyAttemptAlternatives(withSelections, data.alternatives, rules);
    const withWarmups = answer && data.acceptWarmups?.length
      ? applyReviewedWarmups(selectedPlan, shared, answer, data.acceptWarmups, data.warmupWeights) : selectedPlan;
    const plan = refreshEstimatedWarmups(withWarmups, original, rules.incrementKg);
    if (data.priorities !== undefined) plan.priorities = data.priorities;
    for (const [key, lift] of [["rack_squat", "squat"], ["rack_bench", "bench"]] as const) {
      const detail = answer?.details?.[key];
      if (data.acceptDetails?.includes(key) && detail?.state === "provided" && detail.value) {
        plan.equipment.racks[lift] = { height: detail.value.slice(0, 40), safety: plan.equipment.racks[lift]?.safety ?? null,
          footBlocks: plan.equipment.racks[lift]?.footBlocks };
      }
    }
    const issue = checkGameplan(plan, rules).find(problem => problem.severity === "error");
    if (issue) throw new Error(issue.text);
    const { data: result, error } = await sb.rpc("competition_review_meet_prep", {
      _competition: comp.id, _submission: response.id, _expected: data.expected, _shared: shared.versionId,
      _actor: context.userId, _plan: plan, _note: data.share === false ? null : data.note ?? null, _response_at: data.expectedResponse, _accept: data.acceptDetails ?? [],
    }).single();
    if (error) throw new Error(error.message);
    if (data.share === false && data.note) {
      const { logEvent } = await import("./release.server");
      await logEvent(sb, { competitionId: comp.id, clientId: comp.client_id, actorId: context.userId, actor: "coach",
        action: "meet_review_private_decision", detail: { version_id: result.version_id, note: data.note } });
    }
    if (data.share !== false) {
      try {
        const { shareFinalGameplan } = await import("./briefing.server");
        return await shareFinalGameplan(sb, comp.id, result.version_id, context.userId);
      } catch (error) {
        return { id: result.version_id as string, pdfError: false,
          shareError: error instanceof Error ? error.message : "Couldn’t share the briefing." };
      }
    }
    return { id: result.version_id as string, pdfError: false };
  });

export const remindMeetReviewFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput).handler(async ({ data, context }) => {
    const { sb, comp } = await competitionAccess(context, data.competitionId, true);
    const { data: id, error } = await sb.rpc("competition_remind_meet_review", { _competition: comp.id, _actor: context.userId });
    if (error) throw new Error(error.message);
    if (id) {
      const { data: message } = await sb.from("messages").select("id,client_id,sender_id,sender_role,body,attachments,is_internal_note").eq("id", id).maybeSingle();
      if (message) {
        const { pushNewMessage } = await import("@/lib/push/message-push.server");
        await pushNewMessage(sb, message).catch(() => undefined);
      }
    }
    return { sent: !!id };
  });

export const requestMeetReviewDetailsFn = createServerFn({ method: "POST" }).middleware([requireSupabaseAuth])
  .inputValidator(meetInput).handler(async ({ data, context }) => {
    const { sb, comp } = await competitionAccess(context, data.competitionId, true);
    const { readConfirmation } = await import("./workspace-forms.server");
    const { shared, response, answer } = await readConfirmation(sb, comp.id, comp.client_id);
    const remaining = missingReviewDetails(shared, answer).map(field => REVIEW_FIELDS[field.key].toLowerCase());
    if (!remaining.length || !response?.submitted_at) throw new Error("There are no remaining details to request.");
    const { data: id, error } = await sb.rpc("competition_request_review_details", {
      _competition: comp.id, _submission: response.id, _actor: context.userId, _expected: response.updated_at, _fields: remaining,
    });
    if (error) throw new Error(error.message);
    if (id) {
      const { data: posted } = await sb.from("messages").select("id,client_id,sender_id,sender_role,body,attachments,is_internal_note")
        .eq("id", id).maybeSingle();
      if (posted) {
        const { pushNewMessage } = await import("@/lib/push/message-push.server");
        await pushNewMessage(sb, posted).catch(() => undefined);
      }
    }
    return { sent: !!id };
  });
