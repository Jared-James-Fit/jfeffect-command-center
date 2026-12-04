import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { ATTEMPTS, attemptChoicesSchema, LIFT_LABEL, compatibleAttemptChoices, confirmationIssue,
  type AttemptAlternatives, type AttemptChoices } from "@/lib/competition/attempt-confirmation";
import { attemptCondition, attemptOptions, LIFTS, projectionDetails, emptyGameplan, type AttemptLine } from "@/lib/competition/gameplan";
import { readAttemptConfirmationFn, reviewAttemptConfirmationFn, submitAttemptConfirmationFn } from "@/lib/competition/workspace-forms.functions";
import type { Lift } from "@/lib/competition/types";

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

export function AttemptConfirmation({ competitionId, coach = false }: { competitionId: string; coach?: boolean }) {
  const read = useServerFn(readAttemptConfirmationFn);
  const q = useQuery({
    queryKey: ["attempt-confirmation", competitionId, coach],
    queryFn: () => read({ data: { competitionId, coach } }),
    refetchOnMount: "always",
  });
  if (q.isPending) return <p className="py-4 text-sm text-muted-foreground">Loading attempt recommendations…</p>;
  if (q.isError) return <div className="space-y-2 p-3 text-sm"><p>{q.error.message}</p><Button size="sm" variant="outline" onClick={() => void q.refetch()}>Try again</Button></div>;
  return coach ? <CoachReview key={q.data.base?.id ?? "closed"} data={q.data} competitionId={competitionId} />
    : <AthleteResponse data={q.data} competitionId={competitionId} />;
}

function choicesFromInput(values: DraftWeights): AttemptChoices {
  return attemptChoicesSchema.parse(Object.fromEntries(Object.entries(values).map(([lift, changes]) => [
    lift, Object.fromEntries(Object.entries(changes).flatMap(([key, value]) => value.trim() ? [[key, Number(value.replace(",", "."))]] : [])),
  ])));
}

