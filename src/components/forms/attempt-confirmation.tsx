import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ATTEMPTS, applyAttemptChoices, attemptChoicesSchema, LIFT_LABEL, compatibleAttemptChoices, confirmationIssue, reviewFeedback,
  missingReviewDetails, REVIEW_FIELDS, type ReviewField, type ReviewPrompt, type AttemptConfirmation as ReviewAnswer,
  type AttemptAlternatives, type AttemptChoices } from "@/lib/competition/attempt-confirmation";
import { attemptCondition, attemptOptions, LIFTS, projectionDetails, emptyGameplan, type AttemptLine } from "@/lib/competition/gameplan";
import { readAttemptConfirmationFn, reviewAttemptConfirmationFn, submitAttemptConfirmationFn, requestMeetReviewDetailsFn } from "@/lib/competition/workspace-forms.functions";
import type { Lift } from "@/lib/competition/types";
import type { ReviewSelection } from "@/lib/competition/workspace-forms.server";

const attemptLabel = { opener: "Opener", second: "Second", third: "Third" };
const displayKg = (kg: number | null | undefined) => kg == null ? "—" : `${kg} kg`;

export function invalidateCompetitionForms(qc: ReturnType<typeof useQueryClient>) {
  for (const key of ["competition-forms", "attempt-confirmation", "form-library-stats", "form-responses", "form-submissions",
    "nf-submissions-for-client", "form-default-competition", "client-forms-overview", "chat-form-request-status", "admin-nav-badges"]) {
    void qc.invalidateQueries({ queryKey: [key] });
  }
}

type Read = Awaited<ReturnType<typeof readAttemptConfirmationFn>>;
type DraftWeights = Partial<Record<Lift, Partial<Record<(typeof ATTEMPTS)[number], string>>>>;
type Annotation = NonNullable<ReviewAnswer["annotations"]>[string];

export function AttemptConfirmation({ competitionId, coach = false, preview = false, selection }: {
  competitionId: string; coach?: boolean; preview?: boolean; selection?: ReviewSelection;
}) {
  const read = useServerFn(readAttemptConfirmationFn);
  const q = useQuery({
    queryKey: ["attempt-confirmation", competitionId, coach, preview, selection],
    queryFn: () => read({ data: { competitionId, coach, preview, selection } }),
    refetchOnMount: "always",
  });
  if (q.isPending) return <p className="py-4 text-sm text-muted-foreground">Loading attempt recommendations…</p>;
  if (q.isError) return <div className="space-y-2 p-3 text-sm"><p>{q.error.message}</p><Button size="sm" variant="outline" onClick={() => void q.refetch()}>Try again</Button></div>;
  return coach ? <CoachReview key={competitionId} data={q.data} competitionId={competitionId} />
    : <AthleteResponse key={`${q.data.shared.versionId}:${q.data.response?.submitted_at ?? "draft"}`} data={q.data} competitionId={competitionId} preview={preview} />;
}

function choicesFromInput(values: DraftWeights): AttemptChoices {
  return attemptChoicesSchema.parse(Object.fromEntries(Object.entries(values).map(([lift, changes]) => [
    lift, Object.fromEntries(Object.entries(changes).flatMap(([key, value]) => value.trim() ? [[key, Number(value.replace(",", "."))]] : [])),
  ])));
}

