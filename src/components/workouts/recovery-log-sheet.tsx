import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { HeaderAction } from "@/components/ui/header-action";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { AiConsentInline, useMyAiConsent } from "@/components/ai-consent/ai-consent";
import { PainReporter } from "@/components/pain/pain-reporter";
import { VoiceMicButton, VoiceStatusLine } from "@/components/voice/voice-recorder";
import { useVoiceDictation } from "@/hooks/use-voice-dictation";
import { supabase } from "@/integrations/supabase/client";
import {
  ACTIVITY_PROFILES,
  activityFromRow,
  activityMuscles,
  activityType,
  emptyActivity,
  type ActivityDraft,
} from "@/lib/activity/external";
import { interpretActivities } from "@/lib/activity/interpret";
import { ACTIVITY_COLUMNS, invalidateRecoveryLogs } from "@/lib/activity/queries";
import { FINE_MUSCLES } from "@/lib/analytics/training-load";
import { transcribePainVoiceFn } from "@/lib/pain/describe.functions";
import { entriesFromReports, followUpFor } from "@/lib/pain/history";
import { getPainReportContextFn } from "@/lib/pain/pain.functions";
import {
  applyDescribed,
  needsScore,
  picksFromEntries,
  picksToReports,
  type PainPick,
} from "@/lib/pain/picks";
import { placeLabel } from "@/lib/pain/report";
import { safetyQuestions } from "@/lib/pain/describe";
import { needsSafetyNotice } from "@/lib/pain/safety";

const sb = supabase as any;
const control = "min-h-11 w-full rounded-lg border border-border bg-background px-2 text-base";
const link =
  "min-h-11 rounded-lg px-2 text-sm font-medium text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground";
const PAGE_SIZE = 20;
type Draft = ActivityDraft & {
  id: string;
  revision?: string;
  expected?: string;
  picks: PainPick[];
  words?: string;
  reviewSymptoms?: boolean;
};