function AthleteResponse({ data, competitionId }: { data: Read; competitionId: string }) {
  const qc = useQueryClient();
  const submit = useServerFn(submitAttemptConfirmationFn);
  const [weights, setWeights] = useState<DraftWeights>({});
  const [note, setNote] = useState("");
  const [addNote, setAddNote] = useState(false);
  const [editing, setEditing] = useState(false);
  const canSubmit = data.canSubmit && !data.response?.submitted_at;
  const step = data.shared.rules.incrementKg;
  const total = projectionDetails({ ...emptyGameplan(), attempts: data.shared.attempts }, step).preferred.kg;
  const run = useMutation({
    mutationFn: async (agree: boolean) => {
      const choices = agree ? {} : choicesFromInput(weights);
      const issue = confirmationIssue(data.shared, choices);
      if (issue) throw new Error(issue);
      return submit({ data: { competitionId, confirmation: { choices, note: note.trim() || undefined } } });
    },
    onSuccess: () => { invalidateCompetitionForms(qc); toast.success("Recommendations submitted"); },
    onError: (error: Error) => toast.error(error.message),
  });
  return <div className="mx-auto max-w-xl space-y-4 p-4" data-attempt-confirmation>
    <div>
      <h2 className="text-lg font-semibold">Final Attempt Confirmation</h2>
      <p className="text-sm text-muted-foreground">{data.name} · {data.date} · Gameplan {data.shared.version}</p>
      <p className="mt-1 text-sm text-muted-foreground">Proposed attempts are in kilograms. Meet-day selections may change.</p>
    </div>
    {LIFTS.map(lift => {
      const line = data.shared.attempts[lift];
      const options = attemptOptions(line, step);
      if (!line) return null;
      return <section key={lift} className="space-y-2 rounded-xl border p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-semibold">{LIFT_LABEL[lift]}</h3>
          {canSubmit && editing && weights[lift] ? <Button size="sm" variant="ghost" onClick={() => setWeights(old => ({ ...old, [lift]: {} }))}>Agree with lift</Button> : null}
        </div>
        <div className="grid grid-cols-3 gap-2">
          {ATTEMPTS.map((key, index) => {
            const { conservative, preferred, aggressive } = options[index];
            const suggestion = data.answer?.choices[lift]?.[key];
            const alternatives = [...new Set([conservative, aggressive].filter((v): v is number => v != null))];
            return <div key={key} className="space-y-1 text-sm">
              <p className="text-xs text-muted-foreground">{attemptLabel[key]}</p>
              <p className="font-medium tabular-nums">{displayKg(preferred ?? line[key])}</p>
              {(canSubmit && editing) ? <>
                <Input aria-label={`${LIFT_LABEL[lift]} ${key} suggestion in kg`} inputMode="decimal"
                  placeholder={line[key]?.toString() ?? "kg"} value={weights[lift]?.[key] ?? ""}
                  onChange={e => setWeights(old => ({ ...old, [lift]: { ...old[lift], [key]: e.target.value } }))} />
                {alternatives.map(kg => <button type="button" key={kg} className="block rounded border px-1.5 py-1 text-left text-xs"
                  onClick={() => setWeights(old => ({ ...old, [lift]: { ...old[lift], [key]: String(kg) } }))}>
                  {kg} kg · {kg === conservative ? "Lower" : "Higher"}{attemptCondition(options, index, kg, step) ? ` · ${attemptCondition(options, index, kg, step)}` : ""}
                </button>)}
              </> : <>
                {alternatives.map(kg => <p key={kg} className="text-xs text-muted-foreground">{kg} kg{attemptCondition(options, index, kg, step) ? ` · ${attemptCondition(options, index, kg, step)}` : ""}</p>)}
                {suggestion != null && suggestion !== line[key] ? <p className="text-xs">You suggested {displayKg(suggestion)}</p> : null}
                {data.final ? <p className="text-xs text-muted-foreground">Approved {displayKg(data.final.attempts[lift]?.[key])}</p> : null}
              </>}
            </div>;
          })}
        </div>
        {line.note ? <p className="text-xs text-muted-foreground">{line.note}</p> : null}
      </section>;
    })}
    {total != null ? <p className="text-sm">Projected preferred total <strong>{total} kg</strong></p> : null}
    {data.answer?.note ? <p className="whitespace-pre-wrap text-sm">{data.answer.note}</p> : null}
    {data.response?.competition_review?.note ? <p className="whitespace-pre-wrap text-sm">Coach reply · {data.response.competition_review.note}</p> : null}
    {canSubmit ? <div className="space-y-2">
      {addNote ? <Textarea value={note} onChange={e => setNote(e.target.value)} maxLength={600} placeholder="Optional concerns or preferences" aria-label="Note to your coach" />
        : <Button size="sm" variant="ghost" onClick={() => setAddNote(true)}>Add a note</Button>}
      <div className="flex flex-wrap gap-2">
        {editing ? <>
          <Button loading={run.isPending} onClick={() => run.mutate(false)}>Submit recommendations</Button>
          <Button variant="outline" disabled={run.isPending} onClick={() => { setWeights({}); setEditing(false); }}>Use coach’s weights</Button>
        </> : <>
          <Button loading={run.isPending} onClick={() => run.mutate(true)}>Agree with the strategy</Button>
          <Button variant="outline" disabled={run.isPending} onClick={() => setEditing(true)}>Suggest a change</Button>
        </>}
      </div>
    </div> : null}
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
  const [weights, setWeights] = useState<DraftWeights>({});
  const [alternatives, setAlternatives] = useState<AttemptAlternatives>({});
  const [note, setNote] = useState("");
  const [addNote, setAddNote] = useState(false);
  const [editing, setEditing] = useState(false);
  const final = data.final;
  const base = data.base;
  const suggestions = data.answer?.choices ?? {};
  const canReview = data.canReview && !!base && !!data.answer && !final;
  const stale = !!base && !final && data.shared.versionId !== base.id;
  const run = useMutation({
    mutationFn: async () => {
      if (!base) throw new Error("Save a gameplan before confirming.");
      return review({ data: { competitionId, expected: base.id, choices: choicesFromInput(weights), alternatives, note } });
    },
    onSuccess: result => {
      invalidateCompetitionForms(qc);
      for (const key of ["competition-workspace", "my-meet", "documents", "competition-meetday"]) void qc.invalidateQueries({ queryKey: [key] });
      if (result.pdfError) toast.error("Confirmed. The PDF could not be filed. Retry from Gameplan.");
      else toast.success("Gameplan confirmed");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  if (!data.answer) return <p className="rounded-lg bg-muted p-3 text-sm">Awaiting the athlete’s recommendations.</p>;
  const hasSuggestions = LIFTS.some(lift => ATTEMPTS.some(key =>
    suggestions[lift]?.[key] != null && suggestions[lift]?.[key] !== data.shared.attempts[lift]?.[key]));
  return <section className="space-y-3 rounded-xl border p-3" data-attempt-confirmation-review>
    <div>
      <h3 className="font-semibold">Attempt comparison</h3>
      <p className="text-sm text-muted-foreground">{data.name} · Sent version {data.shared.version}{final ? ` · Approved version ${final.version}` : ""}</p>
      {stale ? <p className="mt-2 rounded-lg bg-warning/10 p-2 text-sm">Version {base.version} is now current. Select which suggestions to apply to this version.</p> : null}
    </div>
    {!hasSuggestions ? <p className="text-sm">The athlete agreed with the shared strategy.</p> : null}
    {data.answer.note ? <p className="whitespace-pre-wrap text-sm">{data.answer.note}</p> : null}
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
      const keys = ATTEMPTS.filter(key => editing || (suggestions[lift]?.[key] != null && suggestions[lift]?.[key] !== original?.[key])
        || (final && approved?.[key] !== original?.[key]) || (stale && current?.[key] !== original?.[key]));
      if (!keys.length) return null;
      return <div key={lift} className="space-y-1 border-t pt-2">
        <h4 className="text-sm font-semibold">{LIFT_LABEL[lift]}</h4>
        {keys.map(key => {
          const proposed = suggestions[lift]?.[key];
          const changed = proposed != null && proposed !== original?.[key];
          return <div key={key} className="grid grid-cols-3 items-center gap-2 text-xs">
            <p><strong>{attemptLabel[key]}</strong><br />Shared {displayKg(original?.[key])}</p>
            <p>{changed ? `Athlete ${displayKg(proposed)}` : "Agreed"}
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
        <Button size="sm" loading={run.isPending} onClick={() => run.mutate()}>Confirm gameplan</Button>
        {Object.keys(weights).length || Object.keys(alternatives).length ?
          <Button size="sm" variant="outline" disabled={run.isPending} onClick={() => { setWeights({}); setAlternatives({}); }}>Keep current weights</Button> : null}
      </div>
    </div> : null}
  </section>;
}