function AthleteResponse({ data, competitionId, preview }: { data: Read; competitionId: string; preview: boolean }) {
  const qc = useQueryClient();
  const submit = useServerFn(submitAttemptConfirmationFn);
  const recoveryKey = `meet-review:${data.clientId}:${competitionId}:${data.shared.versionId}`;
  const [local] = useState(() => {
    if (preview) return null;
    try {
      const item = JSON.parse(localStorage.getItem(recoveryKey) ?? "null");
      return item?.timestamp === (data.response?.updated_at ?? null) ? item : null;
    } catch { return null; }
  });
  const [weights, setWeights] = useState<DraftWeights>(() => local?.weights ?? toDraftWeights(data.answer?.choices ?? {}));
  const [note, setNote] = useState<string>(local?.note ?? data.answer?.note ?? "");
  const [details, setDetails] = useState<NonNullable<ReviewAnswer["details"]>>(local?.details ?? data.answer?.details ?? {});
  const [reasons, setReasons] = useState<NonNullable<ReviewAnswer["reasons"]>>(local?.reasons ?? data.answer?.reasons ?? {});
  const [annotations, setAnnotations] = useState<Record<string, Annotation>>(local?.annotations ?? data.answer?.annotations ?? {});
  const [discuss, setDiscuss] = useState<boolean>(local?.discuss ?? !!data.answer?.discuss);
  const [addNote, setAddNote] = useState(!!note);
  const [editing, setEditing] = useState<string | null>(null);
  const [revising, setRevising] = useState(!!local?.revising);
  const [completing, setCompleting] = useState(false);
  const submitted = !!data.response?.submitted_at;
  const canSubmit = !preview && data.canSubmit && (!submitted || revising);
  const canEdit = canSubmit || preview;
  const step = data.shared.rules.incrementKg;
  const strategy = { ...emptyGameplan(), attempts: data.shared.attempts };
  let previewChoices: AttemptChoices = {};
  try { previewChoices = choicesFromInput(weights); } catch { /* Keep the last readable strategy while typing. */ }
  const total = projectionDetails(applyAttemptChoices(strategy, previewChoices), step).preferred.kg;
  const changed = !!(note.trim() || discuss || Object.values(details).some(item => item?.state === "provided")
    || Object.values(annotations).some(item => item.value?.trim() || item.note?.trim())
    || LIFTS.some(lift => ATTEMPTS.some(key => weights[lift]?.[key]?.trim() || reasons[lift]?.[key]?.trim())));
  useEffect(() => {
    if (!canSubmit) return;
    try {
      localStorage.setItem(recoveryKey, JSON.stringify({ timestamp: data.response?.updated_at ?? null, weights, note, details, reasons, annotations, discuss, revising }));
    } catch { /* The server draft is still available. */ }
  }, [canSubmit, recoveryKey, data.response?.updated_at, weights, note, details, reasons, annotations, discuss, revising]);
  const setWeight = (lift: Lift, key: (typeof ATTEMPTS)[number], value: string) =>
    setWeights(old => ({ ...old, [lift]: { ...old[lift], [key]: value } }));
  const prompts = data.shared.details ?? [];
  const missing = missingReviewDetails(data.shared, data.answer);
  const needFirst = prompts.filter(prompt => prompt.essential && !prompt.value);
  const known = prompts.filter(prompt => !!prompt.value);
  const optional = prompts.filter(prompt => !prompt.value && !prompt.essential);
  const setDetail = (key: ReviewField, value: NonNullable<ReviewAnswer["details"]>[ReviewField]) =>
    setDetails(previous => ({ ...previous, [key]: value }));
  const rows = (list: ReviewPrompt[]) => list.map(prompt => <DetailInput key={prompt.key} prompt={prompt}
    answer={details[prompt.key]} onChange={value => setDetail(prompt.key, value)} />);
  const run = useMutation({
    mutationFn: async ({ agree, draft }: { agree?: boolean; draft?: boolean }) => {
      const choices = agree ? {} : submitted && !revising ? data.answer?.choices ?? {} : choicesFromInput(weights);
      const issue = draft || completing ? null : confirmationIssue(data.shared, choices);
      if (issue) throw new Error(issue);
      const provided = Object.fromEntries(Object.entries(details).filter(([, value]) => value?.state !== "provided" || value.value?.trim()));
      return submit({ data: { competitionId, expected: data.response?.updated_at ?? null, draft, revise: revising,
        confirmation: { choices, details: provided, reasons, annotations, discuss, note: note.trim() || undefined } } });
    },
    onSuccess: async (_, mode) => {
      try { localStorage.removeItem(recoveryKey); } catch { /* Storage may be unavailable. */ }
      setRevising(false);
      await qc.invalidateQueries({ queryKey: ["attempt-confirmation", competitionId] });
      invalidateCompetitionForms(qc);
      if (completing) setCompleting(false);
      toast.success(mode.draft ? "Progress saved" : submitted ? "Details updated" : "Meet review sent");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return <div className="mx-auto max-w-xl space-y-4 p-4" data-attempt-confirmation>
    <div>
      <h2 className="text-lg font-semibold">Meet Prep Review</h2>
      <p className="text-sm text-muted-foreground">{data.name} · {data.date} · {data.shared.version ? `Strategy v${data.shared.version}` : "Working strategy"}</p>
      <p className="mt-1 text-sm text-muted-foreground">Proposed attempts are in kilograms. Meet-day selections may change.</p>
    </div>
    {(canEdit && needFirst.length > 0 || completing && missing.length > 0) ? <section className="space-y-2 rounded-xl border p-3">
      <h3 className="font-semibold">Details to confirm</h3>
      {rows(completing ? missing : needFirst)}
      {completing ? <Button size="sm" loading={run.isPending} onClick={() => run.mutate({})}>Send details</Button> : null}
    </section> : null}
    {!completing && data.canSubmit && data.canComplete ? <Button variant="outline" size="sm" onClick={() => setCompleting(true)}>Fill in remaining details</Button> : null}
    {!completing && known.length ? <details className="rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Competition details on file</summary>
      {canEdit ? <div className="mt-2 space-y-2">{rows(known)}</div> : <dl className="mt-2 grid gap-1">
        {known.map(field => <div key={field.key} className="flex justify-between gap-2"><dt>{REVIEW_FIELDS[field.key]}</dt><dd>{field.value}</dd></div>)}
      </dl>}
    </details> : null}
    {!completing && LIFTS.map(lift => {
      const line = data.shared.attempts[lift];
      const options = attemptOptions(line, step);
      return <section key={lift} className="space-y-2 rounded-xl border p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">{LIFT_LABEL[lift]}</h3>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {ATTEMPTS.map((key, index) => {
            const { conservative, preferred, aggressive } = options[index];
            const suggestion = data.answer?.choices[lift]?.[key];
            const alternatives = [...new Set([conservative, aggressive].filter((v): v is number => v != null))];
            const original = preferred ?? line?.[key];
            const entry = `${lift}.${key}`;
            return <div key={key} className="space-y-1 text-sm" data-review-item={entry}>
              <p className="text-xs text-muted-foreground">{attemptLabel[key]}</p>
              {canEdit ? <Button type="button" size="sm" variant={editing === entry ? "secondary" : "ghost"} className="px-1 font-semibold tabular-nums"
                aria-label={`Adjust ${LIFT_LABEL[lift]} ${key}`} aria-expanded={editing === entry}
                onClick={() => setEditing(editing === entry ? null : entry)}>{displayKg(original)}{weights[lift]?.[key] || reasons[lift]?.[key] ? " ·" : ""}</Button>
                : <p className="font-medium tabular-nums">{displayKg(original)}</p>}
              {(canEdit && editing === entry) ? <>
                <div className="flex flex-wrap gap-1">
                  {[-1, 1].map(direction => <Button key={direction} type="button" size="sm" variant="outline"
                    aria-label={direction < 0 ? `Decrease by ${step} kg` : `Increase by ${step} kg`} onClick={() => {
                      const amount = (Number(weights[lift]?.[key]?.replace(",", ".")) || original || 0) + direction * step;
                      if (amount >= step && amount <= 600) setWeight(lift, key, String(amount));
                    }}>{direction < 0 ? "−" : "+"}</Button>)}
                </div>
                <Input aria-label={`${LIFT_LABEL[lift]} ${key} suggestion in kg`} inputMode="decimal"
                  placeholder="kg" value={weights[lift]?.[key] ?? original?.toString() ?? ""}
                  onChange={e => setWeight(lift, key, e.target.value === original?.toString() ? "" : e.target.value)} />
                <Textarea aria-label={`Note about ${LIFT_LABEL[lift]} ${key}`} placeholder="Optional note" maxLength={240}
                  value={reasons[lift]?.[key] ?? ""} onChange={event => setReasons(old => ({ ...old, [lift]: { ...old[lift], [key]: event.target.value } }))} />
                {weights[lift]?.[key] ? <Button type="button" size="sm" variant="ghost" onClick={() => setWeight(lift, key, "")}>Reset weight</Button> : null}
                {alternatives.map(kg => <button type="button" key={kg} className="block rounded border px-1.5 py-1 text-left text-xs"
                  onClick={() => setWeight(lift, key, String(kg))}>
                  {kg} kg · {kg === conservative ? "Lower" : "Higher"}{attemptCondition(options, index, kg, step) ? ` · ${attemptCondition(options, index, kg, step)}` : ""}
                </button>)}
              </> : <>
                {alternatives.map(kg => <p key={kg} className="text-xs text-muted-foreground">{kg} kg{attemptCondition(options, index, kg, step) ? ` · ${attemptCondition(options, index, kg, step)}` : ""}</p>)}
                {(canEdit ? previewChoices[lift]?.[key] : suggestion) != null && (canEdit ? previewChoices[lift]?.[key] : suggestion) !== original ?
                  <p className="text-xs">Proposed {displayKg(canEdit ? previewChoices[lift]?.[key] : suggestion)}</p> : null}
                {reasons[lift]?.[key] ? <p className="text-xs text-muted-foreground">{reasons[lift]?.[key]}</p> : null}
                {data.final ? <p className="text-xs text-muted-foreground">Approved {displayKg(data.final.attempts[lift]?.[key])}</p> : null}
              </>}
            </div>;
          })}
        </div>
        {data.shared.preparation?.warmups[lift]?.rows.length ? <details className="text-sm">
          <summary className="cursor-pointer font-medium">{LIFT_LABEL[lift]} warm-ups</summary>
          {data.shared.preparation.warmups[lift]!.rows.map((row, index) => <ReviewAnnotation key={index}
            label={`Set ${index + 1} · ${row.kg} kg × ${row.reps}${row.minutesBefore != null ? ` · ${row.minutesBefore} min before` : ""}`}
            item={annotations[`${lift}.warmup.${index}`]} enabled={canEdit} weight onChange={item => setAnnotations(old => ({ ...old, [`${lift}.warmup.${index}`]: item }))} />)}
        </details> : null}
      </section>;
    })}
    {!completing && total != null ? <p className="text-sm">Provisional preferred total <strong>{total} kg</strong></p> : null}
    {!completing && data.shared.preparation ? <details className="rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Goals and meet-day preferences</summary>
      {([
        ["goals", "Competition priorities", data.shared.preparation.goals], ["arrival", "Arrival", data.shared.preparation.arrival],
        ["equipment", "Equipment", data.shared.preparation.equipment.join(", ")],
        ["nutrition", "Nutrition and hydration", data.shared.preparation.nutrition.join(" ")],
        ["instructions", "Coach instructions", data.shared.preparation.instructions.join(" ")],
      ] as const).map(([key, title, value]) => <ReviewAnnotation key={key} label={value ? `${title} · ${value}` : title}
        item={annotations[key]} enabled={canEdit} onChange={item => setAnnotations(old => ({ ...old, [key]: item }))} />)}
    </details> : null}
    {data.answer?.note ? <p className="whitespace-pre-wrap text-sm">{data.answer.note}</p> : null}
    {data.response?.competition_review?.note ? <p className="whitespace-pre-wrap text-sm">Coach reply · {data.response.competition_review.note}</p> : null}
    {!completing && canEdit && optional.length ? <details className="rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Optional preparation notes</summary>
      <div className="mt-2 space-y-2">{rows(optional)}</div>
    </details> : null}
    {!completing && data.shared.essentials?.length ? <details className="rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Meet-day essentials on file</summary>
      <ul className="mt-2 space-y-1">{data.shared.essentials.map(item => <li key={item.key}>{item.label} · {item.state === "done" ? "Ready" : item.state === "na" ? "N/A" : "To confirm"}</li>)}</ul>
    </details> : null}
    {submitted && !completing && !revising ? <div className="text-sm text-muted-foreground">
      <p>Review sent{data.answer?.discuss ? " · Discussion requested" : ""}</p>
      {data.canRevise ? <Button type="button" size="sm" variant="outline" onClick={() => setRevising(true)}>Update my review</Button> : null}
    </div> : null}
    {canSubmit && !completing ? <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={discuss} onChange={event => setDiscuss(event.target.checked)} />
        I’d like to discuss the strategy
      </label>
      {addNote ? <Textarea value={note} onChange={e => setNote(e.target.value)} maxLength={600} placeholder="Optional concerns or preferences" aria-label="Note to your coach" />
        : <Button size="sm" variant="ghost" onClick={() => setAddNote(true)}>Add a note</Button>}
      <div className="flex flex-wrap gap-2">
        <Button loading={run.isPending} onClick={() => run.mutate({ agree: !changed })}>{changed ? "Send changes to coach" : "Looks good · Confirm"}</Button>
        {changed ? <Button variant="ghost" disabled={run.isPending} onClick={() => run.mutate({ agree: true })}>Leave weights to coach</Button> : null}
        {!submitted ? <Button variant="ghost" disabled={run.isPending} onClick={() => run.mutate({ draft: true })}>Save for later</Button> : null}
      </div>
    </div> : null}
  </div>;
}

function ReviewAnnotation({ label, item, enabled, weight, onChange }: { label: string; item?: Annotation; enabled: boolean; weight?: boolean; onChange: (item: Annotation) => void }) {
  if (!enabled && !item?.value && !item?.note) return <p className="py-1 text-xs text-muted-foreground">{label}</p>;
  return <details className="py-1 text-xs">
    <summary className="cursor-pointer">{label}{item?.note || item?.value ? " · Feedback" : ""}</summary>
    {enabled ? <div className="mt-1 space-y-1">
      <Input aria-label={`Proposed change for ${label}`} placeholder={weight ? "Proposed kg" : "Proposed change"}
        inputMode={weight ? "decimal" : undefined} maxLength={weight ? 8 : 120} value={item?.value ?? ""}
        onChange={event => onChange({ ...item, value: event.target.value })} />
      <Textarea aria-label={`Note about ${label}`} placeholder="Optional note" maxLength={240} value={item?.note ?? ""}
        onChange={event => onChange({ ...item, note: event.target.value })} />
    </div> : <p className="whitespace-pre-wrap text-muted-foreground">{[item?.value, item?.note].filter(Boolean).join(" · ")}</p>}
  </details>;
}

function toDraftWeights(choices: AttemptChoices): DraftWeights {
  return Object.fromEntries(Object.entries(choices).map(([lift, values]) => [lift,
    Object.fromEntries(Object.entries(values).map(([key, kg]) => [key, String(kg)]))]));
}

function DetailInput({ prompt, answer, onChange }: { prompt: ReviewPrompt;
  answer?: NonNullable<ReviewAnswer["details"]>[ReviewField]; onChange: (answer: NonNullable<ReviewAnswer["details"]>[ReviewField]) => void }) {
  const title = REVIEW_FIELDS[prompt.key];
  const status = answer?.state ?? "";
  const setValue = (value: string) => onChange({ state: "provided", value });
  return <div className="space-y-1 border-b pb-2 last:border-0">
    <label className="block text-sm font-medium">
      {title} <span className="font-normal text-muted-foreground">· {prompt.value ?? (prompt.essential ? "Essential" : "Optional")}</span>
      <select className="mt-1 block min-h-9 w-full rounded-md border bg-background px-2 text-sm"
        value={status} onChange={event => onChange(event.target.value ? { state: event.target.value as NonNullable<typeof answer>["state"], value: "" } : undefined)}>
        <option value="">{prompt.value ? "Use information on file" : "Choose when ready"}</option>
        <option value="provided">{prompt.value ? "Suggest a correction" : "Add detail"}</option>
        <option value="unknown">Unknown</option><option value="later">Confirm later</option>
        {!prompt.essential ? <option value="na">Not applicable</option> : null}
      </select>
    </label>
    {status === "provided" ? prompt.key === "warmups"
      ? <select aria-label={title} className="min-h-10 w-full rounded-md border bg-background px-2 text-sm" value={answer?.value ?? ""} onChange={event => setValue(event.target.value)}>
          <option value="">Choose a preference</option><option value="fewer">Fewer sets</option><option value="standard">Standard</option><option value="more">More sets</option>
        </select>
      : <Input aria-label={title} type={prompt.key === "weigh_in" ? "time" : prompt.key === "bodyweight" ? "number" : "text"}
          min={prompt.key === "bodyweight" ? 25 : undefined} max={prompt.key === "bodyweight" ? 350 : undefined}
          maxLength={240} value={answer?.value ?? ""} onChange={event => setValue(event.target.value)} />
    : null}
  </div>;
}

const alternateFields = ["openerAlternative", "openerHigher", "secondRange", "thirdRange"] as const;

function alternativeInput(line: AttemptLine, changes: AttemptAlternatives[Lift], key: (typeof alternateFields)[number], index = 0) {
  const entry = changes?.[key] === undefined ? line[key] : changes[key];
  return Array.isArray(entry) ? entry[index] ?? "" : entry ?? "";
}

function CoachReview({ data, competitionId }: { data: Read; competitionId: string }) {
  const qc = useQueryClient();
  const review = useServerFn(reviewAttemptConfirmationFn);
  const requestDetails = useServerFn(requestMeetReviewDetailsFn);
  const followup = useMutation({
    mutationFn: () => requestDetails({ data: { competitionId } }),
    onSuccess: (result) => toast.success(result.sent ? "Remaining details requested" : "These details were already requested"),
    onError: (error: Error) => toast.error(error.message),
  });
  const [weights, setWeights] = useState<DraftWeights>({});
  const [alternatives, setAlternatives] = useState<AttemptAlternatives>({});
  const [note, setNote] = useState("");
  const [addNote, setAddNote] = useState(false);
  const [editing, setEditing] = useState(false);
  const [acceptedDetails, setAcceptedDetails] = useState<ReviewField[]>([]);
  const final = data.final;
  const base = data.base;
  const [reviewAnchor, setReviewAnchor] = useState({ version: base?.id, response: data.response?.updated_at });
  const [acceptedWarmups, setAcceptedWarmups] = useState<string[]>([]);
  const changedSinceOpen = reviewAnchor.version !== base?.id || reviewAnchor.response !== data.response?.updated_at;
  const suggestions = data.answer?.choices ?? {};
  const canReview = data.canReview && !!base && !!data.answer && !!data.response?.submitted_at && !data.response.competition_review && data.response.status !== "reviewed";
  const stale = !!base && !final && data.shared.versionId !== base.id;
  const run = useMutation({
    mutationFn: async (share: boolean) => {
      if (!base) throw new Error("Save a gameplan before confirming.");
      if (changedSinceOpen) throw new Error("Review the latest comparison before approving.");
      return review({ data: { competitionId, expected: base.id, choices: choicesFromInput(weights), alternatives, note, share,
        expectedResponse: reviewAnchor.response ?? "", acceptDetails: acceptedDetails, acceptWarmups: acceptedWarmups } });
    },
    onSuccess: (result, share) => {
      invalidateCompetitionForms(qc);
      for (const key of ["competition-workspace", "my-meet", "documents", "competition-meetday"]) void qc.invalidateQueries({ queryKey: [key] });
      if ("shareError" in result && result.shareError) toast.error(result.shareError);
      else if (result.pdfError) toast.error("Briefing shared. The PDF could not be filed. Retry from Gameplan.");
      else toast.success(share ? "Gameplan finalized and briefing shared" : "Gameplan finalized privately");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  if (!data.answer || !data.response?.submitted_at) return <p className="rounded-lg bg-muted p-3 text-sm">Awaiting the athlete’s review.</p>;
  const hasSuggestions = LIFTS.some(lift => ATTEMPTS.some(key =>
    suggestions[lift]?.[key] != null && suggestions[lift]?.[key] !== data.shared.attempts[lift]?.[key]));
  return <section className="space-y-3 rounded-xl border p-3" data-attempt-confirmation-review>
    <div>
      <h3 className="font-semibold">Attempt comparison</h3>
      <p className="text-sm text-muted-foreground">{data.name} · Sent version {data.shared.version}{final ? ` · Approved version ${final.version}` : ""}</p>
      {stale ? <p className="mt-2 rounded-lg bg-warning/10 p-2 text-sm">Version {base.version} is now current. Select which suggestions to apply to this version.</p> : null}
      {changedSinceOpen && canReview ? <div className="mt-2 space-y-1 text-sm">
        <p>The saved strategy or athlete response changed while you were reviewing. Your selections are still here.</p>
        <Button size="sm" variant="outline" onClick={() => setReviewAnchor({ version: base?.id, response: data.response?.updated_at })}>Use latest comparison</Button>
      </div> : null}
    </div>
    {!hasSuggestions ? <p className="text-sm">The athlete kept the shared attempt weights.</p> : null}
    {data.answer.discuss ? <p className="text-sm font-medium">The athlete asked to discuss the strategy.</p> : null}
    {data.answer.note ? <p className="whitespace-pre-wrap text-sm">{data.answer.note}</p> : null}
    {reviewFeedback(data.shared, data.answer).filter(item => Object.hasOwn(data.answer?.annotations ?? {}, item.key)).map(item =>
      <div key={item.key} data-feedback-item={item.key} className="border-t pt-2 text-sm">
        <p className="font-medium">{item.label}</p>
        <p className="text-xs text-muted-foreground">{[item.original && `Original ${item.original}`, item.requested && `Requested ${item.requested}`, item.note].filter(Boolean).join(" · ")}</p>
        {canReview && item.key.includes(".warmup.") && /^\d+(?:[.,]\d+)?$/.test(item.requested ?? "") ? <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={acceptedWarmups.includes(item.key)} onChange={event => setAcceptedWarmups(old =>
            event.target.checked ? [...old, item.key] : old.filter(key => key !== item.key))} /> Apply proposed weight
        </label> : null}
      </div>)}
    {(data.shared.details ?? []).filter(field => data.answer?.details?.[field.key]?.state === "provided" || missingReviewDetails(data.shared, data.answer).some(item => item.key === field.key))
      .map(field => {
        const item = data.answer?.details?.[field.key];
        const mayApply = item?.state === "provided" && !["recovery", "logistics"].includes(field.key);
        const accepted = data.response?.competition_review?.accepted_details?.includes(field.key);
        return <div key={field.key} className="space-y-1 border-t pt-2 text-sm">
          <strong>{REVIEW_FIELDS[field.key]}</strong>
          <p className="text-xs text-muted-foreground">{field.value ? `On file · ${field.value}` : "No value on file"}</p>
          <p className="text-xs">{item?.state === "provided" ? `Athlete · ${item.value}` : `Still open${item?.state ? ` · ${item.state}` : ""}`}</p>
          {canReview && mayApply ? <label className="flex items-center gap-2 text-xs">
            <input type="checkbox" checked={acceptedDetails.includes(field.key)} onChange={event => setAcceptedDetails(old =>
              event.target.checked ? [...old, field.key] : old.filter(key => key !== field.key))} /> Apply to competition setup
          </label> : accepted ? <p className="text-xs text-success">Applied to competition setup</p> : null}
        </div>;
      })}
    {final && data.response?.competition_review?.note ? <p className="whitespace-pre-wrap text-sm">Coach reply · {data.response.competition_review.note}</p> : null}
    {canReview ? <div className="flex flex-wrap gap-2">
      {hasSuggestions && !stale ? <Button size="sm" variant="outline" onClick={() => {
        const accepted = compatibleAttemptChoices(base.plan, suggestions, data.rules);
        setWeights(Object.fromEntries(Object.entries(accepted).map(([lift, values]) => [lift,
          Object.fromEntries(Object.entries(values).map(([key, kg]) => [key, String(kg)]))])));
      }}>Accept compatible suggestions</Button> : null}
      <Button size="sm" variant="ghost" onClick={() => setEditing(old => !old)}>{editing ? "Show differences" : "Adjust attempts"}</Button>
    </div> : null}
    {LIFTS.map(lift => {
      const original = data.shared.attempts[lift];
      const current = base?.plan.attempts[lift];
      const approved = final?.attempts[lift];
      const keys = ATTEMPTS.filter(key => editing || !!data.answer?.reasons?.[lift]?.[key] || (suggestions[lift]?.[key] != null && suggestions[lift]?.[key] !== original?.[key])
        || (final && approved?.[key] !== original?.[key]) || (stale && current?.[key] !== original?.[key]));
      if (!keys.length) return null;
      return <div key={lift} className="space-y-1 border-t pt-2">
        <h4 className="text-sm font-semibold">{LIFT_LABEL[lift]}</h4>
        {keys.map(key => {
          const proposed = suggestions[lift]?.[key];
          const changed = proposed != null && proposed !== original?.[key];
          return <div key={key} className="grid grid-cols-3 items-center gap-2 text-xs">
            <p><strong>{attemptLabel[key]}</strong><br />Shared {displayKg(original?.[key])}</p>
            <p>{changed ? `Athlete ${displayKg(proposed)}` : "Weight kept"}
              {data.answer?.reasons?.[lift]?.[key] ? <span className="block text-muted-foreground">{data.answer.reasons[lift]?.[key]}</span> : null}
              {canReview && changed ? <Button size="sm" variant="ghost" className="block px-1 text-xs" onClick={() =>
                setWeights(old => ({ ...old, [lift]: { ...old[lift], [key]: String(proposed) } }))}>Use suggestion</Button> : null}
            </p>
            {canReview ? <Input aria-label={`${LIFT_LABEL[lift]} ${key} final weight in kg`} inputMode="decimal"
              placeholder={current?.[key] != null ? `${current[key]} kg` : "kg"} value={weights[lift]?.[key] ?? ""}
              onChange={e => setWeights(old => ({ ...old, [lift]: { ...old[lift], [key]: e.target.value } }))} />
              : <p>Approved {displayKg(approved?.[key])}</p>}
          </div>;
        })}
        {canReview && editing && current ? <details className="pt-1 text-xs">
          <summary className="cursor-pointer">Conditional alternatives</summary>
          <div className="grid grid-cols-2 gap-2 pt-2">
            {alternateFields.flatMap((key, index) => {
              const labels = ["Lower opener", "Higher opener", "Second", "Third"];
              const pair = key === "secondRange" || key === "thirdRange";
              return (pair ? [0, 1] : [0]).map(side => <label key={`${key}:${side}`} className="space-y-1">
                <span>{labels[index]}{pair ? side ? " higher" : " lower" : ""} (kg)</span>
                <Input inputMode="decimal" value={alternativeInput(current, alternatives[lift], key, side)}
                  onChange={e => {
                    const value = e.target.value === "" ? null : Number(e.target.value);
                    const existing = alternatives[lift]?.[key] ?? current[key];
                    const next = Array.isArray(existing) ? [...existing] : [null, null];
                    next[side] = value;
                    setAlternatives(old => ({ ...old, [lift]: { ...old[lift], [key]: pair ? next : value } }));
                  }} />
              </label>);
            })}
          </div>
        </details> : null}
      </div>;
    })}
    {canReview ? <div className="space-y-2">
      {addNote ? <Textarea aria-label="Explanation for the athlete" value={note} maxLength={600} onChange={e => setNote(e.target.value)} />
        : <Button size="sm" variant="ghost" onClick={() => setAddNote(true)}>Add an explanation</Button>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" loading={run.isPending} onClick={() => run.mutate(true)}>Finalize &amp; Share</Button>
        <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => run.mutate(false)}>Finalize privately</Button>
        {data.canComplete ? <Button size="sm" variant="ghost" loading={followup.isPending} onClick={() => followup.mutate()}>
          Request remaining details
        </Button> : null}
        {Object.keys(weights).length || Object.keys(alternatives).length ?
          <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => { setWeights({}); setAlternatives({}); }}>Keep current weights</Button> : null}
      </div>
    </div> : null}
  </section>;
}
