import { useEffect, useId, useState } from "react";
import { Check, Minus, Pencil, Plus } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ATTEMPTS, applyAttemptChoices, attemptChoicesSchema, LIFT_LABEL, compatibleAttemptChoices, confirmationIssue, reviewFeedback,
  missingReviewDetails, REVIEW_FIELDS, type ReviewField, type ReviewPrompt, type AttemptConfirmation as ReviewAnswer,
  type AttemptAlternatives, type AttemptChoices, warmupReviewIssue, warmupReviewKey, warmupReviewWeights } from "@/lib/competition/attempt-confirmation";
import { attemptCondition, attemptOptions, LIFTS, projectionDetails, emptyGameplan, type AttemptLine, type AttemptOptions } from "@/lib/competition/gameplan";
import { readAttemptConfirmationFn, reviewAttemptConfirmationFn, submitAttemptConfirmationFn, requestMeetReviewDetailsFn } from "@/lib/competition/workspace-forms.functions";
import type { Lift } from "@/lib/competition/types";
import type { ReviewSelection } from "@/lib/competition/workspace-forms.server";
import { cn } from "@/lib/utils";
import { CompetitionPriorities } from "@/components/competition/prep/competition-priorities";
import { priorityLabel, targetLabel, type CompetitionPriority } from "@/lib/competition/record-opportunities";

const attemptLabel = { opener: "Opener", second: "Second", third: "Third" };
const displayKg = (kg: number | null | undefined) => kg == null ? "—" : `${kg} kg`;
const paths = [
  { key: "conservative", label: "Conservative" },
  { key: "preferred", label: "Preferred" },
  { key: "aggressive", label: "Aggressive" },
] as const;
const readWeight = (value: string | undefined) => value?.trim() ? Number(value.replace(",", ".")) : null;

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

function weightInputs(values: DraftWeights) {
  return Object.fromEntries(Object.entries(values).map(([lift, changes]) => [
    lift, Object.fromEntries(Object.entries(changes).flatMap(([key, value]) => value?.trim() ? [[key, readWeight(value)]] : [])),
  ]));
}

