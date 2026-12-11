import { useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { invalidateRecoveryLogs } from "@/lib/activity/queries";
import { localDay, shortDay, type PainEntry } from "@/lib/pain/history";
import type { PainProgress } from "@/lib/pain/progress";
import { placeLabel } from "@/lib/pain/report";
import {
  PROGRESS_LABEL,
  REVIEW_PROGRESS,
  latestPainPlaces,
  type ReviewProgressStatus,
} from "@/lib/pain/review-progress";

type Props = {
  clientId: string;
  entries: PainEntry[];
  today: string;
  timezone?: string | null;
  feedbackId?: string | null;
};

export function ReviewPainProgress({ clientId, entries, today, timezone, feedbackId }: Props) {
  const qc = useQueryClient();
  const [showMore, setShowMore] = useState(false);
  const [showRecovered, setShowRecovered] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const inflight = useRef(false);
  const retry = useRef<{ id: string; reportId: string; status: ReviewProgressStatus } | null>(null);
  const [updates, setUpdates] = useState<Record<string, PainProgress>>({});

  const save = useMutation({
    mutationFn: async (action: NonNullable<typeof retry.current>) => {
      const table = (supabase as any).from("pain_report_updates");
      const { data, error } = await table
        .insert({
          id: action.id,
          client_id: clientId,
          report_id: action.reportId,
          status: action.status,
          score: action.status === "resolved" ? 0 : null,
        })
        .select("created_at,status,score")
        .single();
      // The first insert may have committed before its response was lost.
      if (error?.code === "23505") {
        const previous = await table
          .select("created_at,status,score")
          .eq("id", action.id)
          .eq("client_id", clientId)
          .eq("report_id", action.reportId)
          .single();
        if (!previous.error && previous.data) return previous.data as PainProgress;
      }
      if (error || !data) throw new Error("Couldn’t save the pain update. Tap again to retry.");
      return data as PainProgress;
    },
    onSuccess: (update, action) => {
      retry.current = null;
      setUpdates((old) => ({ ...old, [action.reportId]: update }));
      setEditing(null);
      invalidateRecoveryLogs(qc, clientId);
    },
    onSettled: () => {
      inflight.current = false;
    },
  });

  function choose(reportId: string, status: ReviewProgressStatus) {
    if (inflight.current) return;
    inflight.current = true;
    const previous = retry.current;
    const action =
      previous?.reportId === reportId && previous.status === status
        ? previous
        : { id: crypto.randomUUID(), reportId, status };
    retry.current = action;
    save.mutate(action);
  }

  const places = latestPainPlaces(entries, today)
    .filter((entry) => entry.stored && (!feedbackId || entry.feedbackId !== feedbackId))
    .map((entry) => {
      const saved = updates[entry.id];
      return saved && (!entry.progress || saved.created_at >= entry.progress.created_at)
        ? { ...entry, progress: saved }
        : entry;
    });
  // Keep a just-closed row in place until the sheet closes so a mistaken tap
  // can be corrected with Change. On the next review it lives under Recovered.
  const active = places.filter(
    (entry) => entry.progress?.status !== "resolved" || updates[entry.id],
  );
  const recovered = places.filter(
    (entry) => entry.progress?.status === "resolved" && !updates[entry.id],
  );
  if (!places.length) return null;

  function row(entry: PainEntry) {
    const progress = entry.progress;
    const label = placeLabel(entry);
    const date = progress ? localDay(progress.created_at, timezone) : entry.date;
    const when = date === today ? "today" : shortDay(date);
    const score = progress ? progress.score : entry.score;
    const described = progress ? PROGRESS_LABEL[progress.status] : "Reported";
    const hasUpdateToday = !!progress && date === today;
    const showChoices =
      editing === entry.id || (!hasUpdateToday && progress?.status !== "resolved");
    return (
      <div key={entry.id} className="space-y-1">
        <div className="flex min-h-9 items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold">{label}</p>
            <p aria-live="polite" className="text-xs text-muted-foreground">
              {save.isPending && save.variables?.reportId === entry.id
                ? "Saving…"
                : `${described} ${when}${score != null ? ` · ${score}/10` : ""}`}
            </p>
            {save.isError && save.variables?.reportId === entry.id && (
              <p role="alert" className="text-xs text-destructive">
                Couldn’t save. Tap your choice to retry.
              </p>
            )}
          </div>
          {!showChoices && (
            <button
              type="button"
              className="min-h-11 px-2 text-xs font-semibold text-primary"
              aria-label={`Change update for ${label}`}
              onClick={() => setEditing(entry.id)}
            >
              Change
            </button>
          )}
        </div>
        {showChoices && (
          <div
            role="group"
            aria-label={`Update ${label}`}
            className="grid grid-cols-[1fr_1fr_1fr_1.5fr] gap-1"
          >
            {REVIEW_PROGRESS.map(({ status, label: choice }) => (
              <button
                key={status}
                type="button"
                disabled={save.isPending}
                aria-label={`${label}: ${choice}${status === "resolved" ? ", 0 out of 10" : ""}`}
                aria-pressed={hasUpdateToday && progress?.status === status}
                className="min-h-11 rounded-lg border border-border px-1 text-xs font-semibold leading-tight aria-pressed:border-primary aria-pressed:text-primary disabled:opacity-60"
                onClick={() => choose(entry.id, status)}
              >
                {choice}
                {status === "resolved" && (
                  <span className="block text-[10px] font-normal">0/10</span>
                )}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <section
      aria-label="Recent pain"
      className="mt-2 space-y-2 rounded-xl border border-border/70 bg-secondary/15 px-3 py-2"
    >
      {active.length > 0 && (
        <>
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            <h3 className="text-sm font-bold">How does it feel today?</h3>
            <span className="text-[11px] text-muted-foreground">Tap to save</span>
          </div>
          {(showMore ? active : active.slice(0, 1)).map(row)}
          {active.length > 1 && (
            <button
              type="button"
              className="min-h-11 text-xs font-semibold text-primary"
              aria-expanded={showMore}
              onClick={() => setShowMore(!showMore)}
            >
              {showMore ? "Show less" : `Show ${active.length - 1} more`}
            </button>
          )}
        </>
      )}
      {recovered.length > 0 && (
        <div>
          <button
            type="button"
            className="min-h-11 text-xs font-semibold text-muted-foreground"
            aria-expanded={showRecovered}
            onClick={() => setShowRecovered(!showRecovered)}
          >
            Recovered ({recovered.length})
          </button>
          {showRecovered && <div className="space-y-2">{recovered.map(row)}</div>}
        </div>
      )}
    </section>
  );
}