export default function RecoveryLogSheet({
  clientId,
  today,
  kind,
  open,
  onClose,
}: {
  clientId: string;
  today: string;
  kind: "activity" | "symptom";
  open: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const getContext = useServerFn(getPainReportContextFn);
  const [history, setHistory] = useState(false);
  const [page, setPage] = useState(0);
  const [text, setText] = useState("");
  const [previousText, setPreviousText] = useState("");
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [picks, setPicks] = useState<PainPick[]>([]);
  const [symptomId, setSymptomId] = useState(() => crypto.randomUUID());
  const [quickUpdate, setQuickUpdate] = useState("");
  const progressId = useRef("");
  const editRequest = useRef(0);

  const context = useQuery({
    queryKey: ["pain-report-context", clientId, "independent"],
    enabled: open,
    staleTime: 60_000,
    queryFn: () => getContext({ data: {} }),
  });
  const ctx = context.data?.clientId === clientId ? context.data : null;
  const date = ctx?.today ?? today;
  const activities = useQuery({
    queryKey: ["external-activity-history", clientId, page],
    enabled: open && history,
    queryFn: async () => {
      const { data, error } = await sb
        .from("external_activities")
        .select(ACTIVITY_COLUMNS)
        .eq("client_id", clientId)
        .is("deleted_at", null)
        .order("performed_on", { ascending: false })
        .order("id")
        .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
      if (error) throw error;
      return (data ?? []).map(activityFromRow) as ReturnType<typeof activityFromRow>[];
    },
  });

  const active = (ctx?.entries ?? [])
    .filter((entry) => entry.stored)
    .sort((a, b) => b.at.localeCompare(a.at))
    .filter(
      (entry, i, all) =>
        all.findIndex(
          (other) =>
            other.region === entry.region &&
            other.site === entry.site &&
            other.side === entry.side &&
            other.symptom === entry.symptom,
        ) === i,
    )
    .filter((entry) => entry.progress?.status !== "resolved")
    .slice(0, 8);

  function interpret(words: string) {
    const clean = words.trim();
    if (!clean || (clean === previousText && drafts.length)) return;
    setPreviousText(clean);
    setDrafts(
      interpretActivities(clean, date).map(({ draft, symptoms }) => {
        const parsed = applyDescribed(
          [],
          symptoms.places,
          ctx
            ? (place) =>
                followUpFor(ctx.entries, place.region, place.side, {
                  today: date,
                  site: place.site,
                  symptom: place.symptom,
                })
            : undefined,
        ).picks;
        const reviewSymptoms =
          parsed.some(needsScore) ||
          needsSafetyNotice(parsed) ||
          safetyQuestions(
            parsed.map((p) => ({
              ...p,
              feel: p.feel ?? [],
              site: p.site ?? null,
              symptom: p.symptom ?? null,
            })),
          ).length > 0;
        return { ...draft, id: crypto.randomUUID(), picks: parsed, reviewSymptoms };
      }),
    );
  }

  const save = useMutation({
    mutationFn: async (entries: unknown[]) => {
      const { error } = await sb.rpc("log_external_activity_or_symptom", {
        _client_id: clientId,
        _entries: entries,
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: (_, entries) => {
      invalidateRecoveryLogs(qc, clientId);
      const removed = !!(entries[0] as { delete?: boolean })?.delete;
      if (!removed) {
        setText("");
        setDrafts([]);
        setPreviousText("");
        setPicks([]);
        setSymptomId(crypto.randomUUID());
        onClose();
      }
      toast.success(
        removed ? "Activity deleted" : kind === "activity" ? "Activity saved" : "Symptom saved",
      );
    },
  });
  const progress = useMutation({
    mutationFn: async (status: "better" | "worse" | "resolved") => {
      const { error } = await sb.from("pain_report_updates").upsert(
        {
          id: progressId.current,
          client_id: clientId,
          report_id: quickUpdate,
          status,
          score: status === "resolved" ? 0 : null,
        },
        { onConflict: "id", ignoreDuplicates: true },
      );
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      setQuickUpdate("");
      invalidateRecoveryLogs(qc, clientId);
      toast.success("Symptom updated");
    },
  });
  const busy = save.isPending || progress.isPending;
  const reports = picksToReports(picks);
  const textPending = !!text.trim() && previousText !== text.trim();
  const activityReady =
    drafts.length > 0 &&
    drafts.every(
      (draft) =>
        draft.activity.trim() &&
        draft.day &&
        draft.day <= date &&
        draft.minutes != null &&
        Number.isInteger(draft.minutes) &&
        draft.minutes >= 1 &&
        draft.minutes <= 1440 &&
        !draft.picks.some(needsScore) &&
        !draft.words?.trim(),
    );

  function changeDraft(id: string, patch: Partial<Draft>) {
    setDrafts((current) =>
      current.map((draft) => (draft.id === id ? { ...draft, ...patch } : draft)),
    );
  }
  function startManual() {
    setPreviousText(text.trim());
    setDrafts((current) => [
      ...current,
      { ...emptyActivity(date), id: crypto.randomUUID(), picks: [] },
    ]);
  }
  function openEntry(row: ReturnType<typeof activityFromRow>, repeat: boolean) {
    const request = ++editRequest.current;
    const launch = (linked: PainPick[]) => {
      if (request !== editRequest.current) return;
      setText("");
      setPreviousText("");
      setDrafts([
        repeat
          ? {
              ...row,
              id: crypto.randomUUID(),
              revision: undefined,
              day: date,
              perceivedFatigue: null,
              picks: [],
            }
          : { ...row, expected: row.revision, revision: crypto.randomUUID(), picks: linked },
      ]);
      setHistory(false);
    };
    if (repeat) {
      launch([]);
      return;
    }
    void sb
      .from("pain_reports")
      .select("*")
      .eq("client_id", clientId)
      .eq("activity_id", row.id)
      .then(
        ({ data, error }: any) =>
          error
            ? toast.error("Couldn't load linked symptoms.")
            : launch(picksFromEntries(entriesFromReports(data ?? []))),
        () => toast.error("Couldn't load linked symptoms."),
      );
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) {
          editRequest.current++;
          onClose();
        }
      }}
    >
      <SheetContent
        side="bottom"
        className="mx-auto max-h-[90dvh] max-w-xl overflow-y-auto rounded-t-2xl px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-5"
      >
        <SheetHeader navigation={kind === "activity" && history ? (
          <HeaderAction
            label="Back to logging"
            onClick={() => {
              editRequest.current++;
              setHistory(false);
            }}
          />
        ) : undefined}>
          <SheetTitle>
            {kind === "symptom" ? "Report symptom" : history ? "Activity history" : "Log activity"}
          </SheetTitle>
          <SheetDescription className="sr-only">
            {kind === "symptom"
              ? "Describe a symptom or update an existing report."
              : "Log activity outside your training plan."}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-3 space-y-3">
          {kind === "symptom" ? (
            <>
              {active.length > 0 && (
                <details className="rounded-lg border px-2">
                  <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">
                    Update an existing symptom
                  </summary>
                  <select
                    aria-label="Existing symptom"
                    className={control}
                    value={quickUpdate}
                    onChange={(e) => {
                      progressId.current = crypto.randomUUID();
                      setQuickUpdate(e.target.value);
                    }}
                  >
                    <option value="">Choose a report</option>
                    {active.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {placeLabel(entry)} · {entry.date}
                      </option>
                    ))}
                  </select>
                  {quickUpdate && (
                    <div className="flex flex-wrap">
                      {(["better", "worse", "resolved"] as const).map((status) => (
                        <button
                          key={status}
                          type="button"
                          className={link}
                          disabled={busy}
                          onClick={() => {
                            if (
                              status !== "resolved" ||
                              window.confirm("Mark this symptom resolved at 0/10?")
                            ) {
                              if (progress.variables && progress.variables !== status)
                                progressId.current = crypto.randomUUID();
                              progress.mutate(status);
                            }
                          }}
                        >
                          {status === "better"
                            ? "Improving"
                            : status === "worse"
                              ? "Worsening"
                              : "Resolved"}
                        </button>
                      ))}
                    </div>
                  )}
                </details>
              )}
              <PainReporter
                ctx={ctx}
                picks={picks}
                onChange={setPicks}
                draftText={text}
                onDraftText={setText}
              />
              <Button
                className="w-full"
                disabled={busy || !reports.length || picks.some(needsScore) || !!text.trim()}
                onClick={() => save.mutate([{ id: symptomId, reports }])}
              >
                {busy ? "Saving…" : "Save symptom"}
              </Button>
            </>
          ) : history ? (
            <>
              {activities.isPending && (
                <p role="status" className="text-sm">
                  Loading activities…
                </p>
              )}
              {activities.isError && (
                <button type="button" className={link} onClick={() => void activities.refetch()}>
                  Retry loading history
                </button>
              )}
              {activities.data?.length === 0 && (
                <p className="text-sm text-muted-foreground">No activities on this page.</p>
              )}
              {activities.data?.slice(0, PAGE_SIZE).map((row) => (
                <div key={row.id} className="border-t pt-2">
                  <p className="text-sm font-medium">{row.activity}</p>
                  <p className="text-xs text-muted-foreground">
                    {row.day} · {row.minutes} min{row.intensity ? " · " + row.intensity : ""}
                    {row.perceivedFatigue ? " · Felt " + row.perceivedFatigue + " fatigue" : ""}
                  </p>
                  <div className="flex flex-wrap">
                    <button
                      type="button"
                      className={link}
                      disabled={busy}
                      onClick={() => openEntry(row, true)}
                    >
                      Repeat
                    </button>
                    <button
                      type="button"
                      className={link}
                      disabled={busy}
                      onClick={() => openEntry(row, false)}
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      className={link}
                      disabled={busy}
                      onClick={() => {
                        if (
                          window.confirm("Delete this activity and its linked symptom entries?")
                        ) {
                          const previous = save.variables?.[0] as
                            | { id?: string; revision?: string; delete?: boolean }
                            | undefined;
                          const revision =
                            previous?.delete && previous.id === row.id
                              ? previous.revision
                              : crypto.randomUUID();
                          save.mutate([
                            { id: row.id, expected: row.revision, revision, delete: true },
                          ]);
                        }
                      }}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
              <div className="flex justify-between">
                {page > 0 && (
                  <button type="button" className={link} onClick={() => setPage(page - 1)}>
                    Previous
                  </button>
                )}
                {(activities.data?.length ?? 0) > PAGE_SIZE && (
                  <button type="button" className={link} onClick={() => setPage(page + 1)}>
                    Next
                  </button>
                )}
              </div>
            </>
          ) : (
            <>
              {open && !drafts.some((draft) => draft.expected) && (
                <ActivityVoice
                  text={text}
                  setText={setText}
                  interpret={interpret}
                  needsReview={textPending || drafts.length === 0}
                />
              )}
              <div className="flex flex-wrap justify-between">
                {drafts.length < 8 && (
                  <button type="button" className={link} disabled={busy} onClick={startManual}>
                    {drafts.length ? "Add another" : "Enter manually"}
                  </button>
                )}
                <button
                  type="button"
                  className={link}
                  disabled={busy}
                  onClick={() => setHistory(true)}
                >
                  Activity history
                </button>
              </div>
              {drafts.map((draft) => (
                <div key={draft.id} className="space-y-2 rounded-xl border p-3">
                  <div className="flex gap-2">
                    <input
                      className={control}
                      aria-label="Activity name"
                      placeholder="Activity"
                      maxLength={80}
                      value={draft.activity}
                      onChange={(e) =>
                        changeDraft(draft.id, {
                          activity: e.target.value,
                          type: activityType(e.target.value),
                        })
                      }
                    />
                    <button
                      type="button"
                      className={link}
                      aria-label="Remove draft activity"
                      disabled={busy}
                      onClick={() => setDrafts((all) => all.filter((d) => d.id !== draft.id))}
                    >
                      ×
                    </button>
                  </div>
                  <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
                    <input
                      type="date"
                      className={control}
                      aria-label="Activity date"
                      min="1900-01-01"
                      max={date}
                      value={draft.day}
                      onChange={(e) => changeDraft(draft.id, { day: e.target.value })}
                    />
                    <input
                      type="number"
                      inputMode="numeric"
                      min={1}
                      max={1440}
                      className={control}
                      aria-label="Duration in minutes"
                      placeholder="Minutes"
                      value={draft.minutes ?? ""}
                      onChange={(e) =>
                        changeDraft(draft.id, {
                          minutes: e.target.value ? Number(e.target.value) : null,
                        })
                      }
                    />
                  </div>
                  {!draft.minutes && (
                    <div className="flex flex-wrap" aria-label="Quick durations">
                      {[15, 30, 45, 60, 90].map((minutes) => (
                        <button
                          type="button"
                          key={minutes}
                          className={link}
                          onClick={() => changeDraft(draft.id, { minutes })}
                        >
                          {minutes} min
                        </button>
                      ))}
                    </div>
                  )}
                  <label className="block text-xs">
                    Intensity
                    <select
                      className={control}
                      value={draft.intensity ?? ""}
                      onChange={(e) =>
                        changeDraft(draft.id, {
                          intensity: (e.target.value || null) as Draft["intensity"],
                        })
                      }
                    >
                      <option value="">Unspecified</option>
                      <option value="easy">Easy</option>
                      <option value="moderate">Moderate</option>
                      <option value="hard">Hard</option>
                    </select>
                  </label>
                  {draft.picks.length > 0 && (
                    <p className="text-xs">Reported: {draft.picks.map(placeLabel).join(", ")}</p>
                  )}
                  <details
                    open={draft.reviewSymptoms || undefined}
                    onToggle={(event) => {
                      if (draft.reviewSymptoms && !event.currentTarget.open)
                        changeDraft(draft.id, { reviewSymptoms: false });
                    }}
                  >
                    <summary className="min-h-11 cursor-pointer py-3 text-sm">
                      {draft.picks.length ? "Review reported symptoms" : "Add a symptom"}
                    </summary>
                    <ActivitySymptomDetails
                      draft={draft}
                      ctx={
                        ctx
                          ? {
                              ...ctx,
                              today: date,
                              entries: ctx.entries.filter(
                                (entry) =>
                                  !draft.expected ||
                                  !draft.picks.some((pick) => pick.uid === entry.id),
                              ),
                            }
                          : null
                      }
                      changeDraft={changeDraft}
                    />
                  </details>
                  <details>
                    <summary className="min-h-11 cursor-pointer py-3 text-sm">
                      Estimated impact
                    </summary>
                    <p className="text-xs text-muted-foreground">
                      {ACTIVITY_PROFILES[draft.type].demand}.{" "}
                      {Object.keys(activityMuscles(draft)).join(", ") ||
                        "No localized estimate yet."}
                    </p>
                    <div
                      className="flex flex-wrap items-center gap-x-1 text-xs"
                      aria-label="Optional perceived fatigue"
                    >
                      <span>Felt</span>
                      {(["low", "medium", "high"] as const).map((level) => (
                        <button
                          key={level}
                          type="button"
                          className={link}
                          aria-pressed={draft.perceivedFatigue === level}
                          onClick={() =>
                            changeDraft(draft.id, {
                              perceivedFatigue: draft.perceivedFatigue === level ? null : level,
                            })
                          }
                        >
                          {level}
                        </button>
                      ))}
                      <span>fatigue</span>
                    </div>
                    <details>
                      <summary className="min-h-11 cursor-pointer py-3 text-sm">
                        Correct estimated areas
                      </summary>
                      <div className="flex flex-wrap">
                        {FINE_MUSCLES.map((muscle) => {
                          const areas =
                            draft.areas ??
                            (Object.keys(
                              activityMuscles(draft),
                            ) as (typeof FINE_MUSCLES)[number][]);
                          const selected = areas.includes(muscle);
                          return (
                            <button
                              type="button"
                              key={muscle}
                              className={link}
                              aria-pressed={selected}
                              onClick={() =>
                                changeDraft(draft.id, {
                                  areas: selected
                                    ? areas.filter((area) => area !== muscle)
                                    : [...areas, muscle],
                                })
                              }
                            >
                              {muscle}
                            </button>
                          );
                        })}
                      </div>
                    </details>
                  </details>
                </div>
              ))}
              {drafts.length > 0 && (
                <Button
                  className="w-full"
                  disabled={busy || !activityReady || textPending}
                  onClick={() =>
                    save.mutate(
                      drafts.map(({ picks: symptoms, reviewSymptoms: _, words: __, ...draft }) => ({
                        ...draft,
                        reports: picksToReports(symptoms),
                      })),
                    )
                  }
                >
                  {busy ? "Saving…" : drafts.length > 1 ? "Save activities" : "Save activity"}
                </Button>
              )}
            </>
          )}
          {(save.error || progress.error) && (
            <p role="alert" className="text-sm text-destructive">
              {(save.error || progress.error)?.message}
            </p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function ActivitySymptomDetails({
  draft,
  ctx,
  changeDraft,
}: {
  draft: Draft;
  ctx: React.ComponentProps<typeof PainReporter>["ctx"];
  changeDraft: (id: string, patch: Partial<Draft>) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  // The report editor carries the original safety checks and anatomical picker.
  if (!expanded && !draft.reviewSymptoms)
    return (
      <button type="button" className={link} onClick={() => setExpanded(true)}>
        Open symptom reporter
      </button>
    );
  return (
    <PainReporter
      ctx={ctx}
      picks={draft.picks}
      onChange={(picks) => changeDraft(draft.id, { picks })}
      draftText={draft.words ?? ""}
      onDraftText={(words) => changeDraft(draft.id, { words })}
    />
  );
}

function ActivityVoice({
  text,
  setText,
  interpret,
  needsReview,
}: {
  text: string;
  setText: (text: string) => void;
  interpret: (text: string) => void;
  needsReview: boolean;
}) {
  const transcribe = useServerFn(transcribePainVoiceFn);
  const consent = useMyAiConsent();
  const [askConsent, setAskConsent] = useState(false);
  const voice = useVoiceDictation({
    maxMs: 60_000,
    transcribe: (audio, mime) => transcribe({ data: { audio, mime } }),
    onText: (words) => {
      setText(words);
      interpret(words);
    },
    tooShort: "Tap the mic, describe your activity, then tap again.",
  });
  function toggleVoice() {
    if (voice.state === "recording") return voice.finish();
    if (consent.askable && consent.state !== "granted") setAskConsent(true);
    else void voice.start();
  }
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">
        Describe or record activity outside your workouts to help estimate muscle fatigue and recovery.
      </p>
      <div className="flex items-start gap-2">
        <textarea
          className={control + " min-h-20 py-2"}
          rows={2}
          aria-label="Describe your activity"
          placeholder="e.g. Went hiking yesterday for 2 hours, moderate effort."
          value={text}
          maxLength={600}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              interpret(text);
            }
          }}
        />
        <VoiceMicButton
          state={voice.state}
          label={voice.state === "recording" ? "Finish recording" : "Describe activity by voice"}
          onClick={toggleVoice}
        />
      </div>
      <VoiceStatusLine voice={voice} />
      {askConsent && (
        <AiConsentInline
          use="Transcribe your activity recording"
          via="OpenAI"
          onAllowed={() => {
            setAskConsent(false);
            void voice.start();
          }}
          onNo={() => setAskConsent(false)}
        />
      )}
      {needsReview && text.trim() && (
        <Button variant="outline" onClick={() => interpret(text)}>
          Review activity
        </Button>
      )}
    </div>
  );
}