function choicesFromInput(values: DraftWeights): AttemptChoices {
  return attemptChoicesSchema.parse(weightInputs(values));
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
  const [priorities, setPriorities] = useState<CompetitionPriority[]>(local?.priorities ?? data.answer?.priorities ?? data.shared.priorities ?? []);
  const [discuss, setDiscuss] = useState<boolean>(local?.discuss ?? !!data.answer?.discuss);
  const [addNote, setAddNote] = useState(!!note);
  const [editing, setEditing] = useState<string | null>(null);
  const [revising, setRevising] = useState(!!local?.revising);
  const [completing, setCompleting] = useState(false);
  const [previewStatus, setPreviewStatus] = useState<"saved" | "submitted" | null>(null);
  const submitted = !!data.response?.submitted_at || previewStatus === "submitted";
  const canSubmit = !preview && data.canSubmit && (!submitted || revising);
  const canEdit = canSubmit || preview && (!submitted || revising);
  const step = data.shared.rules.incrementKg;
  const strategy = { ...emptyGameplan(), attempts: data.shared.attempts };
  const parsedChoices = attemptChoicesSchema.safeParse(weightInputs(weights));
  const previewChoices = parsedChoices.data ?? {};
  const chosenWeights = (choices: AttemptChoices) => Object.fromEntries(LIFTS.flatMap(lift => {
    const changes = ATTEMPTS.flatMap(key => choices[lift]?.[key] != null && choices[lift]?.[key] !== data.shared.attempts[lift]?.[key]
      ? [[key, choices[lift]?.[key]]] : []);
    return changes.length ? [[lift, Object.fromEntries(changes)]] : [];
  })) as AttemptChoices;
  const proposedAnnotations = Object.fromEntries(Object.entries(annotations).flatMap(([key, item]) => {
    const [lift, , index] = key.split(".") as [Lift, string, string];
    const original = warmupReviewKey.safeParse(key).success ? data.shared.preparation?.warmups[lift]?.rows[Number(index)]?.kg : undefined;
    const value = readWeight(item.value) === original ? undefined : item.value;
    return value?.trim() || item.note?.trim() ? [[key, { value, note: item.note }]] : [];
  }));
  const attemptIssue = parsedChoices.success ? confirmationIssue(data.shared, previewChoices) : "Enter attempt weights between 0 and 600 kg.";
  const responseIssue = attemptIssue ?? warmupReviewIssue(data.shared, previewChoices, proposedAnnotations);
  const { opening, preferred } = projectionDetails(applyAttemptChoices(strategy, previewChoices), step);
  const proposedPriorities = priorities.filter(row => row.kind !== "priority" || row.label.trim());
  const prioritiesChanged = JSON.stringify(proposedPriorities) !== JSON.stringify(data.shared.priorities ?? []);
  const changed = !!(note.trim() || discuss || Object.values(details).some(item => item?.state === "provided")
    || Object.keys(proposedAnnotations).length
    || prioritiesChanged
    || Object.keys(chosenWeights(previewChoices)).length || !parsedChoices.success
    || LIFTS.some(lift => ATTEMPTS.some(key => reasons[lift]?.[key]?.trim())));
  useEffect(() => {
    if (!canSubmit) return;
    try {
      localStorage.setItem(recoveryKey, JSON.stringify({ timestamp: data.response?.updated_at ?? null, weights, note, details, reasons, annotations, priorities, discuss, revising }));
    } catch { /* The server draft is still available. */ }
  }, [canSubmit, recoveryKey, data.response?.updated_at, weights, note, details, reasons, annotations, priorities, discuss, revising]);
  const setWeight = (lift: Lift, key: (typeof ATTEMPTS)[number], value?: string) =>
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
      const choices = agree ? {} : submitted && !revising ? data.answer?.choices ?? {} : chosenWeights(choicesFromInput(weights));
      const issue = draft || completing ? null : confirmationIssue(data.shared, choices) ?? warmupReviewIssue(data.shared, choices, proposedAnnotations);
      if (issue) throw new Error(issue);
      const provided = Object.fromEntries(Object.entries(details).filter(([, value]) => value?.state !== "provided" || value.value?.trim()));
      return submit({ data: { competitionId, expected: data.response?.updated_at ?? null, draft, revise: revising,
        confirmation: { choices, details: provided, reasons, annotations: proposedAnnotations, priorities: prioritiesChanged ? proposedPriorities : undefined,
          discuss, note: note.trim() || undefined } } });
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
  const saveResponse = (mode: { agree?: boolean; draft?: boolean }) => {
    if (!preview) {
      run.mutate(mode);
      return;
    }
    if (mode.agree) setWeights({});
    setPreviewStatus(mode.draft ? "saved" : "submitted");
    setRevising(false);
    setEditing(null);
  };
  return <div className="mx-auto max-w-xl space-y-4 p-4" data-attempt-confirmation>
    <div>
      <h2 className="text-lg font-semibold">Meet Prep Review</h2>
      <p className="text-sm text-muted-foreground">{data.name} · {data.date} · {data.shared.version ? `Strategy v${data.shared.version}` : "Working strategy"}</p>
      {canEdit ? <p className="mt-1 text-xs text-muted-foreground">Tap a weight to choose it. Use Edit for a custom weight or a note.</p> : null}
      {preview ? <p className="mt-1 text-xs text-muted-foreground">Coach preview. Changes here stay in this preview.</p> : null}
    </div>
    {completing && missing.length > 0 ? <section className="space-y-2 rounded-xl border p-3">
      <h3 className="font-semibold">Details to confirm</h3>
      {rows(missing)}
      <Button size="sm" loading={run.isPending} onClick={() => saveResponse({})}>Send details</Button>
    </section> : null}
    {!completing && data.canSubmit && data.canComplete ? <Button variant="outline" size="sm" onClick={() => setCompleting(true)}>Fill in remaining details</Button> : null}
    {!completing && LIFTS.map(lift => {
      const line = data.shared.attempts[lift];
      const options = attemptOptions(line, step);
      return <section key={lift} className="space-y-2 rounded-xl border p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">{LIFT_LABEL[lift]}</h3>
        </div>
        <div className="divide-y">
          {ATTEMPTS.map((key, index) => {
            const original = line?.[key] ?? null;
            const entry = `${lift}.${key}`;
            return <AthleteAttempt key={entry} lift={lift} attempt={key} index={index} original={original} options={options} step={step}
              editable={canEdit} open={editing === entry} toggle={() => setEditing(editing === entry ? null : entry)}
              value={weights[lift]?.[key]} setValue={value => setWeight(lift, key, value)}
              note={reasons[lift]?.[key] ?? ""} setNote={value => setReasons(old => ({ ...old, [lift]: { ...old[lift], [key]: value } }))}
              approved={data.final ? data.final.attempts[lift]?.[key] ?? null : undefined} />;
          })}
        </div>
        {data.shared.targets?.some(target => target.lift === lift && target.required != null) ? <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Record weights</summary>
          <ul>{data.shared.targets.filter(target => target.lift === lift && target.required != null).map(target =>
            <li key={target.id}>{targetLabel(target)}</li>)}</ul>
        </details> : null}
        {data.shared.preparation?.warmups[lift]?.rows.length ? <details className="text-sm">
          <summary className="cursor-pointer font-medium">{LIFT_LABEL[lift]} warm-ups</summary>
          {data.shared.preparation.warmups[lift]!.rows.map((row, index) => <ReviewAnnotation key={index}
            label={`Set ${index + 1} · ${row.kg} kg × ${row.reps}${row.minutesBefore != null ? ` · ${row.minutesBefore} min before` : ""}`}
            item={annotations[`${lift}.warmup.${index}`]} enabled={canEdit} weight={{ original: row.kg, step }}
            onChange={item => setAnnotations(old => ({ ...old, [`${lift}.warmup.${index}`]: item }))} />)}
        </details> : null}
      </section>;
    })}
    {!completing ? <div className="space-y-1 rounded-lg bg-muted/50 px-3 py-2 text-sm" aria-live="polite" aria-atomic="true">
      <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
        <span>Opening total <strong className="tabular-nums">{displayKg(opening)}</strong></span>
        <span>Projected total <strong className="tabular-nums">{displayKg(attemptIssue ? null : preferred.kg)}</strong></span>
      </div>
      {responseIssue && canEdit ? <p className="text-xs text-destructive">{responseIssue}</p> : null}
    </div> : null}
    {!completing && (canEdit || priorities.length || data.shared.targets?.length) ? <CompetitionPriorities values={priorities}
      onChange={canEdit ? setPriorities : undefined}
      targets={data.shared.targets?.filter(target => target.lift === "total" || target.required == null)} /> : null}
    {!completing && (canEdit ? prompts.length : known.length) ? <details className="rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Competition details {needFirst.length && canEdit ? <span className="ml-1 font-normal text-muted-foreground">· {needFirst.length} to confirm</span> : null}</summary>
      {canEdit ? <div className="mt-2 space-y-2">{rows([...needFirst, ...known, ...optional])}</div> : <dl className="mt-2 grid gap-1">
        {known.map(field => <div key={field.key} className="flex justify-between gap-2"><dt>{REVIEW_FIELDS[field.key]}</dt><dd>{details[field.key]?.value || field.value}</dd></div>)}
      </dl>}
    </details> : null}
    {!completing && data.shared.preparation ? <details className="rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Goals and meet-day preferences</summary>
      {([
        ["goals", "Competition priorities", data.shared.preparation.goals], ["arrival", "Arrival", data.shared.preparation.arrival],
        ["equipment", "Equipment", data.shared.preparation.equipment.join(", ")],
        ["nutrition", "Nutrition and hydration", data.shared.preparation.nutrition.join(" ")],
        ["instructions", data.shared.coachFirst ? `${data.shared.coachFirst}’s instructions` : "Coach instructions", data.shared.preparation.instructions.join(" ")],
      ] as const).map(([key, title, value]) => <ReviewAnnotation key={key} label={value ? `${title} · ${value}` : title}
        item={annotations[key]} enabled={canEdit} onChange={item => setAnnotations(old => ({ ...old, [key]: item }))} />)}
    </details> : null}
    {submitted && !revising && note ? <p className="whitespace-pre-wrap text-sm">{note}</p> : null}
    {data.response?.competition_review?.note ? <p className="whitespace-pre-wrap text-sm">Coach reply · {data.response.competition_review.note}</p> : null}
    {!completing && data.shared.essentials?.length ? <details className="rounded-xl border p-3 text-sm">
      <summary className="cursor-pointer font-semibold">Meet-day essentials on file</summary>
      <ul className="mt-2 space-y-1">{data.shared.essentials.map(item => <li key={item.key}>{item.label} · {item.state === "done" ? "Ready" : item.state === "na" ? "N/A" : "To confirm"}</li>)}</ul>
    </details> : null}
    {submitted && !completing && !revising ? <div className="text-sm text-muted-foreground">
      <p>{preview ? "Review submitted in preview" : "Review sent"}{discuss ? " · Discussion requested" : ""}</p>
      {data.canRevise || preview ? <Button type="button" size="sm" variant="outline" onClick={() => setRevising(true)}>Update my review</Button> : null}
    </div> : null}
    {canEdit && !completing ? <div className="space-y-2">
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={discuss} onChange={event => setDiscuss(event.target.checked)} />
        {data.shared.coachFirst ? `Discuss the strategy with ${data.shared.coachFirst}` : "I’d like to discuss the strategy"}
      </label>
      {addNote ? <Textarea value={note} onChange={e => setNote(e.target.value)} maxLength={600} placeholder="Optional concerns or preferences" aria-label={data.shared.coachFirst ? `Note for ${data.shared.coachFirst}` : "Note for your coach"} />
        : <Button size="sm" variant="ghost" onClick={() => setAddNote(true)}>Add a note</Button>}
      <div className="flex flex-wrap gap-2">
        <Button loading={run.isPending} disabled={!!responseIssue} onClick={() => saveResponse({ agree: !changed })}>{changed ? `Send changes to ${data.shared.coachFirst || "coach"}` : "Looks good · Confirm"}</Button>
        {changed ? <Button variant="ghost" disabled={run.isPending || !!warmupReviewIssue(data.shared, {}, proposedAnnotations)}
          onClick={() => saveResponse({ agree: true })}>Leave attempts to {data.shared.coachFirst || "coach"}</Button> : null}
        {!submitted ? <Button variant="ghost" disabled={run.isPending || !parsedChoices.success} onClick={() => saveResponse({ draft: true })}>Save for later</Button> : null}
      </div>
      {previewStatus === "saved" ? <p role="status" className="text-xs text-muted-foreground">Progress saved in this preview.</p> : null}
      {revising && !preview ? <p className="text-xs text-muted-foreground">Revision edits are saved on this device until you send them.</p> : null}
    </div> : null}
  </div>;
}

