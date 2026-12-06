import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { builderNav } from "@/lib/builder-nav";
import { editorPlaces, liveEditorTarget, manualReviewVisible, reviewChanges } from "@/lib/program-ai/editor-handoff";
import { ChangeCard } from "./edit-with-ai";

export function EditorReview({ clientId, blockId, reviewId, changeId, part, weeks }: {
  clientId: string; blockId: string; reviewId: string; changeId: string; part: number;
  weeks: Parameters<typeof liveEditorTarget>[1];
}) {
  const review = useQuery({
    queryKey: ["program-editor-suggestion", clientId, reviewId],
    queryFn: async () => {
      const { data, error } = await supabase.from("program_ai_edits").select("id,instruction,status,result,applied_changes")
        .eq("id", reviewId).eq("target_kind", "client").eq("client_id", clientId).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const turn = review.data ? { ...review.data, result: review.data.result as Parameters<typeof reviewChanges>[0]["result"] } : null;
  const change = turn && manualReviewVisible(turn)
    ? reviewChanges(turn, true).manual.find(c => c.id === changeId && c.ok) : null;
  const place = change && turn ? editorPlaces(turn, change, blockId)[part] : null;
  const belongs = place?.blockId === blockId;
  const at = belongs && place ? liveEditorTarget(place, weeks) : null;
  const jumped = useRef("");
  const key = [reviewId, changeId, part, blockId].join("/");
  useEffect(() => {
    if (!at || jumped.current === key) return;
    jumped.current = key;
    builderNav.go(at);
  }, [key, at]);
  if (review.isPending) return <p className="text-sm text-muted-foreground" role="status">Loading Cleo’s suggestion…</p>;
  if (!change || !place || !belongs) return (
    <div className="rounded-md border border-border p-3 text-sm" role="status">
      {review.isError ? <Button variant="outline" size="sm" onClick={() => void review.refetch()}>Retry loading the suggestion</Button> : "This suggestion is no longer available for this block."}
    </div>
  );
  const day = place.dayDiffIndex == null ? null : change.days[place.dayDiffIndex];
  const focused = day ? { ...change, days: [day], blockChanges: [], schedule: null,
    touched: { workouts: 1, exercises: day.rows.length, weeks: [] } } : place.blockRef
    ? { ...change, days: [], blockChanges: change.blockChanges?.filter(b => b.ref === place.blockRef), schedule: null,
      touched: { workouts: 0, exercises: 0, weeks: [] } } : change;
  return (
    <section className="space-y-2 rounded-lg border border-border bg-background p-3" aria-label="Cleo’s suggestion">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Cleo’s suggestion · {place.label}</h2>
        {at && <Button type="button" variant="outline" size="sm" onClick={() => builderNav.go(at)}>Show {at.view === "week" ? "week" : "workout"}</Button>}
      </div>
      <p className="text-xs text-muted-foreground">{!at && (place.dayId || place.weekId || place.rowId)
        ? "The referenced workout or exercise has changed. Check the current block before editing."
        : "Compare the saved suggestion with the current program. Enter any changes you want in the editor."}</p>
      <ChangeCard key={key} change={focused} checked={false} disabled readOnly onChange={() => {}} defaultOpen />
    </section>
  );
}
