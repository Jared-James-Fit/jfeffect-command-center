import { ATTEMPT_CONFIRMATION_FORM } from "@/lib/competition/attempt-confirmation";
import { competitionFormSnapshotFn } from "@/lib/competition/workspace-forms.functions";
import { AttemptConfirmation, invalidateCompetitionForms } from "./attempt-confirmation";
import { useEffect, useMemo, useRef, useState } from "react";
import { groupLiftQuestions, liftQuestionMeta, liftRequestHint, liftRequestInstructions, finalPrepView, visibleFinalPrepItems } from "@/lib/lift-request-template";
import { ExistingLiftPicker } from "./existing-lift-picker";
import { isLinkedLiftVideo, resolveLinkedLiftVideo } from "@/lib/form-lift-video";
import { readOriginalRecordingDate } from "@/lib/video-edit/recorded-date";
import { useVideoTrimmer } from "@/components/video-trimmer";
import { looksLikeVideo, pickVideo } from "@/lib/video-edit/pick";
import { useServerFn } from "@tanstack/react-start";
import { VoiceMicButton, VoiceStatusLine } from "@/components/voice/voice-recorder";
import { useVoiceDictation } from "@/hooks/use-voice-dictation";
import { transcribePainVoiceFn } from "@/lib/pain/describe.functions";
import { useNavigate, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { askedQuestions } from "@/lib/coaching-sessions/questionnaire";
import { supabase } from "@/integrations/supabase/client";
import { useClientImpersonation, usePortalUserId } from "@/lib/client-impersonation";
import { useAuth } from "@/lib/auth";
import { povEditing } from "@/lib/pov/pov-store";
import { endPovFn } from "@/lib/pov/pov-session.functions";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { toast } from "sonner";
import { isTransientError, withRetry } from "@/lib/retry";
import { Loader2, Send, MessageCircle, Upload, ArrowLeft, ExternalLink, Check, X, RotateCcw, Camera, Video, Ellipsis, Plus } from "lucide-react";
import { useFilmCamera } from "@/components/camera/use-film-camera";
import { canFilmInApp } from "@/lib/camera/film-settings";
import { ActionButton } from "@/components/action-button";
import { QuestionReferenceImage, getQuestionReferenceImage } from "@/components/forms/question-reference-image";
import {
  listFormsForClient,
  listQuestions,
  getOrCreateCurrentSubmission,
  listAnswers,
  upsertAnswer,
  submitSubmission,
  uploadFormFile,
  listFiles,
  removeFormFile,
  replaceFormFile,
  getReview,
  shouldShowQuestion,
  statusLabel,
  statusTone,
  type NfForm,
  type NfAnswer,
  type NfQuestion,
} from "@/lib/native-forms";
import { buildFilloutUrl } from "@/lib/fillout";
import { useUnsavedWarning } from "@/hooks/use-unsaved-warning";
import { ageClassLabel, ageClassName, prefillDetail, prefillNote, questionPrefill, sameAnswer, seasonYear, startingAnswer, TRAINING_TIME_DAYS, TRAINING_TIME_RECENT, workoutStartHours, type PrefillKey, type PrefillProfile } from "@/lib/form-prefill";
import { sexFromAnswer } from "@/lib/athlete-sex";
import { feedback } from "@/lib/feedback";
import { fireAppEvent } from "@/lib/push/app-events.functions";
import { cn } from "@/lib/utils";
import { choiceLayout, formProgress, requiredMark, numberIssue, numberRange, quickAnswers, quickExclusive, quickNumberLabel, quickPicked, toggleQuick } from "@/lib/form-quick";
import { NF_JSON_TYPES } from "@/lib/native-forms";
import { extraAnswered } from "@/lib/form-fields-extra";
import { AcknowledgementInput, ExerciseInput, SetsInput, SignatureInput, SliderInput, TimeInput } from "@/components/forms/extra-field-inputs";
import { FormMediaStrip, formFileItems } from "@/components/forms/form-media";
import { alignRanking, meetItems } from "@/lib/form-fields";
import { GroupedChoice, MeetsInput, RankingInput } from "@/components/forms/form-field-inputs";
import { ChecklistSection, StillToSort, UnitNumberInput } from "@/components/forms/checklist-input";
import { carriedChecklist, checklistAnswered, checklistItems, checklistStates, visibleItems } from "@/lib/form-checklist";
import { bodyweightSuggestion, daysOutLabel, daysUntil, meetFacts, meetTimeline, currentStep, pickMeet, MEET_CHECKLIST_FORM_TYPE } from "@/lib/meet-checklist";
import { COMPETITION_FORM_ID, competitionPlanFromAnswers } from "@/lib/competition-plan";
import type { UnitValue } from "@/lib/form-prefill";

export type ClientFormRendererProps = {
  /** Form to render. */
  formId: string;
  competitionId?: string | null;
  clientId?: string;
  /** True when hosted inside a sheet/modal — hides the page chrome. */
  embedded?: boolean;
  /** Called instead of navigating back when embedded. */
  onClose?: () => void;
};

const NO_ANSWERS: NfAnswer[] = [];
const NO_QUESTIONS: NfQuestion[] = [];

/** A number asked in a unit (bodyweight in lb or kg): `validation.units`. */
function questionUnits(q: NfQuestion): Array<"kg" | "lb"> | null {
  const u = (q.validation as any)?.units;
  if (!Array.isArray(u)) return null;
  const ok = u.filter((x: unknown): x is "kg" | "lb" => x === "kg" || x === "lb");
  return ok.length ? ok : null;
}
function isUnitValue(v: unknown): v is UnitValue {
  return !!v && typeof v === "object" && !Array.isArray(v) && typeof (v as any).unit === "string" && "value" in (v as any);
}
const todayLocal = () => new Date().toLocaleDateString("en-CA");

export function ClientFormRenderer(props: ClientFormRendererProps) {
  const portalUserId = usePortalUserId();
  const { client: previewClient, stop } = useClientImpersonation();
  const navigate = useNavigate();
  const targetClientId = props.clientId ?? previewClient?.id;
  const resolveScope = props.competitionId === undefined && !!portalUserId;
  const scope = useQuery({
    queryKey: ["form-default-competition", props.formId, portalUserId, targetClientId],
    enabled: resolveScope,
    queryFn: async () => {
      const db = supabase as any;
      const clientRead = db.from("clients").select("id").eq("user_id", portalUserId).eq("archived", false);
      const { data: client, error } = await (targetClientId ? clientRead.eq("id", targetClientId) : clientRead).maybeSingle();
      if (error) throw error;
      if (!client) return null;
      const { data, error: assignmentError } = await db.from("nf_assignments").select("settings")
        .eq("client_id", client.id).eq("form_id", props.formId).maybeSingle();
      if (assignmentError) throw assignmentError;
      return typeof data?.settings?.competition_id === "string" ? data.settings.competition_id as string : null;
    },
  });
  if (resolveScope && scope.isPending) return <p className="p-4 text-sm text-muted-foreground">Loading form…</p>;
  if (scope.isError) return <p className="p-4 text-sm">Couldn’t load this form. <button className="underline" onClick={() => void scope.refetch()}>Try again</button></p>;
  const competitionId = props.competitionId === undefined ? scope.data ?? undefined : props.competitionId;
  const isMeetReview = props.formId === ATTEMPT_CONFIRMATION_FORM;
  const openCoachWorkspace = (client: NonNullable<typeof previewClient>, meetId: string) => {
    if (client.pov) void endPovFn({ data: { sessionId: client.pov.id } }).catch(() => {});
    stop();
    props.onClose?.();
    void navigate({
      to: "/admin/clients/$id",
      params: { id: client.id },
      search: { tab: "competition", competition: meetId, section: isMeetReview ? "gameplan" : "forms",
        form: isMeetReview ? undefined : props.formId },
      replace: true,
    });
  };
  return <>
    {competitionId && previewClient && previewClient.id === targetClientId && (
      <div className="mx-auto flex max-w-2xl justify-end px-4 pb-2">
        <Button size="sm" variant="outline" onClick={() => openCoachWorkspace(previewClient, competitionId)}>
          {isMeetReview ? "Open coach Gameplan" : "Open coach response"}
        </Button>
      </div>
    )}
    {isMeetReview ? (competitionId
      ? <AttemptConfirmation competitionId={competitionId} />
      : <p className="p-4 text-sm">Open Final Attempt Confirmation from your competition or your coach’s message.</p>)
      : <NativeClientForm {...props} competitionId={competitionId} />}
  </>;
}

function NativeClientForm({ formId, competitionId, clientId, embedded = false, onClose }: ClientFormRendererProps) {
  const portalUserId = usePortalUserId();
  const {loading:authLoading}=useAuth();
  const {client:povClient,isImpersonating}=useClientImpersonation();
  const previewOnly=isImpersonating&&!povEditing(povClient?.pov??null);
  const targetClientId=clientId??povClient?.id;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const closeOrBack = () => {
    if (onClose) onClose();
    else navigate({ to: "/portal/messages" });
  };

  const clientQuery = useQuery({
    queryKey: ["form-client", portalUserId, targetClientId],
    enabled: !!portalUserId,
    queryFn: async () => {
      let query = supabase.from("clients")
        .select("id, user_id, full_name, first_name, last_name, email")
        .eq("user_id", portalUserId!).eq("archived", false);
      if (targetClientId) query = query.eq("id", targetClientId);
      const { data, error } = await query.maybeSingle();
      if (error) throw error;
      return data;
    },
    retry: 1,
  });
  const client = clientQuery.data;

  const formsQuery = useQuery({
    queryKey: ["nf-forms-for-client", client?.id],
    enabled: !!client?.id,
    queryFn: () => listFormsForClient(client!.id),
    refetchOnMount: "always", retry: 1,
  });
  const { data: accessibleForms = [], isSuccess: formsFetched } = formsQuery;
  const readSnapshot = useServerFn(competitionFormSnapshotFn);
  const scope = useQuery({
    queryKey: ["competition-form-snapshot", competitionId, formId],
    enabled: !!competitionId && !!client?.id,
    queryFn: () => readSnapshot({ data: { competitionId: competitionId!, formId } }),
  });
  const live = useMemo<NfForm | undefined>(() => accessibleForms.find((item) => item.id === formId), [accessibleForms, formId]);
  const form = scope.data?.form ? { ...live, ...scope.data.form, id: formId, recurrence: "none" } as NfForm
    : competitionId ? undefined : live;

  const questionsQuery = useQuery({
    queryKey: ["nf-questions", formId],
    queryFn: () => listQuestions(formId),
    enabled: !!form && form.kind !== "external" && !scope.data?.questions, retry: 1,
  });
  const allQuestions = scope.data?.questions ?? questionsQuery.data ?? NO_QUESTIONS;
  // A send can ask only some of a form's questions (a coaching session's pre-call
  // questions: the assignment's settings.ask_keys, coaching-sessions/questionnaire.ts).
  const keyed = useMemo(() => allQuestions.some((q) => typeof (q.validation as any)?.session_key === "string"), [allQuestions]);
  const askQuery = useQuery({
    queryKey: ["nf-assignment-ask-keys-v2", formId, client?.id],
    enabled: !!client?.id && keyed,
    queryFn: async () => {
      const { data, error } = await (supabase as any)
        .from("nf_assignments")
        .select("settings")
        .eq("form_id", formId)
        .eq("client_id", client!.id)
        .maybeSingle();
      if (error) throw error;
      const st = (data?.settings ?? {}) as any;
      return st.ask_keys ? { keys: st.ask_keys as string[], labels: (st.ask_labels ?? null) as Record<string, string> | null } : null;
    },
    refetchOnMount: "always", retry: 1,
  });
  const { data: finalPrepContext } = useQuery({
    queryKey: ["final-meet-prep-context", formId, client?.id, competitionId],
    enabled: !!client?.id && !!competitionId && form?.settings?.final_meet_prep === true,
    queryFn: async () => {
      const { data, error } = await supabase.from("nf_assignments").select("settings").eq("form_id", formId).eq("client_id", client!.id).maybeSingle();
      if (error) throw error;
      const settings = data?.settings as { prep_competitions?: Record<string, { name: string; date: string; clean_sport_needed?: boolean }> } | null;
      return settings?.prep_competitions?.[competitionId!] ?? null;
    },
    refetchOnMount: "always",
  });
  const { data: askKeys, isSuccess: askKeysFetched } = askQuery;
  const questions = useMemo(() => askedQuestions(allQuestions, askKeys?.keys ?? null, askKeys?.labels ?? null), [allQuestions, askKeys]);
  const waitingOnAsk = keyed && !askKeysFetched;

  // Questions that start from what the app already knows (form-prefill.ts): sex, height, their
  // schedule, birth year, weigh-ins, when they train. Each source is read only when a question asks.
  const prefillQs = useMemo(() => questions.filter((q) => questionPrefill(q)), [questions]);
  const { data: prefillProfile, isFetched: prefillFetched } = useQuery({
    queryKey: ["form-prefill-profile", client?.id, formId, competitionId===undefined?"default":competitionId],
    enabled: !!client?.id && prefillQs.length > 0,
    queryFn: () => loadPrefillProfile(client!.id, (client as any)?.user_id ?? portalUserId, formId, new Set(prefillQs.map((q) => questionPrefill(q)!)), competitionId),
  });

  const submissionQuery = useQuery({
    queryKey: ["nf-current-submission",formId,client?.id,competitionId===undefined?"default":competitionId,previewOnly?"preview":"edit"],
    enabled: !!form && !!client?.id,
    queryFn: () => getOrCreateCurrentSubmission(form!, client!.id, previewOnly || !!scope.data?.readOnly, competitionId),
    retry: false, refetchOnMount: "always",
  });
  const submission = submissionQuery.data;

  // NB: no `= []` default here — a fresh array every render re-fires the
  // effect below (setLocal) forever ("Maximum update depth exceeded").
  const answersQuery = useQuery({
    queryKey: ["nf-answers", submission?.id],
    enabled: !!submission?.id,
    queryFn: () => listAnswers(submission!.id), retry: 1,
  });
  const answersData = answersQuery.data;

  const filesQuery = useQuery({
    queryKey: ["nf-files", submission?.id],
    enabled: !!submission?.id,
    queryFn: () => listFiles(submission!.id), retry: 1,
  });
  const files = filesQuery.data ?? [];

  const { data: review } = useQuery({
    queryKey: ["nf-review", submission?.id],
    enabled: !!submission?.id && (submission?.status === "reviewed"),
    queryFn: () => getReview(submission!.id),
  });

  const answersRaw = answersData ?? NO_ANSWERS;

  const answersMap = useMemo(() => {
    const m: Record<string, NfAnswer | undefined> = {};
    for (const a of answersRaw) m[a.question_id] = a;
    return m;
  }, [answersRaw]);

  const [local, setLocal] = useState<Record<string, any>>({});
  const [openLift, setOpenLift] = useState<string | null>(null);
  const [openLiftDetails, setOpenLiftDetails] = useState<string | null>(null);
  const [revealedLiftIds,setRevealedLiftIds] = useState<Set<string>>(()=>new Set());
  useEffect(()=>{setRevealedLiftIds(new Set());setOpenLift(null);setOpenLiftDetails(null);},[formId,submission?.id]);
  const liftDateEdited = useRef(new Set<string>());
  const liftMetadata = useRef(new Map<string, { recorded_at: string; source: string; corrected?: boolean }>());
  // Start from the saved answers when they change, and only then: React can re-run this effect
  // with the form's state kept (a part below it suspending after the first paint), and a reset
  // then wiped answers just prefilled or typed.
  const appliedAnswers = useRef<NfAnswer[] | null>(null);
  useEffect(() => {
    if (appliedAnswers.current === answersRaw) return;
    appliedAnswers.current = answersRaw;
    const base: Record<string, any> = {};
    for (const a of answersRaw) {
      const j = a.value_json as any;
      // a number kept with its unit (value_json {unit}) is { value, unit } on screen
      if (j && typeof j === "object" && !Array.isArray(j) && typeof j.unit === "string") {
        base[a.question_id] = { value: a.value_number == null ? "" : String(a.value_number), unit: j.unit === "kg" ? "kg" : "lb" };
        continue;
      }
      if (j && typeof j === "object" && !Array.isArray(j) && j.recording_metadata) {
        liftMetadata.current.set(a.question_id, j.recording_metadata);
        base[a.question_id] = a.value_text ?? "";
        continue;
      }
      base[a.question_id] = a.value_json ?? a.value_text ?? a.value_number ?? "";
    }
    setLocal(base);
  }, [answersRaw]);

  // A form the coach lets them keep updating (a meet checklist) stays open after it's sent.
  const updating = !previewOnly && !scope.data?.readOnly && !!submission && submission.status !== "in_progress" && !!form?.allow_updates;
  const readOnly = previewOnly || !!scope.data?.readOnly || (!!submission && submission.status !== "in_progress" && !form?.allow_updates);

  // Typed answers save a beat after the last key (and when the box is left),
  // and each question's writes go one at a time, so an older keystroke can
  // never land after a newer one. Taps save at once.
  const pendingSaves = useRef(new Map<string, { timer: ReturnType<typeof setTimeout>; run: () => Promise<void> }>());
  // what the progress line says about saving: nothing until the first save, then Saving… / Saved
  const inFlight = useRef(0);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const saveChains = useRef(new Map<string, Promise<void>>());
  /** Answers whose save failed (after retries): sent again at Submit, which waits for them. */
  const failedAnswers = useRef(new Map<string, { q: NfQuestion; raw: any }>());
  function writeAnswer(q: NfQuestion, raw: any): Promise<void> {
    if (!submission || readOnly) return Promise.resolve();
    const payload: any = { submission_id: submission.id, question_id: q.id };
    if (isUnitValue(raw)) {
      payload.value_number = raw.value === "" || !Number.isFinite(Number(raw.value)) ? null : Number(raw.value);
      payload.value_json = { unit: raw.unit };
    } else if (q.question_type === "number" || q.question_type === "rating" || q.question_type === "slider") {
      payload.value_number = raw === "" || raw == null || !Number.isFinite(Number(raw)) ? null : Number(raw);
    } else if (NF_JSON_TYPES.has(q.question_type)) {
      payload.value_json = raw ?? [];
    } else {
      payload.value_text = raw == null ? null : String(raw);
      if (q.question_type === "date" && liftMetadata.current.has(q.id)) payload.value_json = { recording_metadata: liftMetadata.current.get(q.id) };
    }
    inFlight.current += 1;
    setSaveState("saving");
    let failed = false;
    const next = (saveChains.current.get(q.id) ?? Promise.resolve())
      // gym wifi: a dropped connection gets two more tries before it counts as failed
      .then(() => withRetry(() => upsertAnswer(payload), { retries: 2, shouldRetry: (e) => isTransientError(e) }))
      .then(() => { failedAnswers.current.delete(q.id); })
      .catch((e: any) => {
        failed = true;
        // kept so Submit can send it again, and never submits without it
        failedAnswers.current.set(q.id, { q, raw });
        toast.error("Couldn't save: " + e.message);
      })
      .finally(() => {
        inFlight.current -= 1;
        if (failed) setSaveState("error");
        else if (inFlight.current === 0) setSaveState((s) => (s === "error" ? s : "saved"));
      });
    saveChains.current.set(q.id, next);
    return next;
  }
  function saveAnswer(q: NfQuestion, raw: any, opts: { defer?: boolean; detected?: boolean } = {}) {
    if (!submission || previewOnly) return;
    if (liftQuestionMeta(q)?.field === "date" && !opts.detected) {
      liftDateEdited.current.add(q.id);
      const meta = liftMetadata.current.get(q.id);
      if (meta) liftMetadata.current.set(q.id, {...meta, corrected:true});
    }
    setLocal((s) => ({ ...s, [q.id]: raw }));
    setFlagged((f) => (f.has(q.id) ? new Set([...f].filter((id) => id !== q.id)) : f));
    if (readOnly) return;
    const waiting = pendingSaves.current.get(q.id);
    if (waiting) clearTimeout(waiting.timer);
    if (opts.defer) {
      const run = () => {
        pendingSaves.current.delete(q.id);
        return writeAnswer(q, raw);
      };
      pendingSaves.current.set(q.id, { timer: setTimeout(() => void run(), 700), run });
      return;
    }
    pendingSaves.current.delete(q.id);
    return writeAnswer(q, raw);
  }
  /** Save whatever's still waiting (leaving a box, Submit). */
  async function flushSaves(id?: string) {
    const waiting = [...pendingSaves.current.entries()].filter(([qid]) => !id || qid === id);
    for (const [, w] of waiting) clearTimeout(w.timer);
    await Promise.all(waiting.map(([, w]) => w.run()));
    await Promise.all([...saveChains.current.values()]);
  }
  /** Submit: everything waiting goes, answers that failed earlier get one more try. */
  async function flushAllForSubmit() {
    await flushSaves();
    const failedBefore = [...failedAnswers.current.values()];
    if (failedBefore.length) await Promise.all(failedBefore.map(({ q, raw }) => writeAnswer(q, raw)));
    if (failedAnswers.current.size > 0) {
      throw new Error("Some answers didn't save, so this wasn't submitted. Check your connection and tap Submit again: your answers are still here.");
    }
  }
  // leaving the form: nothing typed is lost
  useEffect(
    () => () => {
      for (const w of pendingSaves.current.values()) {
        clearTimeout(w.timer);
        void w.run();
      }
    },
    [],
  );
  // questions Submit found unanswered (or out of range): outlined until they're answered
  const [flagged, setFlagged] = useState<Set<string>>(() => new Set());
  // prefilled one-line answers (their name) the athlete chose to change
  const [editingCompact, setEditingCompact] = useState<Set<string>>(() => new Set());
  // what's on screen now decides the follow-up questions, not just what was saved when it opened
  const liveAnswers = useMemo(() => {
    const m: Record<string, NfAnswer | undefined> = { ...answersMap };
    for (const [qid, v] of Object.entries(local)) {
      if (isUnitValue(v)) {
        m[qid] = { id: "", submission_id: submission?.id ?? "", question_id: qid, value_text: null, value_number: v.value === "" ? null : Number(v.value), value_json: { unit: v.unit } };
        continue;
      }
      m[qid] = {
        id: "",
        submission_id: submission?.id ?? "",
        question_id: qid,
        value_text: typeof v === "string" ? v : null,
        value_number: typeof v === "number" ? v : null,
        value_json: Array.isArray(v) ? v : null,
      };
    }
    return m;
  }, [answersMap, local, submission?.id]);

  // "Start from their last answer" (validation.remember): a form sent again opens on what they said
  // last time, so they only change what's different.
  const rememberQs = useMemo(() => questions.filter((q) => (q.validation as any)?.remember === true), [questions]);
  const { data: lastAnswers, isFetched: lastFetched } = useQuery({
    queryKey: ["nf-last-answers", formId, client?.id, submission?.id],
    enabled: !!client?.id && !!submission?.id && submission.status === "in_progress" && rememberQs.length > 0,
    queryFn: async () => {
      const { data: prev } = await supabase
        .from("nf_submissions")
        .select("id")
        .eq("form_id", formId)
        .eq("client_id", client!.id)
        .neq("id", submission!.id)
        .neq("status", "in_progress")
        .order("submitted_at", { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle();
      return prev ? listAnswers((prev as any).id) : [];
    },
  });

  // Save where each question starts as a real answer the first time the form opens, so required
  // checks, the coach and the AI all see it: a fact the app keeps beats their last answer, a starting
  // point only fills what they've never answered (startingAnswer). Waits for both reads, so which
  // one lands first never decides; never over an answer they already gave.
  const seeded = useRef(new Set<string>());
  const [carried, setCarried] = useState(false);
  useEffect(() => {
    if (readOnly || !submission || submission.status !== "in_progress" || !answersData) return;
    if (prefillQs.length && !prefillFetched) return;
    if (rememberQs.length && !lastFetched) return;
    let any = false;
    for (const q of questions) {
      const syncs = !!questionPrefill(q);
      const remembers = (q.validation as any)?.remember === true;
      if ((!syncs && !remembers) || answersMap[q.id] || seeded.current.has(q.id)) continue;
      const prev = remembers ? lastAnswers?.find((a) => a.question_id === q.id) : undefined;
      const start = startingAnswer(q, prefillProfile ?? null, prev ? rememberedValue(q, prev) : undefined);
      if (!start) continue;
      seeded.current.add(q.id);
      if (start.from === "last") any = true;
      void saveAnswer(q, start.value);
    }
    if (any) setCarried(true);
    // saveAnswer is recreated each render; the inputs below decide when to seed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readOnly, submission, answersData, prefillProfile, prefillFetched, lastAnswers, lastFetched, questions, prefillQs, rememberQs, answersMap]);

  const [busyQ, setBusyQ] = useState<Record<string, "uploading" | "removing" | "replacing" | undefined>>({});

  // Warn before leaving while a file upload/replace is in flight — those are
  // not idempotent and losing them mid-upload would corrupt the answer.
  useUnsavedWarning(
    !readOnly && Object.values(busyQ).some((v) => v === "uploading" || v === "replacing"),
  );

  // a video for the coach runs up to 10 minutes: a longer one opens the trimmer, and only that part uploads
  const trimmer = useVideoTrimmer();
  const readVideo = async (file: File) => {
    if (!looksLikeVideo(file)) return { ok: true as const, video: null };
    const res = await pickVideo(file, "coach", { trim: trimmer.request });
    if (!res.ok) {
      if (!res.cancelled) toast.error(res.reason);
      return { ok: false as const };
    }
    return { ok: true as const, video: res.video };
  };

  // Only an explicit capture tag may prefill the performed date. Never use File.lastModified.
  function suggestRecordingDate(q: NfQuestion, file: File) {
    const group = liftQuestionMeta(q);
    if (!group || group.field !== "video") return;
    const dateQ = questions.find(other => {
      const m = liftQuestionMeta(other);
      return m?.item_id === group.item_id && m.field === "date";
    });
    if (!dateQ || answeredNow(dateQ) || liftDateEdited.current.has(dateQ.id)) return;
    void readOriginalRecordingDate(file).then(meta => {
      if (!meta || liftDateEdited.current.has(dateQ.id) || liftMetadata.current.has(dateQ.id)) return;
      liftMetadata.current.set(dateQ.id, { recorded_at: meta.recordedAt, source: meta.source });
      void saveAnswer(dateQ, meta.date, {detected:true});
    }).catch(()=>{ /* Missing metadata is normal. */ });
  }

  async function handleFileUpload(q: NfQuestion, file: File) {
    if (!submission || !client) return;
    setBusyQ((s) => ({ ...s, [q.id]: "uploading" }));
    try {
      const read = await readVideo(file);
      if (!read.ok) return;
      suggestRecordingDate(q, file);
      await uploadFormFile({ clientId: client.id, submissionId: submission.id, questionId: q.id, file, video: read.video });
      toast.success("Uploaded");
      qc.invalidateQueries({ queryKey: ["nf-files", submission.id] });
    } catch (e: any) {
      toast.error("Upload failed: " + e.message);
    } finally {
      setBusyQ((s) => ({ ...s, [q.id]: undefined }));
    }
  }

  async function handleFileRemove(q: NfQuestion, fileId: string) {
    if (!submission) return;
    setBusyQ((s) => ({ ...s, [q.id]: "removing" }));
    try {
      await removeFormFile(fileId);
      toast.success("Removed");
      qc.invalidateQueries({ queryKey: ["nf-files", submission.id] });
    } catch (e: any) {
      toast.error("Couldn't remove: " + e.message);
    } finally {
      setBusyQ((s) => ({ ...s, [q.id]: undefined }));
    }
  }

  async function handleFileReplace(q: NfQuestion, fileId: string, file: File) {
    if (!submission || !client) return;
    setBusyQ((s) => ({ ...s, [q.id]: "replacing" }));
    try {
      const read = await readVideo(file);
      if (!read.ok) return;
      await replaceFormFile({ fileId, clientId: client.id, file, video: read.video });
      toast.success("Replaced");
      qc.invalidateQueries({ queryKey: ["nf-files", submission.id] });
    } catch (e: any) {
      toast.error("Replace failed: " + e.message);
    } finally {
      setBusyQ((s) => ({ ...s, [q.id]: undefined }));
    }
  }

  /** Items a ranking or a choice draws from another question (the meets picked earlier). */
  function sourceItems(q: NfQuestion) {
    const from = (q.validation as any)?.options_from;
    if (typeof from !== "string") return null;
    return meetItems(local[from]);
  }
  function rankItemsFor(q: NfQuestion) {
    return sourceItems(q) ?? ((q.options ?? []) as string[]).map((o) => ({ key: o, label: o }));
  }

  /** Answered as it's on screen: a checklist's must-haves marked, a ranking always (it's in order already). */
  function answeredNow(q: NfQuestion): boolean {
    if (q.question_type === "checklist") return checklistAnswered(visibleItems(checklistItems(q), liveAnswers), local[q.id], !!q.required);
    if (q.question_type === "ranking") return rankItemsFor(q).length > 0 || isAnswered(q, local[q.id], files);
    if (liftQuestionMeta(q)?.field === "video" && typeof local[q.id] === "string" && /^(set|lift):[0-9a-f-]{36}$/i.test(local[q.id])) return true;
    return isAnswered(q, local[q.id], files);
  }

  async function handleSubmit() {
    if (!submission || readOnly) return;
    if (questions.some(q=>liftQuestionMeta(q)) && Object.values(busyQ).some(Boolean)) throw new Error("Wait for your uploads to finish before submitting.");
    const legacyView = form ? finalPrepView(form, questions) : null;
    const visible = questions.filter((q) => !legacyView?.hidden.has(q.id) && shouldShowQuestion(q, liveAnswers));
    const missing = visible.filter((q) => q.required && !answeredNow(q));
    const off = visible.filter((q) => q.question_type === "number" && numberIssue(q, local[q.id]));
    if (missing.length > 0 || off.length > 0) {
      // outline them and take them to the first one
      const ids = new Set([...missing, ...off].map((q) => q.id));
      setFlagged(ids);
      const first = visible.find((q) => ids.has(q.id));
      if (first) document.getElementById(`q-${first.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      throw new Error(
        missing.length > 0
          ? missing.length === 1
            ? "Answer the highlighted question"
            : `Answer the ${missing.length} highlighted questions`
          : "Check the highlighted answer",
      );
    }
    // a ranking nobody moved is answered in the order it's shown
    for (const q of visible) {
      if (q.question_type !== "ranking") continue;
      const list = alignRanking(local[q.id], rankItemsFor(q));
      const stored = Array.isArray(local[q.id]) ? (local[q.id] as any[]) : [];
      if (list.length && (stored.length !== list.length || list.some((l, i) => stored[i]?.key !== l.key || stored[i]?.label !== l.label))) {
        void saveAnswer(q, list);
      }
    }
    // typed answers still waiting to save go first; never submit with one missing
    await flushAllForSubmit();
    await submitSubmission(submission.id);
    // Unlock explicitly required forms only after the actual submission is saved.
    void qc.invalidateQueries({ queryKey: ["my-requirements"] });
    void qc.invalidateQueries({ queryKey: ["my-account-records"] });
    // A sex answer here is the athlete's answer everywhere: keep the profile in step.
    const sexQ = prefillQs.find((q) => questionPrefill(q) === "sex");
    const nextSex = sexQ ? sexFromAnswer(local[sexQ.id]) : null;
    if (client?.id && nextSex && nextSex !== prefillProfile?.sex) {
      void supabase
        .from("clients")
        .update({ sex: nextSex })
        .eq("id", client.id)
        .then(({ error }) => {
          if (error) console.warn("Couldn't save sex to profile", error.message);
          else qc.invalidateQueries({ queryKey: ["athlete-sex"] });
        });
    }
    feedback("success");
    // tells the coach, and (a Nutrition Update Request) writes the AI targets + meal plan on the server
    fireAppEvent("form_submitted", submission.id);
    if (competitionId || submission.competition_id) invalidateCompetitionForms(qc);
    qc.invalidateQueries({ queryKey: ["nf-current-submission", formId, client?.id] });
    qc.invalidateQueries({ queryKey: ["nf-submissions-for-client", client?.id] });
  }

  const loadFailed = clientQuery.isError || formsQuery.isError || scope.isError || submissionQuery.isError ||
    questionsQuery.isError || askQuery.isError || answersQuery.isError || filesQuery.isError;
  const noClient = !authLoading && (!portalUserId || (clientQuery.isSuccess && !client));
  const loadingForm = !form || (!submission && !((previewOnly || scope.data?.readOnly) && submissionQuery.isSuccess)) ||
    (form.kind !== "external" && !scope.data?.questions && !questionsQuery.isSuccess) || waitingOnAsk ||
    (!!submission?.id && (!answersQuery.isSuccess || !filesQuery.isSuccess));
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (!loadingForm || loadFailed || noClient) return;
    const timer = setTimeout(() => setSlow(true), 12000);
    return () => clearTimeout(timer);
  }, [formId, targetClientId, loadingForm, loadFailed, noClient]);

  if (loadFailed || noClient) {
    return (
      <>
        {!embedded && <PageHeader title="Form unavailable" backTo="/portal/messages" backLabel="Back to Messages" />}
        <div className="mx-auto max-w-2xl p-4" role="alert">
          <Card className="border-border bg-card p-5 text-sm">
            <p className="font-semibold">Couldn't open this form</p>
            <p className="mt-1 text-muted-foreground">{noClient ? "This form is not linked to your current account." : "Something went wrong while loading the form. Please try again."}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {!noClient && <Button onClick={() => {
                for (const query of [clientQuery, formsQuery, scope, questionsQuery, askQuery, submissionQuery, answersQuery, filesQuery]) {
                  if (query.isError) void query.refetch();
                }
              }}>Try again</Button>}
              <Button variant="outline" onClick={closeOrBack}>Back to Messages</Button>
            </div>
          </Card>
        </div>
      </>
    );
  }
  if (client?.id && formsFetched && !formsQuery.isFetching && !scope.isFetching && !form) {
    return (
      <>
        {!embedded && (
          <PageHeader title="Check-In unavailable" backTo="/portal/messages" backLabel="Back to Messages" />
        )}
        <div className="mx-auto max-w-2xl p-4 md:p-8">
          <Card className="border-border bg-card p-6 text-sm text-muted-foreground">
            This form is not currently assigned, active, or available in your portal.
            <div className="mt-4">
              <Button variant="outline" onClick={() => closeOrBack()}>
                <ArrowLeft className="mr-2 h-4 w-4" /> Back to Check-Ins
              </Button>
            </div>
          </Card>
        </div>
      </>
    );
  }

  if (loadingForm || !form) {
    return (
      <div className="grid min-h-[60vh] place-items-center" role="status">
        {slow ? (
          <div className="space-y-3 text-center text-sm text-muted-foreground">
            <p>This form is taking longer than expected.</p>
            <Button variant="outline" onClick={closeOrBack}>Back to Messages</Button>
          </div>
        ) : <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />}
      </div>
    );
  }

  if (form.kind === "external" && previewOnly) {
    return <Card className="p-4 text-sm text-muted-foreground">This external form is read-only in account preview.</Card>;
  }
  if (form.kind === "external" && submission) {
    return (
      <ExternalFormView
        form={form}
        client={client}
        submission={submission}
        onMarkSubmitted={async () => {
          await submitSubmission(submission.id);
          fireAppEvent("form_submitted", submission.id);
          toast.success("Marked as submitted");
          qc.invalidateQueries({ queryKey: ["nf-current-submission", formId, client?.id] });
          qc.invalidateQueries({ queryKey: ["nf-submissions-for-client", client?.id] });
        }}
        onBack={closeOrBack}
        embedded={embedded}
      />
    );
  }

  const legacyView = finalPrepView(form, questions);
  const shownQuestions = questions.filter((q) => !legacyView?.hidden.has(q.id) && shouldShowQuestion(q, liveAnswers));
  const liftGroups = groupLiftQuestions(shownQuestions).map(group => ({ ...group, items: group.items.map(item => ({ ...item, title: legacyView?.titles.get(item.id) ?? item.title })) }));
  const dynamicFinalPrep = !!legacyView;
  const rowHasData = (item: (typeof liftGroups)[number]["items"][number]) => item.questions.some(q=>q.question_type!=="info"&&(answeredNow(q)||!!busyQ[q.id]||flagged.has(q.id)));
  const displayedLiftGroups = liftGroups.map(group=>({...group, items: dynamicFinalPrep ? visibleFinalPrepItems(group.items,revealedLiftIds,rowHasData) : group.items}));
  const liftGrid = dynamicFinalPrep ? "grid grid-cols-[24px_minmax(64px,1fr)_44px_44px_44px_44px] items-center gap-1 sm:grid-cols-[minmax(54px,0.7fr)_minmax(88px,1.3fr)_56px_56px_44px_44px]" : "grid grid-cols-[minmax(0,1fr)_minmax(88px,1.15fr)_48px_44px_44px] items-center gap-1";
  const liftCount = liftGroups.reduce((n,g)=>n+g.items.length,0);
  const liftsProvided = liftGroups.reduce((n,g)=>n+g.items.filter(i=>i.questions.some(q=>q.question_type!=="info"&&answeredNow(q))).length,0);
  const checklists = shownQuestions.filter((q) => q.question_type === "checklist");
  const progress = liftCount ? {done:liftsProvided,total:liftCount} : checklists.length
    ? checklistTotals(checklists, local, liveAnswers)
    : formProgress(shownQuestions.filter((q) => q.required).map((q) => ({ answered: answeredNow(q) })));
  // Everything marked Still need, critical first: what's left to sort before the meet.
  const stillToSort = checklists
    .flatMap((q) => {
      const states = checklistStates(local[q.id]);
      return visibleItems(checklistItems(q), liveAnswers)
        .filter((i) => states.get(i.key) === "need")
        .map((i) => ({ questionId: q.id, label: i.label, critical: i.priority === "critical" }));
    })
    .sort((a, b) => Number(b.critical) - Number(a.critical));
  const meet = form.form_type === MEET_CHECKLIST_FORM_TYPE ? meetFacts(questions, liveAnswers) : null;
  const sent = !!submission && submission.status !== "in_progress";
  // what Submit would stop on, in order: the end of the form offers the first one
  const stillMissing = shownQuestions.filter((q) => q.required && q.question_type !== "info" && !answeredNow(q));
  const numbered = shownQuestions.filter((x) => x.question_type !== "info" && x.question_type !== "checklist");
  const mark = requiredMark(numbered);
  const goTo = (id: string) => document.getElementById(`q-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" });

  return (
    <>
      {trimmer.element}
      {embedded ? (
        sent && (
          <div className="flex items-center justify-end px-1 pb-1">
            <Badge className={statusTone(submission.status) + " border"}>{statusLabel(submission.status)}</Badge>
          </div>
        )
      ) : (
        <PageHeader
          backTo="/portal/messages"
          backLabel="Back to Messages"
          title={form.title}
          subtitle={submission?.period_start ? `Week of ${submission.period_start}` : undefined}
          // while they're filling it in the progress line says where it stands; a status badge only once it's news
          actions={sent ? <Badge className={statusTone(submission.status) + " border"}>{statusLabel(submission.status)}</Badge> : undefined}
        />
      )}

      <div
        className={embedded ? "mx-auto max-w-3xl space-y-3" : "form-page-end mx-auto max-w-3xl space-y-3 px-4 pt-3 md:p-8"}
        // nothing fixed over the form: its end is the end of the page, clear of the tab bar or the sheet's edge
        style={{ paddingBottom: embedded ? "max(env(safe-area-inset-bottom), 1rem)" : "1.5rem" }}
      >
        {previewOnly && <p className="rounded-xl bg-muted px-3.5 py-2.5 text-sm text-muted-foreground">Account preview · No answers will be saved.</p>}
        {review && (
          <Card className="border-emerald-500/30 bg-emerald-500/5 p-4">
            <div className="mb-2 text-xs font-bold uppercase tracking-wider text-emerald-600">
              Coach Reply
            </div>
            <p className="whitespace-pre-wrap text-sm">{review.reply_text}</p>
            <div className="mt-3">
              <Link to="/portal/messages">
                <Button variant="outline" size="sm">
                  <MessageCircle className="mr-2 h-4 w-4" /> Continue in Messenger
                </Button>
              </Link>
            </div>
          </Card>
        )}

        {meet ? <MeetLine name={meet.meetName} date={meet.meetDate} /> : finalPrepContext ? <MeetLine name={finalPrepContext.name} date={finalPrepContext.date} /> : null}
        {finalPrepContext?.clean_sport_needed ? (
          <p className="rounded-xl bg-muted p-3 text-sm">
            Have you completed the Clean Sport course for this meet? Add your certificate to Files and tell your coach about any renewal or eligibility concerns below. Keep the certificate and membership card offline or printed.
          </p>
        ) : null}
        {stillToSort.length > 0 && <StillToSort rows={stillToSort} onGo={goTo} />}

        {!readOnly && <ProgressLine done={progress.done} total={progress.total} noun={dynamicFinalPrep ? "open-lifts" : liftCount ? "lifts" : checklists.length ? "checked" : "required"} save={saveState} />}

        {carried && !readOnly && (
          <p className="rounded-xl bg-muted px-3.5 py-2.5 text-[14px]" data-form-carried>
            Your last answers are filled in. Change anything that's different now.
          </p>
        )}

        {!!liftCount && <p className="px-1 text-sm leading-snug text-muted-foreground whitespace-pre-wrap">{legacyView?.instructions ?? liftRequestInstructions(form.description)}</p>}
        {displayedLiftGroups.map(group=><section key={group.exercise} className="space-y-1 border-b border-border/60 pb-3" data-lift-request-group>
          <div className="flex items-center justify-between gap-2 px-1">
            <h3 className="text-base font-semibold">{group.exercise}</h3>
            <span className="text-xs tabular-nums text-muted-foreground">{dynamicFinalPrep ? `${group.items.filter(i=>i.questions.some(q=>q.question_type!=="info"&&answeredNow(q))).length} added` : `${group.items.filter(i=>i.questions.some(q=>q.question_type!=="info"&&answeredNow(q))).length}/${group.items.length}`}</span>
          </div>
          <div className={cn(liftGrid,"text-center text-[11px] text-muted-foreground")}>
            <span className="text-left">{dynamicFinalPrep?"#":"Lift"}</span><span>Weight</span>{dynamicFinalPrep&&<span>Reps</span>}<span>RPE</span><span>Video</span><span>More</span>
          </div>
          {group.items.map(item=>{
            const fields=item.questions.filter(q=>q.question_type!=="info");
            const heading=item.questions.find(q=>q.question_type==="info");
            const mediaOpen=openLift===item.id;
            const primaryFields=dynamicFinalPrep?["weight","reps","rpe","video"]:["weight","rpe","video"];
            const detailsOpen=openLiftDetails===item.id || fields.some(q=>flagged.has(q.id)&&!primaryFields.includes(liftQuestionMeta(q)?.field??""));
            const weight=fields.find(q=>liftQuestionMeta(q)?.field==="weight");
            const rpe=fields.find(q=>liftQuestionMeta(q)?.field==="rpe");
            const reps=fields.find(q=>liftQuestionMeta(q)?.field==="reps");
            const repsIssue=dynamicFinalPrep&&reps?numberIssue(reps,local[reps.id]):null;
            const video=fields.find(q=>liftQuestionMeta(q)?.field==="video");
            const units=weight?questionUnits(weight):null;
            const preferredUnit=prefillProfile?.bodyweight?.unit??units?.[0]??"kg";
            const cur:UnitValue=weight&&isUnitValue(local[weight.id])?local[weight.id]:{value:weight&&local[weight.id]!=null?String(local[weight.id]):"",unit:preferredUnit};
            const weightIssue=weight?numberIssue(weight,local[weight.id]):null;
            const rpeIssue=rpe?numberIssue(rpe,local[rpe.id]):null;
            const linkedVideo = video ? local[video.id] : null;
            const liftClientId = client?.id;
            const videoAdded=!!video&&(answeredNow(video)||!!local[video.id]);
            const otherFields=fields.filter(q=>!primaryFields.includes(liftQuestionMeta(q)?.field??""));
            const detailAdded=otherFields.some(answeredNow);
            const questionInput=(q:NfQuestion)=><QuestionInput q={q} value={local[q.id]} files={files.filter(f=>f.question_id===q.id)} readOnly={!!readOnly} busy={busyQ[q.id]} onChange={(v,typed)=>saveAnswer(q,v,{defer:typed})} onDone={()=>void flushSaves(q.id)} onUpload={file=>handleFileUpload(q,file)} onRemove={id=>handleFileRemove(q,id)} onReplace={(id,file)=>handleFileReplace(q,id,file)}/>;
            return <div key={item.id} className="space-y-1 py-0.5" data-lift-request-row>
              <div className={liftGrid}>
                <span className="min-w-0 break-words text-[13px] font-medium leading-tight" title={item.title}>{dynamicFinalPrep?<><span className="sm:hidden" aria-hidden>{item.title.replace("Lift ","")}</span><span className="sr-only sm:not-sr-only">{item.title}</span></>:item.title}</span>
                {weight?<div id={`q-${weight.id}`} data-lift-primary-field="weight" className={cn("flex h-11 min-w-0 items-center rounded-lg border bg-background",weightIssue&&"border-destructive")}>
                  <input aria-label={`${group.exercise} ${item.title} weight`} className="min-w-0 flex-1 bg-transparent px-1 text-center text-base tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60" inputMode="decimal" type="text" placeholder="—" value={cur.value} disabled={!!readOnly} onChange={e=>void saveAnswer(weight,{value:e.target.value.replace(",",".").replace(/[^0-9.]/g,"").replace(/(\..*)\./g,"$1"),unit:cur.unit},{defer:true})} onBlur={()=>void flushSaves(weight.id)}/>
                  <button type="button" aria-label={`${group.exercise} ${item.title} weight unit: ${cur.unit}; switch unit`} disabled={!!readOnly} className="h-11 shrink-0 px-1.5 text-xs text-muted-foreground" onClick={()=>void saveAnswer(weight,{value:cur.value,unit:cur.unit==="kg"?"lb":"kg"})}>{cur.unit}</button>
                </div>:<span/>}
                {dynamicFinalPrep&&(reps?<input id={`q-${reps.id}`} aria-label={`${group.exercise} ${item.title} reps`} data-lift-primary-field="reps" className={cn("h-11 w-full min-w-0 rounded-lg border bg-background px-0.5 text-center text-base tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",repsIssue&&"border-destructive")} type="text" inputMode="numeric" placeholder="—" value={local[reps.id]==null?"":String(local[reps.id])} disabled={!!readOnly} onChange={e=>void saveAnswer(reps,e.target.value.replace(/[^0-9]/g,""),{defer:true})} onBlur={()=>void flushSaves(reps.id)}/>:<span/>)}
                {rpe?<input id={`q-${rpe.id}`} aria-label={`${group.exercise} ${item.title} RPE`} data-lift-primary-field="rpe" className={cn("h-11 w-full min-w-0 rounded-lg border bg-background px-0.5 text-center text-base tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",rpeIssue&&"border-destructive")} type="text" inputMode="decimal" enterKeyHint="done" placeholder="—" value={local[rpe.id]==null?"":String(local[rpe.id])} disabled={!!readOnly} aria-invalid={!!rpeIssue} onChange={e=>void saveAnswer(rpe,e.target.value.replace(",",".").replace(/[^0-9.]/g,"").replace(/(\..*)\./g,"$1"),{defer:true})} onBlur={()=>void flushSaves(rpe.id)}/>:<span/>}
                {video?<button type="button" id={`q-${video.id}`} aria-expanded={mediaOpen} aria-label={`${group.exercise} ${item.title} video`} title={videoAdded?"Video added":"Add video"} onClick={()=>setOpenLift(v=>v===item.id?null:item.id)} className={cn("grid h-11 w-11 place-items-center rounded-lg border bg-background",videoAdded?"text-success":"text-muted-foreground")}>{busyQ[video.id]?<Loader2 className="h-4 w-4 animate-spin"/>:videoAdded?<Check className="h-5 w-5"/>:<Video className="h-5 w-5"/>}</button>:<span/>}
                <button type="button" aria-expanded={detailsOpen} aria-label={`${group.exercise} ${item.title} additional details`} title={dynamicFinalPrep?"Date and notes":"Reps, date and notes"} onClick={()=>setOpenLiftDetails(v=>v===item.id?null:item.id)} className={cn("grid h-11 w-11 place-items-center rounded-lg text-muted-foreground",detailAdded&&"text-foreground")}>{detailsOpen?<X className="h-4 w-4"/>:<Ellipsis className="h-5 w-5"/>}</button>
              </div>
              {(weightIssue||rpeIssue||repsIssue)&&<p className="text-xs text-destructive">{weightIssue||rpeIssue||repsIssue}</p>}
              {heading?.help_text&&<p className="px-1 text-xs text-muted-foreground whitespace-pre-wrap">{heading.help_text}</p>}
              {mediaOpen&&video&&<div className="space-y-2 rounded-lg bg-muted/30 p-2">
                {liftClientId && isLinkedLiftVideo(linkedVideo) && (
                  <FormMediaStrip items={[{
                    key: linkedVideo,
                    kind: "video",
                    name: `${group.exercise} video`,
                    caption: { title: group.exercise, lines: [item.title] },
                    source: {
                      cacheKey: `${liftClientId}:${linkedVideo}`,
                      resolve: () => resolveLinkedLiftVideo(linkedVideo, liftClientId),
                    },
                  }]} />
                )}
                {questionInput(video)}
                {client?.id&&<ExistingLiftPicker clientId={client.id} value={typeof local[video.id]==="string"?local[video.id]:""} disabled={!!readOnly||!!busyQ[video.id]} onPick={clip=>{
                  if(clip&&liftGroups.some(g=>g.items.some(i=>i.id!==item.id&&i.questions.some(q=>liftQuestionMeta(q)?.field==="video"&&local[q.id]===clip.ref)))){toast.error("This lift is already added. Choose another lift.");return;}
                  void saveAnswer(video,clip?.ref??"");if(!clip)return;
                  for(const field of fields){const m=liftQuestionMeta(field);if(!m||answeredNow(field))continue;if(m.field==="weight"&&clip.weight)void saveAnswer(field,clip.weight);if(m.field==="reps"&&clip.reps!=null)void saveAnswer(field,clip.reps);if(m.field==="rpe"&&clip.rpe!=null)void saveAnswer(field,clip.rpe);if(m.field==="date"&&clip.date)void saveAnswer(field,clip.date);if(m.field==="notes"&&clip.notes)void saveAnswer(field,clip.notes);}
                  setOpenLift(null);
                }}/>}
              </div>}
              {detailsOpen&&<div className="space-y-2 rounded-lg bg-muted/30 p-2">
                {liftRequestHint(item.title)&&<p className="text-xs text-muted-foreground">{liftRequestHint(item.title)}</p>}
                {otherFields.map(q=><div key={q.id} id={`q-${q.id}`} className="space-y-1"><p className="text-sm font-medium">{({reps:"Reps",date:"Date",notes:"Notes"} as Record<string,string>)[liftQuestionMeta(q)?.field??""]??q.label}</p>{questionInput(q)}{q.question_type==="number"&&numberIssue(q,local[q.id])&&<p className="text-xs text-destructive">{numberIssue(q,local[q.id])}</p>}</div>)}
              </div>}
            </div>;
          })}
          {dynamicFinalPrep&&!readOnly&&(()=>{const next=liftGroups.find(g=>g.exercise===group.exercise)?.items.find(i=>!group.items.some(shown=>shown.id===i.id));return next?<Button type="button" variant="ghost" className="h-11 w-full justify-start px-1 text-sm font-medium" aria-label={`Add lift for ${group.exercise}`} data-add-prep-lift onClick={()=>setRevealedLiftIds(prev=>new Set([...prev,next.id]))}><Plus className="mr-1 h-4 w-4"/> Add lift</Button>:<p className="px-1 text-xs text-muted-foreground">All available lift slots shown.</p>;})()}
        </section>)}
        {shownQuestions.filter(q=>!liftQuestionMeta(q)).map((q) => {
          if (q.question_type === "info") {
            return (
              <section key={q.id} id={`q-${q.id}`} className="px-1 pt-2" data-form-question="info">
                <h3 className="text-[19px] font-semibold leading-snug">{q.label}</h3>
                {q.help_text && <p className="mt-1 whitespace-pre-wrap text-[14px] leading-snug text-muted-foreground">{q.help_text}</p>}
              </section>
            );
          }
          if (q.question_type === "checklist") {
            return (
              <ChecklistSection
                key={q.id}
                q={q}
                value={local[q.id]}
                answers={liveAnswers}
                readOnly={!!readOnly}
                flagged={flagged.has(q.id)}
                onChange={(next) => saveAnswer(q, next)}
              />
            );
          }
          const units = q.question_type === "number" ? questionUnits(q) : null;
          if (units) {
            const cur: UnitValue = isUnitValue(local[q.id])
              ? local[q.id]
              : { value: local[q.id] == null || local[q.id] === "" ? "" : String(local[q.id]), unit: prefillProfile?.bodyweight?.unit ?? units[0] };
            const bw = questionPrefill(q) === "bodyweight" ? prefillProfile?.bodyweight : null;
            const hint = bw && !(cur.value !== "" && Number(cur.value) === bw.value && cur.unit === bw.unit)
              ? {
                  text: `Last weigh-in ${bw.value} ${bw.unit}, ${bw.ageDays === 0 ? "today" : bw.ageDays === 1 ? "yesterday" : new Date(`${bw.date}T00:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" })}`,
                  onUse: () => saveAnswer(q, { value: String(bw.value), unit: bw.unit }),
                }
              : null;
            return (
              <QuestionCard key={q.id} q={q} index={numbered.indexOf(q)} flagged={flagged.has(q.id)} mark={mark}>
                <UnitNumberInput
                  value={cur}
                  units={units}
                  readOnly={!!readOnly}
                  onChange={(next, typed) => saveAnswer(q, next, { defer: typed })}
                  onDone={() => void flushSaves(q.id)}
                  hint={hint}
                />
              </QuestionCard>
            );
          }
          const idx = numbered.indexOf(q);
          const issue = q.question_type === "number" ? numberIssue(q, local[q.id]) : null;
          const flag = flagged.has(q.id);
          // an answer that's still what the app knows (their schedule, birth year, profile) is one line
          // with Change, so a form sent again never asks them to re-read what's on file
          const app = readOnly ? null : prefillDetail(q, prefillProfile ?? null);
          const fromApp = !!app?.source && COMPACT_TYPES.has(q.question_type) && sameAnswer(app.value, local[q.id]);
          const namedCompact = (q.validation as any)?.compact && typeof local[q.id] === "string" && local[q.id].trim();
          if ((fromApp || namedCompact) && !editingCompact.has(q.id) && !flag) {
            return (
              <div
                key={q.id}
                id={`q-${q.id}`}
                className="flex scroll-mt-24 items-center gap-3 rounded-2xl border border-border bg-card py-2.5 pl-4 pr-2"
                data-form-compact
                data-form-question={q.question_type}
              >
                <QuestionNumber n={idx + 1} />
                <div className="min-w-0 flex-1">
                  <p className="text-[13px] leading-snug text-muted-foreground">{q.label}</p>
                  <p className="truncate text-[16px] font-semibold leading-snug">{answerShown(q, local[q.id])}</p>
                  {fromApp && (
                    <p className="text-[12px] leading-snug text-muted-foreground" data-form-prefilled>
                      {app!.source}
                    </p>
                  )}
                </div>
                {!readOnly && (
                  <Button
                    variant="ghost"
                    className="h-10 shrink-0 px-3 text-[15px]"
                    aria-label={`Change ${q.label}`}
                    onClick={() => setEditingCompact((s) => new Set(s).add(q.id))}
                  >
                    Change
                  </Button>
                )}
              </div>
            );
          }
          const note = readOnly ? null : prefillNote(q, prefillProfile ?? null, local[q.id]);
          return (
            <section
              key={q.id}
              id={`q-${q.id}`}
              className={cn("scroll-mt-24 rounded-2xl border bg-card p-4 transition-colors", flag ? "border-destructive ring-2 ring-destructive/20" : "border-border")}
              data-form-question={q.question_type}
            >
              <QuestionHead q={q} n={idx + 1} mark={mark} />
              {getQuestionReferenceImage(q) && (
                <QuestionReferenceImage src={getQuestionReferenceImage(q)!} label={q.label} />
              )}

              <div className="mt-3">
                <QuestionInput
                  q={q}
                  value={local[q.id]}
                  sourceItems={sourceItems(q)}
                  profile={prefillProfile ?? null}
                  files={files.filter((f) => f.question_id === q.id)}
                  readOnly={!!readOnly}
                  busy={busyQ[q.id]}
                  onChange={(v, typed) => saveAnswer(q, v, { defer: typed })}
                  onDone={() => void flushSaves(q.id)}
                  onUpload={(file) => handleFileUpload(q, file)}
                  onRemove={(fileId) => handleFileRemove(q, fileId)}
                  onReplace={(fileId, file) => handleFileReplace(q, fileId, file)}
                />
              </div>
              {note && (
                // filled in from what the app already knows; gone once they change it for this form
                <p className="mt-2 text-[13px] leading-snug text-muted-foreground" data-form-prefilled>
                  {note}
                </p>
              )}
              {issue ? (
                <p className="mt-2 text-[13px] font-semibold text-amber-600 dark:text-amber-400" data-form-number-issue>{issue}</p>
              ) : (
                flag && <p className="mt-2 text-[13px] font-semibold text-destructive">This one needs an answer</p>
              )}
            </section>
          );
        })}

        {updating && (
          // a form they keep updating (a meet checklist): changes are already saved, Done just closes it
          <section className="pt-2" data-form-finish data-form-update-bar>
            <Button
              className="h-12 w-full rounded-xl text-[16px] font-semibold"
              onClick={async () => {
                try {
                  await flushAllForSubmit();
                } catch {
                  toast.error("Some changes didn't save. Check your connection and tap Done again: they're still here.");
                  return;
                }
                qc.invalidateQueries({ queryKey: ["chat-form-request-status", formId] });
                closeOrBack();
              }}
            >
              <Check className="mr-2 h-5 w-5" /> {liftCount?"Done · changes saved":"Done"}
            </Button>
            <p className="mt-2 px-1 text-center text-[13px] leading-snug text-muted-foreground">Changes save as you go, and your coach sees them in your chat.</p>
          </section>
        )}

        {!readOnly && !updating && (
          // Submit is the end of the questionnaire, never a bar over it
          <section className="pt-2" data-form-finish data-form-submit-bar>
            {stillMissing.length > 0 ? (
              <button
                type="button"
                className="mb-2.5 flex min-h-[44px] w-full items-center justify-between gap-3 rounded-xl bg-muted px-3.5 py-2 text-left text-[14px]"
                onClick={() => {
                  const first = stillMissing[0];
                  setFlagged((f) => new Set(f).add(first.id));
                  document.getElementById(`q-${first.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
                }}
                data-form-missing
              >
                <span>{stillMissing.length === 1 ? "1 required question left" : `${stillMissing.length} required questions left`}</span>
                <span className="shrink-0 font-semibold">{stillMissing.length === 1 ? "Go to it" : "Go to the first"}</span>
              </button>
            ) : (
              progress.total > 0 &&
              !checklists.length && !liftCount && (
                <p className="mb-2.5 flex items-center gap-1.5 px-1 text-[14px] text-muted-foreground" data-form-complete>
                  <Check className="h-4 w-4 text-success" aria-hidden /> Every required question is answered
                </p>
              )
            )}
            <ActionButton
              onAction={handleSubmit}
              loadingLabel="Sending…"
              successLabel="Sent"
              successToast="Sent! Your coach will reply in your chat."
              jobLabel="Sending a form"
              jobDescription={form?.title ?? undefined}
              className="h-12 w-full rounded-xl bg-primary text-[16px] font-semibold"
              icon={<Send className="h-5 w-5" />}
            >
              {liftCount ? "Submit lifts" : form.button_label ||
                (form.title?.toLowerCase().includes("check")
                  ? "Submit Weekly Check-In"
                  : `Submit ${form.title}`)}
            </ActionButton>
            <p className="mt-2 px-1 text-center text-[13px] leading-snug text-muted-foreground" data-form-after-submit>
              {liftCount ? (Object.values(busyQ).some(Boolean) ? "Keep this screen open until uploads finish." : "Submit what you have. You can add more later.") : form.allow_updates ? "Your coach sees it in your chat, and you can keep updating it after." : "Your answers go to your coach in your chat."}
            </p>
          </section>
        )}
      </div>
    </>
  );
}

/** Question types an answer from the app can fold into one line (never a long answer or a file). */
const COMPACT_TYPES = new Set(["short_text", "number", "single_choice", "dropdown", "multi_choice"]);

/** An answer as one line: age classes by name, a number with its unit. */
function answerShown(q: NfQuestion, v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => (questionPrefill(q) === "age_class" ? ageClassName(String(x)) : String(x))).join(", ");
  if (isUnitValue(v)) return `${v.value} ${v.unit}`;
  const unit = q.question_type === "number" ? numberRange(q).unit : null;
  return unit ? `${v} ${unit}` : String(v ?? "");
}

function QuestionNumber({ n }: { n: number }) {
  return (
    <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-muted text-[12px] font-semibold tabular-nums text-muted-foreground" aria-hidden>
      {n}
    </span>
  );
}

/**
 * Which questions get a mark: the fewer kind. Most required → "Optional" on the rest, no asterisks;
 * most optional → an asterisk on the required ones (requiredMark, form-quick.ts).
 */
type RequiredMark = "optional" | "required";

/** A question's number, words (required or optional marked, never both) and help. */
function QuestionHead({ q, n, mark }: { q: NfQuestion; n: number; mark: RequiredMark }) {
  return (
    <div className="flex items-start gap-2.5">
      <span className="mt-px">
        <QuestionNumber n={n} />
      </span>
      <div className="min-w-0 flex-1">
        <h3 className="text-[16px] font-semibold leading-snug">
          {q.label}
          {q.required && mark === "required" && (
            <span className="ml-1 text-destructive" aria-label="required">*</span>
          )}
          {!q.required && mark === "optional" && <span className="ml-1.5 text-[13px] font-normal text-muted-foreground">Optional</span>}
        </h3>
        {q.help_text && <p className="mt-0.5 text-[14px] leading-snug text-muted-foreground">{q.help_text}</p>}
      </div>
    </div>
  );
}

/** How far along they are (required questions, or a checklist's items) and whether it's saved. Never fixed over the form. */
function ProgressLine({ done, total, noun, save }: { done: number; total: number; noun: "required" | "checked" | "lifts" | "open-lifts"; save: "idle" | "saving" | "saved" | "error" }) {
  const all = total > 0 && done >= total;
  const count = noun === "open-lifts" ? `${done} ${done===1?"lift":"lifts"} added` : total === 0 ? null : noun === "lifts" ? `${done}/${total} lifts added` : noun === "checked" ? `${done} of ${total} checked` : all ? `All ${total} required answered` : `${done} of ${total} required`;
  return (
    <div className="px-1" data-form-progress>
      <div className="flex items-center justify-between gap-3 text-[13px] leading-none text-muted-foreground">
        <span className="tabular-nums" data-form-progress-count>{count}</span>
        <span className={cn("inline-flex items-center gap-1", save === "error" && "text-destructive")} aria-live="polite" data-form-save={save}>
          {save === "saving" ? (
            "Saving…"
          ) : save === "saved" ? (
            <>
              <Check className="h-3.5 w-3.5" aria-hidden /> Saved
            </>
          ) : save === "error" ? (
            "Not saved, check your connection"
          ) : (
            "Saves as you go"
          )}
        </span>
      </div>
      {total > 0 && noun !== "open-lifts" && (
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div className={cn("h-full rounded-full transition-[width] duration-300", all ? "bg-success" : "bg-foreground/60")} style={{ width: `${Math.min(100, (done / total) * 100)}%` }} />
        </div>
      )}
    </div>
  );
}

/** Across every checklist on screen: items marked of items shown. */
function checklistTotals(qs: NfQuestion[], local: Record<string, any>, answers: Record<string, NfAnswer | undefined>) {
  let done = 0;
  let total = 0;
  for (const q of qs) {
    const items = visibleItems(checklistItems(q), answers);
    const states = checklistStates(local[q.id]);
    total += items.length;
    done += items.filter((i) => states.has(i.key)).length;
  }
  return { done, total };
}

/** The meet the checklist is for, how far out it is, and what's due now. */
function MeetLine({ name, date }: { name: string | null; date: string | null }) {
  if (!name && !date) return null;
  const today = todayLocal();
  const days = daysUntil(date, today);
  const step = currentStep(meetTimeline(date), today);
  const when = date ? new Date(`${date}T00:00:00`).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" }) : null;
  return (
    <div className="rounded-2xl border border-border bg-card px-4 py-3" data-meet-line>
      <p className="text-[16px] font-semibold leading-snug">{name ?? "Your meet"}</p>
      <p className="mt-0.5 text-[14px] text-muted-foreground">
        {[when, days != null && days >= 0 ? daysOutLabel(days) : null].filter(Boolean).join(" · ")}
        {step && days != null && days >= 0 ? ` · ${step.label}` : ""}
      </p>
    </div>
  );
}

/** One question's card: its number, words and help, then the input. */
function QuestionCard({ q, index, flagged, mark, children }: { q: NfQuestion; index: number; flagged: boolean; mark: RequiredMark; children: React.ReactNode }) {
  return (
    <section
      id={`q-${q.id}`}
      className={cn("scroll-mt-24 rounded-2xl border bg-card p-4 transition-colors", flagged ? "border-destructive ring-2 ring-destructive/20" : "border-border")}
      data-form-question={q.question_type}
    >
      <QuestionHead q={q} n={index + 1} mark={mark} />
      <div className="mt-3">{children}</div>
      {flagged && <p className="mt-2 text-[13px] font-semibold text-destructive">This one needs an answer</p>}
    </section>
  );
}

/**
 * The meet a checklist is for, from what the athlete can see: the meet their
 * coach sent it with (the assignment's settings), their next meet prep, or
 * their own Competition Calendar answers (meet-checklist.ts pickMeet).
 */
async function loadMeetGuess(clientId: string, formId: string, competitionId?: string|null) {
  const db = supabase as any;
  const today = todayLocal();
  const [{ data: assignment }, { data: preps }, { data: lastPlan }] = await Promise.all([
    db.from("nf_assignments").select("settings").eq("form_id", formId).eq("client_id", clientId).maybeSingle(),
    db.from("pl_preps").select("title, event_name, event_date, weight_class, status, archived").eq("client_id", clientId).gte("event_date", today).order("event_date").limit(5),
    db
      .from("nf_submissions")
      .select("id")
      .eq("form_id", COMPETITION_FORM_ID)
      .eq("client_id", clientId)
      .neq("status", "in_progress")
      .order("submitted_at", { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle(),
  ]);
  let plan = null as ReturnType<typeof competitionPlanFromAnswers> | null;
  if (lastPlan?.id) {
    const [{ data: qs }, answers] = await Promise.all([
      db.from("nf_questions").select("id, validation").eq("form_id", COMPETITION_FORM_ID),
      listAnswers(lastPlan.id),
    ]);
    if (qs?.length) plan = competitionPlanFromAnswers(qs, answers);
  }
  const settings=(assignment?.settings as any)??{};
  if(competitionId!==undefined){if(competitionId===null)return null;return settings.prep_competitions?.[competitionId]??(settings.competition_id===competitionId?settings.meet:null)??null;}
  const sent = settings.meet ?? null;
  return pickMeet({ sent, preps: preps ?? [], plan }, today);
}

/** Their last answer to a question as the form keeps it on screen (a checklist carries only its N/A items). */
function rememberedValue(q: NfQuestion, prev: NfAnswer): unknown {
  if (q.question_type === "checklist") return carriedChecklist(prev.value_json);
  const j = prev.value_json as any;
  if ((q.question_type === "number" || q.question_type === "rating") && j && typeof j === "object" && !Array.isArray(j) && typeof j.unit === "string") {
    return prev.value_number == null ? null : { value: String(prev.value_number), unit: j.unit === "kg" ? "kg" : "lb" };
  }
  if (NF_JSON_TYPES.has(q.question_type)) return prev.value_json;
  if (q.question_type === "number" || q.question_type === "rating" || q.question_type === "slider") return prev.value_number;
  return prev.value_text;
}

/**
 * Everything the form's synced questions read (form-prefill.ts), each source only when a question
 * asks for it, with the client's own login (RLS), so a coach previewing sees what the client would.
 */
async function loadPrefillProfile(clientId: string, userId: string | null | undefined, formId: string, keys: Set<PrefillKey>, competitionId?:string|null): Promise<PrefillProfile | null> {
  const db = supabase as any;
  const today = todayLocal();
  const wants = (...k: PrefillKey[]) => k.some((x) => keys.has(x));
  const since = new Date(Date.now() - TRAINING_TIME_DAYS * 86_400_000).toISOString();
  const [{ data }, plans, goals, starts, prep, competition] = await Promise.all([
    db.from("clients").select("sex, height_cm, preferred_height_unit, full_name, date_of_birth, committed_training_days, timezone").eq("id", clientId).maybeSingle(),
    wants("nutrition_plan")
      ? db.from("nutrition_targets").select("id, nutrition_target_days(id)").eq("client_id", clientId).neq("status", "Archived").limit(5)
      : Promise.resolve(null),
    wants("goal") ? db.from("client_goals_setup").select("nutrition_goal, main_goal").eq("client_id", clientId).maybeSingle() : Promise.resolve(null),
    wants("training_time")
      ? db.from("pl_day_completions").select("training_started_at, started_at").eq("client_id", clientId).not("completed_at", "is", null).gte("completed_at", since).order("completed_at", { ascending: false }).limit(TRAINING_TIME_RECENT)
      : Promise.resolve(null),
    wants("weight_class")
      ? db.from("pl_preps").select("weight_class, event_date, status, archived").eq("client_id", clientId).gte("event_date", today).not("weight_class", "is", null).order("event_date").limit(5)
      : Promise.resolve(null),
    // their competition profile: the class they compete in and the age classes they enter
    wants("age_class", "weight_class", "meet_weight_class")
      ? db.from("athlete_competition_profiles").select("weight_class, age_classes").eq("client_id", clientId).maybeSingle()
      : Promise.resolve(null),
  ]);
  if (!data) return null;
  // Unknown (lookup failed) is null, so nothing gets pre-answered.
  const has_nutrition_plan = !plans || plans.error ? null : ((plans.data ?? []) as any[]).some((t) => (t.nutrition_target_days ?? []).length > 0);
  const [meet, bodyweight, recent] = await Promise.all([
    wants("meet_name", "meet_date", "meet_weight_class") ? loadMeetGuess(clientId, formId, competitionId).catch(() => null) : Promise.resolve(null),
    wants("bodyweight") ? loadLatestWeighIn(clientId, userId).catch(() => null) : Promise.resolve(null),
    wants("weight_class") ? loadRecentBodyweight(clientId, userId).catch(() => null) : Promise.resolve(null),
  ]);
  const nextPrep = ((prep?.data ?? []) as any[]).find((p) => !p.archived && p.status !== "Archived" && String(p.weight_class ?? "").trim());
  return {
    ...data,
    has_nutrition_plan,
    meet,
    bodyweight,
    training_days: Array.isArray(data.committed_training_days) ? data.committed_training_days : null,
    goals: goals?.data ? { nutrition: goals.data.nutrition_goal ?? null, main: goals.data.main_goal ?? null } : null,
    training_starts: starts?.data ? workoutStartHours(starts.data, data.timezone) : null,
    prep_weight_class: nextPrep?.weight_class ?? null,
    recent_bodyweight: recent,
    season_year: seasonYear(),
    competition: competition?.data ? { weightClass: competition.data.weight_class ?? null, ageClasses: competition.data.age_classes ?? [] } : null,
  };
}

/** Their bodyweight now for a weight class: the week up to their latest weigh-in (within 2 weeks), averaged, in their unit. */
async function loadRecentBodyweight(clientId: string, userId: string | null | undefined): Promise<PrefillProfile["recent_bodyweight"]> {
  const db = supabase as any;
  const from = new Date(Date.now() - 21 * 86_400_000).toLocaleDateString("en-CA");
  const [{ data: bw }, { data: legacy }, { data: pref }, { data: cl }] = await Promise.all([
    userId ? db.from("progress_bodyweight").select("logged_date, weight_value, weight_unit").eq("user_id", userId).gte("logged_date", from).order("logged_date", { ascending: false }).limit(21) : Promise.resolve({ data: [] }),
    db.from("progress_metrics").select("entry_date, bodyweight, bodyweight_unit").eq("client_id", clientId).not("bodyweight", "is", null).gte("entry_date", from).order("entry_date", { ascending: false }).limit(21),
    userId ? db.from("bodyweight_unit_prefs").select("unit").eq("user_id", userId).maybeSingle() : Promise.resolve({ data: null }),
    db.from("clients").select("preferred_weight_unit").eq("id", clientId).maybeSingle(),
  ]);
  const toKg = (v: number, u: string | null) => (u === "kg" ? v : v / 2.2046226218);
  // one a day, the app's log winning a tie
  const byDay = new Map<string, number>();
  for (const r of (legacy ?? []) as any[]) byDay.set(String(r.entry_date).slice(0, 10), toKg(Number(r.bodyweight), r.bodyweight_unit ?? "lb"));
  for (const r of (bw ?? []) as any[]) byDay.set(String(r.logged_date).slice(0, 10), toKg(Number(r.weight_value), r.weight_unit));
  const days = [...byDay.entries()].filter(([, kg]) => Number.isFinite(kg) && kg > 0).sort((a, b) => b[0].localeCompare(a[0]));
  if (!days.length) return null;
  const latest = days[0][0];
  if (Date.parse(`${todayLocal()}T00:00:00Z`) - Date.parse(`${latest}T00:00:00Z`) > 14 * 86_400_000) return null;
  const week = days.filter(([d]) => Date.parse(`${latest}T00:00:00Z`) - Date.parse(`${d}T00:00:00Z`) < 7 * 86_400_000);
  const kg = week.reduce((s, [, v]) => s + v, 0) / week.length;
  const unit: "kg" | "lb" = pref?.unit === "kg" || pref?.unit === "lb" ? pref.unit : cl?.preferred_weight_unit === "kg" ? "kg" : "lb";
  return { value: Math.round((unit === "kg" ? kg : kg * 2.2046226218) * 10) / 10, unit, count: week.length };
}

/** Their latest weigh-in (the app's log, else the coach's older entries) in their bodyweight unit. */
async function loadLatestWeighIn(clientId: string, userId: string | null | undefined) {
  const db = supabase as any;
  const [{ data: bw }, { data: legacy }, { data: pref }, { data: cl }] = await Promise.all([
    userId
      ? db.from("progress_bodyweight").select("logged_date, weight_value, weight_unit").eq("user_id", userId).order("logged_date", { ascending: false }).limit(1).maybeSingle()
      : Promise.resolve({ data: null }),
    db.from("progress_metrics").select("entry_date, bodyweight, bodyweight_unit").eq("client_id", clientId).not("bodyweight", "is", null).order("entry_date", { ascending: false }).limit(1).maybeSingle(),
    userId ? db.from("bodyweight_unit_prefs").select("unit").eq("user_id", userId).maybeSingle() : Promise.resolve({ data: null }),
    db.from("clients").select("preferred_weight_unit").eq("id", clientId).maybeSingle(),
  ]);
  const toKg = (v: number, u: string | null) => (u === "kg" ? v : v / 2.2046226);
  const a = bw?.weight_value != null ? { date: String(bw.logged_date), kg: toKg(Number(bw.weight_value), bw.weight_unit), unit: bw.weight_unit } : null;
  const b = legacy?.bodyweight != null ? { date: String(legacy.entry_date).slice(0, 10), kg: toKg(Number(legacy.bodyweight), legacy.bodyweight_unit ?? "lb"), unit: legacy.bodyweight_unit ?? "lb" } : null;
  // the app's own log wins a tie
  const latest = a && b ? (b.date > a.date ? b : a) : a ?? b;
  const unit: "kg" | "lb" = pref?.unit === "kg" || pref?.unit === "lb" ? pref.unit : latest?.unit === "kg" ? "kg" : cl?.preferred_weight_unit === "kg" ? "kg" : "lb";
  return bodyweightSuggestion(latest ? { date: latest.date, kg: latest.kg } : null, unit, todayLocal());
}

/** Answered: a file uploaded, something picked, or words typed (spaces don't count). */
function isAnswered(q: NfQuestion, v: any, files: { question_id: string }[]): boolean {
  if (q.question_type === "file" || q.question_type === "video") return files.some((f) => f.question_id === q.id);
  const extra = extraAnswered(q.question_type, v, files.filter((f) => f.question_id === q.id).length);
  if (extra !== null) return extra;
  if (isUnitValue(v)) return v.value.trim() !== "" && Number.isFinite(Number(v.value));
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "string") return v.trim() !== "";
  return v !== undefined && v !== null;
}

function MeetPrepDictation({ onText }: { onText: (text: string) => void }) {
  const transcribe = useServerFn(transcribePainVoiceFn);
  const voice = useVoiceDictation({
    maxMs: 55_000,
    transcribe: (audio, mime) => transcribe({ data: { audio, mime, purpose: "meet_prep" } }),
    onText,
  });
  return <div className="flex items-center gap-2">
    <VoiceMicButton state={voice.state} onClick={voice.toggle} size="sm" variant="quiet" />
    <VoiceStatusLine voice={voice} className="flex-1" />
  </div>;
}

function QuestionInput({
  q,
  value,
  sourceItems,
  profile,
  files,
  readOnly,
  busy,
  onChange,
  onDone,
  onUpload,
  onRemove,
  onReplace,
}: {
  q: NfQuestion;
  value: any;
  /** A ranking's or choice's items from another question (the meets picked earlier). */
  sourceItems?: Array<{ key: string; label: string }> | null;
  profile?: { sex?: string | null; date_of_birth?: string | null } | null;
  files: any[];
  readOnly: boolean;
  busy?: "uploading" | "removing" | "replacing";
  /** `typed`: from the keyboard (saved a beat later); taps save at once. */
  onChange: (v: any, typed?: boolean) => void;
  /** Left the box: save what was typed now. */
  onDone: () => void;
  onUpload: (f: File) => void | Promise<void>;
  onRemove: (fileId: string) => void;
  onReplace: (fileId: string, file: File) => void;
}) {
  const opts = (q.options ?? []) as string[];
  const quick = quickAnswers(q);
  const exclusive = quickExclusive(q);
  // big enough for a thumb, 16px so iOS never zooms the page in
  const field = "h-12 rounded-xl px-3.5 text-[16px]";
  const v = (q.validation ?? {}) as Record<string, any>;
  if (q.question_type === "competitions") {
    return (
      <MeetsInput
        options={opts}
        noneLabel={typeof v.none_option === "string" ? v.none_option : null}
        value={value}
        readOnly={readOnly}
        onChange={(next, typed) => onChange(next, typed)}
      />
    );
  }
  if (q.question_type === "ranking") {
    const items = sourceItems ?? opts.map((o) => ({ key: o, label: o }));
    return (
      <RankingInput
        items={items}
        value={value}
        readOnly={readOnly}
        emptyText={sourceItems ? "Pick the meets you're considering above first." : "Nothing to put in order."}
        onChange={(next) => onChange(next)}
      />
    );
  }
  if ((q.question_type === "single_choice" || q.question_type === "dropdown") && sourceItems) {
    const labels = sourceItems.map((i) => i.label);
    if (!labels.length) return <p className="rounded-xl bg-muted px-3.5 py-3 text-[14px] text-muted-foreground">Pick the meets you're considering above first.</p>;
    return <ChoiceButtons options={labels} label={q.label} picked={(o) => value === o} readOnly={readOnly} onPick={(o) => onChange(value === o ? "" : o)} />;
  }
  if ((q.question_type === "single_choice" || q.question_type === "dropdown") && Array.isArray(v.group_prefixes) && v.group_prefixes.length) {
    return <GroupedChoice options={opts} prefixes={v.group_prefixes} value={typeof value === "string" ? value : ""} sex={profile?.sex} readOnly={readOnly} onChange={(o) => onChange(o)} />;
  }
  if (q.question_type === "short_text" || q.question_type === "long_text") {
    const text = typeof value === "string" ? value : value == null ? "" : String(value);
    const placeholder = quick.length ? "Or type your own…" : "Type your answer…";
    return (
      <div>
        {quick.length > 0 && (
          <QuickChips chips={quick} readOnly={readOnly} isOn={(c) => quickPicked(text, c)} onPick={(c) => onChange(toggleQuick(text, c, exclusive))} />
        )}
        {q.question_type === "short_text" ? (
          <Input
            className={field}
            value={text}
            disabled={readOnly}
            placeholder={placeholder}
            enterKeyHint="done"
            // a phone or an email opens the right keyboard
            type={v.input === "email" ? "email" : v.input === "tel" ? "tel" : "text"}
            inputMode={v.input === "email" ? "email" : v.input === "tel" ? "tel" : undefined}
            autoComplete={v.input === "email" ? "email" : v.input === "tel" ? "tel" : undefined}
            onChange={(e) => onChange(e.target.value, true)}
            onBlur={onDone}
          />
        ) : (
          <Textarea
            rows={3}
            className="min-h-[88px] rounded-xl px-3.5 py-3 text-[16px] leading-snug"
            value={text}
            disabled={readOnly}
            placeholder={placeholder}
            onChange={(e) => onChange(e.target.value, true)}
            onBlur={onDone}
          />
        )}
        {typeof v.meet_prep === "string" && !readOnly ? (
          <MeetPrepDictation onText={words => onChange([text, words].filter(Boolean).join("\n"))} />
        ) : null}
      </div>
    );
  }
  if (q.question_type === "number") {
    const { unit } = numberRange(q);
    const text = value == null ? "" : String(value);
    return (
      <div>
        {quick.length > 0 && (
          <QuickChips
            chips={quick}
            readOnly={readOnly}
            label={quickNumberLabel}
            isOn={(c) => text !== "" && Number(text) === Number(c)}
            onPick={(c) => onChange(text !== "" && Number(text) === Number(c) ? "" : c)}
          />
        )}
        <div className="relative">
          <Input
            // the number pad, without a number box's spinners or scroll-to-change
            type="text"
            inputMode="decimal"
            pattern="[0-9]*[.,]?[0-9]*"
            className={cn(field, "text-[17px] font-semibold tabular-nums", unit && "pr-16")}
            value={text}
            disabled={readOnly}
            placeholder={quick.length ? "Or type the number" : "Type a number"}
            enterKeyHint="done"
            onChange={(e) => onChange(e.target.value.replace(",", ".").replace(/[^0-9.]/g, "").replace(/(\..*)\./g, "$1"), true)}
            onBlur={onDone}
          />
          {unit && <span className="pointer-events-none absolute inset-y-0 right-3.5 flex items-center text-[14px] font-semibold text-muted-foreground">{unit}</span>}
        </div>
      </div>
    );
  }
  if (q.question_type === "date") {
    return <Input type="date" className={field} value={value ?? ""} disabled={readOnly} onChange={(e) => onChange(e.target.value)} />;
  }
  if (q.question_type === "rating") {
    const n = Number(value) || 0;
    return (
      <div className="grid grid-cols-5 gap-2" role="radiogroup" aria-label={q.label}>
        {Array.from({ length: 10 }, (_, i) => i + 1).map((i) => (
          <button
            key={i}
            type="button"
            role="radio"
            aria-checked={n === i}
            disabled={readOnly}
            onClick={() => onChange(n === i ? "" : i)}
            className={cn(
              "h-11 rounded-xl border text-[16px] font-semibold tabular-nums transition-colors active:scale-[0.97]",
              n === i ? "border-foreground bg-foreground text-background" : "border-border bg-background",
            )}
          >
            {i}
          </button>
        ))}
      </div>
    );
  }
  if (q.question_type === "single_choice" || q.question_type === "dropdown") {
    return <ChoiceButtons options={opts} label={q.label} picked={(o) => value === o} readOnly={readOnly} onPick={(o) => onChange(value === o ? "" : o)} />;
  }
  if (q.question_type === "multi_choice") {
    const arr: string[] = Array.isArray(value) ? value : [];
    return (
      <ChoiceButtons
        multi
        options={opts}
        label={q.label}
        picked={(o) => arr.includes(o)}
        readOnly={readOnly}
        onPick={(o) => onChange(arr.includes(o) ? arr.filter((x) => x !== o) : [...arr, o])}
        display={questionPrefill(q) === "age_class" ? ageClassLabel : undefined}
      />
    );
  }
  if (q.question_type === "time") return <TimeInput value={value} readOnly={readOnly} onChange={(t) => onChange(t)} />;
  if (q.question_type === "slider") return <SliderInput validation={v} value={value} readOnly={readOnly} label={q.label} onChange={(n) => onChange(n)} />;
  if (q.question_type === "acknowledgement") return <AcknowledgementInput value={value} readOnly={readOnly} label={q.label} onChange={(x) => onChange(x)} />;
  if (q.question_type === "signature") return <SignatureInput value={value} readOnly={readOnly} onChange={(x) => onChange(x)} />;
  if (q.question_type === "exercise") return <ExerciseInput value={value} readOnly={readOnly} onChange={(x) => onChange(x)} />;
  if (q.question_type === "sets") {
    // the unit the question asks in, else the one their weigh-ins are in
    const unit = (Array.isArray(v.units) && v.units[0] === "lb") || (profile as any)?.bodyweight?.unit === "lb" ? "lb" : "kg";
    return <SetsInput validation={v} value={value} readOnly={readOnly} unit={unit} onChange={(rows) => onChange(rows, true)} />;
  }
  if (q.question_type === "file" || q.question_type === "video" || q.question_type === "image") {
    return <FileQuestionInput q={q} files={files} readOnly={readOnly} busy={busy} onUpload={onUpload} onRemove={onRemove} onReplace={onReplace} />;
  }
  return null;
}

/**
 * A file, photo or video question: what's already sent as real previews (a
 * frame of each video, the photo itself; one tap plays or opens it), several
 * picked at once, the in-app camera beside the library, and each upload's
 * progress said as "Uploading 2 of 3".
 */
function FileQuestionInput({
  q,
  files,
  readOnly,
  busy,
  onUpload,
  onRemove,
  onReplace,
}: {
  q: NfQuestion;
  files: any[];
  readOnly: boolean;
  busy?: "uploading" | "removing" | "replacing";
  onUpload: (f: File) => void | Promise<void>;
  onRemove: (fileId: string) => void;
  onReplace: (fileId: string, file: File) => void;
}) {
  const v = (q.validation ?? {}) as Record<string, any>;
  const kind = q.question_type;
  const accept = kind === "video" ? "video/*" : kind === "image" ? "image/*" : typeof v.accept === "string" && v.accept ? v.accept : "*/*";
  const multiple = v.multiple === true || kind === "image";
  const [batch, setBatch] = useState<{ done: number; total: number } | null>(null);
  const items = useMemo(() => formFileItems(files, () => q.label), [files, q.label]);
  async function pickMany(list: FileList | null) {
    const picked = list ? Array.from(list) : [];
    if (!picked.length) return;
    setBatch({ done: 0, total: picked.length });
    try {
      // one at a time: each upload is resumable and the server checks each video
      for (let i = 0; i < picked.length; i++) {
        setBatch({ done: i, total: picked.length });
        await onUpload(picked[i]);
      }
    } finally {
      setBatch(null);
    }
  }
  const noun = kind === "video" ? "video" : kind === "image" ? "photo" : "file";
  return (
    <div className="space-y-3">
      {files.length > 0 && <FormMediaStrip items={items} compact={files.length > 1} />}
      {files.length > 0 && !readOnly && (
        <ul className="space-y-1.5 text-sm">
          {files.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 px-3 py-1.5">
              <span className="min-w-0 truncate text-[13px] text-muted-foreground">{f.original_name}</span>
              <div className="flex shrink-0 items-center gap-1">
                <label className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-md px-2 text-xs hover:bg-muted">
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{busy === "replacing" ? "Replacing…" : "Replace"}</span>
                  <input type="file" accept={accept} className="hidden" disabled={!!busy} onChange={(e) => { const nf = e.target.files?.[0]; if (nf) onReplace(f.id, nf); e.target.value = ""; }} />
                </label>
                <button type="button" disabled={!!busy} onClick={() => { if (confirm(`Remove this ${noun}?`)) onRemove(f.id); }} className="inline-flex h-8 items-center gap-1 rounded-md px-2 text-xs text-destructive hover:bg-destructive/10 disabled:opacity-50">
                  <X className="h-3.5 w-3.5" /> {busy === "removing" ? "Removing…" : "Remove"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {!readOnly && (multiple || files.length === 0) && (
        <div className="flex flex-wrap items-center gap-2">
          {(kind === "video" || kind === "image" || kind === "file") && <CheckinCamera video={kind === "video"} disabled={!!busy || !!batch} onFile={(f) => void onUpload(f)} />}
          <label className={cn("inline-flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-dashed border-border bg-muted/20 px-3.5 text-[14px] font-medium hover:bg-muted/40", (busy || batch) && "pointer-events-none opacity-60")}>
            {busy === "uploading" || batch ? <Loader2 className="h-4 w-4 animate-spin" /> : <Upload className="h-4 w-4" />}
            <span>
              {batch && batch.total > 1
                ? `Uploading ${batch.done + 1} of ${batch.total}…`
                : busy === "uploading" || batch
                  ? "Uploading…"
                  : files.length
                    ? `Add another ${noun}`
                    : `Choose ${multiple ? `${noun}s` : `a ${noun}`}`}
            </span>
            <input type="file" accept={accept} multiple={multiple} className="hidden" disabled={!!busy || !!batch} onChange={(e) => { void pickMany(e.target.files); e.target.value = ""; }} />
          </label>
        </div>
      )}
    </div>
  );
}

/**
 * A check-in's photo or video question: the app's shared capture camera (media/capture.ts, purpose
 * "checkin": 3:4 with the grid; a video question films only), beside Upload. Hidden where a page
 * can't use the camera (Upload's picker has the phone's camera there).
 */
function CheckinCamera({ video, disabled, onFile }: { video: boolean; disabled: boolean; onFile: (f: File) => void }) {
  const cam = useFilmCamera({ purpose: video ? undefined : "checkin", maxSeconds: video ? 120 : undefined, title: video ? "Check-in video" : "Check-in", onClip: onFile });
  const [ok, setOk] = useState(false);
  useEffect(() => setOk(canFilmInApp()), []);
  if (!ok) return null;
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => void cam.start()}
        className="inline-flex items-center gap-2 rounded-md border border-border bg-background px-3 py-2 text-sm font-medium hover:bg-muted/40 disabled:opacity-60"
        data-checkin-camera
      >
        <Camera className="h-4 w-4" /> {video ? "Film" : "Take photo"}
      </button>
      {cam.element}
    </>
  );
}

/** One-tap answers above a box: tap to add (or take out), then type anything else. */
function QuickChips({ chips, readOnly, isOn, onPick, label }: { chips: string[]; readOnly: boolean; isOn: (c: string) => boolean; onPick: (c: string) => void; label?: (c: string) => string }) {
  return (
    <div className="mb-2.5 flex flex-wrap gap-2" data-quick-answers>
      {chips.map((c) => {
        const on = isOn(c);
        return (
          <button
            key={c}
            type="button"
            disabled={readOnly}
            aria-pressed={on}
            onClick={() => onPick(c)}
            className={cn(
              "inline-flex min-h-[44px] items-center gap-1.5 rounded-full border px-3.5 text-[15px] font-medium transition-colors active:scale-[0.97] disabled:opacity-60",
              on ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground",
            )}
            data-quick-answer
          >
            {on && <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden />}
            {label ? label(c) : c}
          </button>
        );
      })}
    </div>
  );
}

/**
 * A question's choices as buttons a thumb can't miss: a single "Yes, I
 * agree" is one big tick, short ones share a row, the rest are full-width
 * rows (choiceLayout). Tap again to take it back.
 */
function ChoiceButtons({ options, label, picked, onPick, readOnly, multi = false, display }: { options: string[]; label: string; picked: (o: string) => boolean; onPick: (o: string) => void; readOnly: boolean; multi?: boolean; display?: (o: string) => string }) {
  const layout = choiceLayout(options);
  const role = multi ? "checkbox" : "radio";
  const text = (o: string) => (display ? display(o) : o);
  // selected reads neutral and strong (the screen's one red is Submit): a filled mark, a firm edge
  const mark = (on: boolean) => (
    <span
      className={cn(
        "grid h-5 w-5 shrink-0 place-items-center border-[1.5px] transition-colors",
        multi || layout === "agree" ? "rounded-[5px]" : "rounded-full",
        on ? "border-foreground bg-foreground text-background" : "border-muted-foreground/45 bg-background",
      )}
      aria-hidden
    >
      {on && <Check className="h-3 w-3" strokeWidth={3.5} />}
    </span>
  );
  const rowClass = (on: boolean) =>
    cn(
      "flex min-h-[46px] w-full items-center gap-3 rounded-xl border px-3.5 py-2.5 text-left text-[15px] leading-snug transition-colors active:scale-[0.99] disabled:opacity-60",
      on ? "border-foreground bg-foreground/[0.06] font-semibold" : "border-border bg-background font-medium",
    );
  if (layout === "agree") {
    const o = options[0];
    const on = picked(o);
    return (
      <button type="button" role="checkbox" aria-checked={on} disabled={readOnly} onClick={() => onPick(o)} className={rowClass(on)} data-choice-agree>
        {mark(on)}
        <span className="min-w-0">{text(o)}</span>
      </button>
    );
  }
  if (layout === "row") {
    return (
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }} role={multi ? "group" : "radiogroup"} aria-label={label}>
        {options.map((o) => {
          const on = picked(o);
          return (
            <button
              key={o}
              type="button"
              role={role}
              aria-checked={on}
              disabled={readOnly}
              onClick={() => onPick(o)}
              className={cn(
                "min-h-[46px] rounded-xl border px-2 text-[15px] font-semibold leading-tight transition-colors active:scale-[0.97] disabled:opacity-60",
                on ? "border-foreground bg-foreground text-background" : "border-border bg-background",
              )}
              data-choice
            >
              {text(o)}
            </button>
          );
        })}
      </div>
    );
  }
  if (layout === "chips") {
    return (
      <div className="flex flex-wrap gap-2" role={multi ? "group" : "radiogroup"} aria-label={label} data-choice-chips>
        {options.map((o) => {
          const on = picked(o);
          return (
            <button
              key={o}
              type="button"
              role={role}
              aria-checked={on}
              disabled={readOnly}
              onClick={() => onPick(o)}
              className={cn(
                "inline-flex min-h-[44px] items-center gap-1.5 rounded-full border px-3.5 text-[15px] font-medium transition-colors active:scale-[0.97] disabled:opacity-60",
                on ? "border-foreground bg-foreground text-background" : "border-border bg-background text-foreground",
              )}
              data-choice
            >
              {on && multi && <Check className="h-3.5 w-3.5" strokeWidth={3} aria-hidden />}
              {text(o)}
            </button>
          );
        })}
      </div>
    );
  }
  return (
    <div className="space-y-2" role={multi ? "group" : "radiogroup"} aria-label={label}>
      {options.map((o) => {
        const on = picked(o);
        return (
          <button key={o} type="button" role={role} aria-checked={on} disabled={readOnly} onClick={() => onPick(o)} className={rowClass(on)} data-choice>
            {mark(on)}
            <span className="min-w-0">{text(o)}</span>
          </button>
        );
      })}
    </div>
  );
}

function ExternalFormView({
  form,
  client,
  submission,
  onMarkSubmitted,
  onBack,
  embedded = false,
}: {
  form: any;
  client: any;
  submission: any;
  onMarkSubmitted: () => Promise<void> | void;
  onBack: () => void;
  embedded?: boolean;
}) {
  const [iframeFailed, setIframeFailed] = useState(false);
  const { data: assignmentId } = useQuery({
    queryKey: ["nf-assignment-for", form.id, client?.id],
    enabled: !!client?.id && !!form?.id,
    queryFn: async () => {
      const { data } = await supabase
        .from("nf_assignments")
        .select("id")
        .eq("form_id", form.id)
        .eq("client_id", client.id)
        .maybeSingle();
      return (data as any)?.id ?? null;
    },
  });
  const rawUrl = form.external_url as string | null;
  const url = rawUrl && form.requires_client_identity !== false
    ? buildFilloutUrl(rawUrl, client, {
        assignmentId: assignmentId ?? null,
        formId: form.id,
        periodStart: submission?.period_start ?? null,
      })
    : rawUrl;
  const openStyle = (form.open_style ?? "embed") as "embed" | "modal" | "new_tab";
  const submitted = submission.status !== "in_progress";
  const canEmbed = !!url && openStyle !== "new_tab" && !iframeFailed;

  return (
    <>
      {!embedded && (
        <PageHeader
          backTo="/portal/messages"
          backLabel="Back to Messages"
          title={form.title}
          subtitle={submission.period_start ? `Week of ${submission.period_start}` : undefined}
          actions={
            <div className="flex items-center gap-2">
              <Badge className={statusTone(submission.status) + " border"}>{statusLabel(submission.status)}</Badge>
            </div>
          }
        />
      )}
      <div className={embedded ? "mx-auto max-w-4xl space-y-4 pb-24" : "mx-auto max-w-4xl space-y-4 p-4 md:p-6"}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          {embedded ? (
            <Badge className={statusTone(submission.status) + " border"}>{statusLabel(submission.status)}</Badge>
          ) : (
            <Button variant="ghost" size="sm" onClick={onBack}>
              <ArrowLeft className="mr-1 h-4 w-4" /> Back to Check-Ins
            </Button>
          )}
          {url && (
            <Button asChild variant="outline" size="sm">
              <a href={url} target="_blank" rel="noreferrer">
                <ExternalLink className="mr-1 h-4 w-4" /> Open in new tab
              </a>
            </Button>
          )}
        </div>

        {form.description && (
          <Card className="border-border bg-card p-4 text-sm text-muted-foreground">{form.description}</Card>
        )}

        {!url ? (
          <Card className="border-border bg-card p-6 text-sm text-muted-foreground">
            This form doesn't have a link yet. Please contact your coach.
          </Card>
        ) : canEmbed ? (
          <Card className="overflow-hidden border-border bg-card">
            <iframe
              src={url}
              title={form.title}
              className="h-[75vh] w-full"
              onError={() => setIframeFailed(true)}
              allow="camera; microphone; clipboard-write; encrypted-media"
            />
          </Card>
        ) : (
          <Card className="border-dashed border-border bg-card p-6 text-center text-sm">
            <p className="text-muted-foreground">
              {iframeFailed
                ? "This form provider blocked embedding. Use the button below to open it."
                : "This form opens in a new tab."}
            </p>
            <Button asChild className="mt-3 bg-primary font-semibold">
              <a href={url} target="_blank" rel="noreferrer">
                <ExternalLink className="mr-2 h-4 w-4" />
                {form.button_label || `Open ${form.title}`}
              </a>
            </Button>
          </Card>
        )}

        <Card className="border-primary/30 bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="text-sm">
              {submitted
                ? "Marked as submitted. Your coach will follow up in messenger."
                : "Finished the form? Tap below so your coach knows to review it."}
            </div>
            <ActionButton
              onAction={async () => { await onMarkSubmitted(); }}
              disabled={submitted}
              loadingLabel="Marking…"
              successLabel="Submitted"
              successToast={submitted ? false : "Marked submitted"}
              jobLabel="Marking form submitted"
              jobDescription={form?.title ?? undefined}
              className="bg-primary font-semibold"
              icon={<Check className="h-4 w-4" />}
            >
              {submitted ? "Submitted" : "Mark as submitted"}
            </ActionButton>
          </div>
        </Card>
      </div>
    </>
  );
}