function AthleteAttempt({ lift, attempt, index, original, options, step, editable, open, toggle, value, setValue, note, setNote, approved }: {
  lift: Lift; attempt: (typeof ATTEMPTS)[number]; index: number; original: number | null; options: AttemptOptions[]; step: number;
  editable: boolean; open: boolean; toggle: () => void; value?: string; setValue: (value?: string) => void;
  note: string; setNote: (value: string) => void; approved?: number | null;
}) {
  const editorId = useId();
  const title = `${LIFT_LABEL[lift]} ${attempt}`;
  const parsed = readWeight(value);
  const selected = parsed != null && Number.isFinite(parsed) && parsed > 0 ? parsed : original;
  const changed = selected !== original;
  const condition = attemptCondition(options, index, selected, step);
  return <div className="space-y-1.5 py-2 first:pt-1" data-review-item={`${lift}.${attempt}`}>
    <div className="flex items-center justify-between gap-2">
      <div className="min-w-0">
        <p className="text-sm font-medium">{attemptLabel[attempt]}{changed ? <span className="ml-2 text-xs font-medium text-primary">Proposed {displayKg(selected)}</span> : null}</p>
        {changed || options[index].preferred == null ? <p className="text-xs text-muted-foreground">Coach recommendation {displayKg(original)}</p> : null}
        {approved !== undefined ? <p className="text-xs text-muted-foreground">Approved {displayKg(approved)}</p> : null}
      </div>
      {editable ? <Button type="button" size="sm" variant={open ? "secondary" : "outline"} aria-label={`Adjust ${title}`}
        aria-controls={open ? editorId : undefined} aria-expanded={open} onClick={toggle} className="shrink-0">
        <Pencil className="h-3.5 w-3.5" />{open ? "Done" : "Edit"}
      </Button> : null}
    </div>
    <div className="grid grid-cols-3 gap-1" aria-label={`${title} options`}>
      {paths.map(({ key, label }) => {
        const kg = options[index][key];
        const active = kg != null && kg === selected;
        const labelId = `${editorId}-${key}`;
        const content = <>
          <span id={labelId} className="block text-[10px] font-medium leading-tight sm:text-xs">{label}</span>
          <span className="inline-flex items-center justify-center gap-1 font-semibold tabular-nums">
            {displayKg(kg)}{active ? <Check aria-hidden="true" className="h-3 w-3 shrink-0" /> : null}
          </span>
        </>;
        const style = cn("min-w-0 rounded-md border px-1 py-1.5 text-center text-xs",
          active ? "border-primary/60 bg-primary/10 text-primary" : "border-border text-muted-foreground");
        return editable && kg != null
          ? <button key={key} type="button" className={cn(style, "min-h-10 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
              aria-label={`${title} ${label}, ${kg} kg`} aria-pressed={active} onClick={() => setValue(kg === original ? undefined : String(kg))}>{content}</button>
          : <div key={key} className={style}>{content}</div>;
      })}
    </div>
    {condition ? <p className="text-xs text-muted-foreground">{condition}</p> : null}
    {editable && open ? <div id={editorId} className="space-y-2 rounded-lg bg-muted/50 p-2">
      <WeightInput label={`${title} suggestion in kg`} step={step} original={original} value={value} onChange={setValue} />
      <Textarea aria-label={`Note about ${title}`} placeholder="Optional note about this attempt" maxLength={240} rows={2}
        className="min-h-14" value={note} onChange={event => setNote(event.target.value)} />
      {value != null ? <Button type="button" size="sm" variant="ghost" onClick={() => setValue()}>Use coach weight</Button> : null}
    </div> : note ? <p className="whitespace-pre-wrap text-xs text-muted-foreground">{note}</p> : null}
  </div>;
}

function WeightInput({ label, step, original, value, onChange }: { label: string; step: number; original: number | null;
  value?: string; onChange: (value: string) => void }) {
  const parsed = readWeight(value);
  const current = parsed != null && Number.isFinite(parsed) ? parsed : original ?? 0;
  const adjust = (direction: number) => {
    const units = current / step;
    const atStep = Math.abs(units - Math.round(units)) < 1e-6;
    const next = atStep ? Math.round(units) + direction : direction < 0 ? Math.floor(units) : Math.ceil(units);
    onChange(String(Math.min(600, Math.max(step, Number((next * step).toFixed(3))))));
  };
  return <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5">
    <Button type="button" size="icon" variant="outline" aria-label={`Decrease ${label} by ${step} kg`}
      disabled={current <= step} onClick={() => adjust(-1)}><Minus className="h-4 w-4" /></Button>
    <Input aria-label={label} inputMode="decimal" placeholder="kg" maxLength={8} className="text-center tabular-nums"
      value={value ?? original?.toString() ?? ""} onChange={event => onChange(event.target.value)} />
    <Button type="button" size="icon" variant="outline" aria-label={`Increase ${label} by ${step} kg`}
      disabled={current >= 600} onClick={() => adjust(1)}><Plus className="h-4 w-4" /></Button>
  </div>;
}

function ReviewAnnotation({ label, item, enabled, weight, onChange }: { label: string; item?: Annotation; enabled: boolean;
  weight?: { original: number; step: number }; onChange: (item: Annotation) => void }) {
  if (!enabled && !item?.value && !item?.note) return <p className="py-1 text-xs text-muted-foreground">{label}</p>;
  return <details className="py-1 text-xs">
    <summary className="cursor-pointer py-1">{label}{item?.value ? ` · Proposed ${item.value}${weight ? " kg" : ""}` : item?.note ? " · Note" : ""}
      {enabled ? <Pencil aria-hidden="true" className="ml-2 inline h-3 w-3 text-muted-foreground" /> : null}</summary>
    {enabled ? <div className="mt-1 space-y-1">
      {weight ? <WeightInput label={`Proposed change for ${label}`} step={weight.step} original={weight.original} value={item?.value}
        onChange={value => onChange({ ...item, value })} />
        : <Input aria-label={`Proposed change for ${label}`} placeholder="Proposed change"
          maxLength={120} value={item?.value ?? ""} onChange={event => onChange({ ...item, value: event.target.value })} />}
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
  const [warmupWeights, setWarmupWeights] = useState<Record<string, string>>({});
  const [editedPriorities, setEditedPriorities] = useState<CompetitionPriority[] | undefined>();
  const changedSinceOpen = reviewAnchor.version !== base?.id || reviewAnchor.response !== data.response?.updated_at;
  const suggestions = data.answer?.choices ?? {};
  const canReview = data.canReview && !!base && !!data.answer && !!data.response?.submitted_at && !data.response.competition_review && data.response.status !== "reviewed";
  const stale = !!base && !final && data.shared.versionId !== base.id;
  const run = useMutation({
    mutationFn: async (share: boolean) => {
      if (!base) throw new Error("Save a gameplan before confirming.");
      if (changedSinceOpen) throw new Error("Review the latest comparison before approving.");
      const adjustments = warmupReviewWeights.safeParse(Object.fromEntries(acceptedWarmups.flatMap(key =>
        warmupWeights[key] == null ? [] : [[key, readWeight(warmupWeights[key])]])));
      if (!adjustments.success) throw new Error("Enter valid warm-up weights in kg.");
      return review({ data: { competitionId, expected: base.id, choices: choicesFromInput(weights), alternatives, note, share,
        expectedResponse: reviewAnchor.response ?? "", acceptDetails: acceptedDetails, acceptWarmups: acceptedWarmups,
        warmupWeights: adjustments.data,
        priorities: editedPriorities?.filter(row => row.kind !== "priority" || row.label.trim()) } });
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
    {data.answer.priorities !== undefined ? <div className="space-y-2 border-t pt-2 text-sm">
      <p className="font-medium">Athlete’s proposed goals</p>
      {(data.shared.priorities ?? []).length ? <p className="text-xs text-muted-foreground">Sent goals · {data.shared.priorities?.map(priorityLabel).join(", ")}</p> : null}
      <p className="text-xs">{data.answer.priorities.map(priorityLabel).join(", ") || "Clear the current goals"}</p>
      {canReview ? <Button type="button" size="sm" variant="outline" onClick={() =>
        setEditedPriorities(editedPriorities ? undefined : data.answer?.priorities)}>{editedPriorities ? "Keep current goals" : "Use proposed goals"}</Button> : null}
      {canReview && editedPriorities ? <CompetitionPriorities values={editedPriorities} onChange={setEditedPriorities} /> : null}
    </div> : null}
    {reviewFeedback(data.shared, data.answer).filter(item => Object.hasOwn(data.answer?.annotations ?? {}, item.key)).map(item =>
      <div key={item.key} data-feedback-item={item.key} className="border-t pt-2 text-sm">
        <p className="font-medium">{item.label}</p>
        <p className="text-xs text-muted-foreground">{[item.original && `Original ${item.original}`, item.requested && `Requested ${item.requested}`, item.note].filter(Boolean).join(" · ")}</p>
        {canReview && item.key.includes(".warmup.") ? <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="ghost" onClick={() => {
            if (acceptedWarmups.includes(item.key)) {
              setAcceptedWarmups(old => old.filter(key => key !== item.key));
              return;
            }
            setAcceptedWarmups(old => [...old, item.key]);
            setWarmupWeights(old => ({ ...old, [item.key]: item.requested ?? item.original?.split(" ")[0] ?? "" }));
          }}>{acceptedWarmups.includes(item.key) ? "Keep current warm-up" : item.requested ? "Use proposed warm-up" : "Adjust warm-up"}</Button>
          {acceptedWarmups.includes(item.key) ? <Input aria-label={`${item.label} final weight in kg`} inputMode="decimal"
            value={warmupWeights[item.key] ?? ""} className="w-28" onChange={event =>
              setWarmupWeights(old => ({ ...old, [item.key]: event.target.value }))} /> : null}
        </div> : null}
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
                setWeights(old => ({ ...old, [lift]: { ...old[lift], [key]: old[lift]?.[key] ? undefined : String(proposed) } }))}>
                {weights[lift]?.[key] ? "Keep current" : "Use suggestion"}
              </Button> : null}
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
