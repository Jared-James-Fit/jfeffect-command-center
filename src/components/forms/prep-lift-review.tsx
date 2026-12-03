import { useQuery } from "@tanstack/react-query";
import { Video } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormMediaStrip } from "@/components/forms/form-media";
import { setLine, type MediaItem } from "@/lib/form-media";
import { supabase } from "@/integrations/supabase/client";
import { listAnswers, listFiles, getFileSignedUrl, type NfQuestion, type NfAnswer, type NfFile } from "@/lib/native-forms";
import { groupLiftQuestions, liftQuestionMeta, finalPrepView } from "@/lib/lift-request-template";

type FormMeta = { id: string; title: string; description?: string | null; settings?: Record<string, unknown> | null };
type Clip = { id: string; path?: string; ref?: string };
type Lift = { id: string; title: string; weight: number | null; unit: string; reps: number | null; rpe: number | null; date: string; notes: string; clips: Clip[] };
const db = supabase as any;

export function prepReviewGroups(form: FormMeta, questions: NfQuestion[], answers: NfAnswer[], files: NfFile[]) {
  const active = questions.filter(q => !q.archived_at);
  const view = finalPrepView(form, active);
  const byQuestion = new Map(answers.map(a => [a.question_id, a]));
  const groups = groupLiftQuestions(questions).map(group => {
    const lifts: Lift[] = group.items.flatMap(item => {
      const field = (name: string) => item.questions.find(q => liftQuestionMeta(q)?.field === name);
      const answer = (name: string) => byQuestion.get(field(name)?.id ?? "");
      const number = (name: string) => {
        const a = answer(name);
        const v = a?.value_number ?? a?.value_text;
        return v == null || String(v).trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v);
      };
      const string = (name: string) => answer(name)?.value_text?.trim() ?? "";
      const videoId = field("video")?.id;
      const clips: Clip[] = files.filter(f => f.question_id === videoId).map(f => ({ id: f.id, path: f.storage_path }));
      const ref = string("video");
      if (/^(set|lift):[0-9a-f-]{36}$/i.test(ref)) clips.push({ id: ref, ref });
      const lift: Lift = { id: item.id, title: view?.titles.get(item.id) ?? item.title, weight: number("weight"), unit: answer("weight")?.value_json?.unit ?? "", reps: number("reps"), rpe: number("rpe"), date: string("date"), notes: string("notes"), clips };
      // Historical warm-ups and archived rows with evidence must remain accessible.
      return lift.weight !== null || lift.reps !== null || lift.rpe !== null || lift.date || lift.notes || clips.length ? [lift] : [];
    });
    const kg = (l: Lift) => l.weight === null || !["kg","lb"].includes(l.unit) ? -Infinity : l.weight * (l.unit === "lb" ? 0.45359237 : 1);
    if (view) lifts.sort((a,b) => kg(b)-kg(a) || b.date.localeCompare(a.date));
    return { exercise: group.exercise, lifts };
  });
  return groups;
}

async function openClip(clip: Clip, clientId: string) {
  if (clip.path) return getFileSignedUrl(clip.path);
  const ref = clip.ref ?? "";
  const set = ref.startsWith("set:");
  if (!set && !ref.startsWith("lift:")) throw new Error("Video unavailable");
  const column = set ? "storage_path" : "video_storage_path";
  let query = db.from(set ? "pl_set_videos" : "lift_videos").select(column).eq("id", ref.split(":")[1]).eq("client_id", clientId);
  query = set ? query.is("deleted_at", null) : query.neq("status", "Archived");
  const { data, error } = await query.maybeSingle();
  if (error || !data?.[column]) throw new Error("Video unavailable");
  const result = await supabase.storage.from(set ? "message-attachments" : "lift-videos").createSignedUrl(data[column], 60 * 60);
  if (result.error || !result.data?.signedUrl) throw new Error("Could not open video");
  return result.data.signedUrl;
}

/** A lift's clips as media items: the set's numbers, date and notes ride on each as its caption. */
function liftMedia(lift: Lift, exercise: string, clientId: string): MediaItem[] {
  const set = setLine(lift.weight, lift.unit, lift.reps, lift.rpe);
  const lines = [lift.title, set, lift.date, lift.notes].filter(Boolean) as string[];
  return lift.clips.map((clip, i) => ({
    key: clip.id,
    kind: "video" as const,
    name: `${exercise} video ${i + 1}`,
    source: clip.path
      ? { bucket: "form-uploads", path: clip.path }
      : { cacheKey: `${clientId}:${clip.ref}`, resolve: () => openClip(clip, clientId) },
    caption: { title: exercise, lines },
  }));
}

export function PrepLiftReview({ form, submissionId, clientId }: { form: FormMeta; submissionId: string; clientId: string }) {
  const query = useQuery({
    queryKey: ["coach-prep-lift-review", form.id, submissionId, clientId],
    queryFn: async () => {
      const [questions, answers, files] = await Promise.all([
        db.from("nf_questions").select("*").eq("form_id", form.id).order("order_index"),
        listAnswers(submissionId), listFiles(submissionId),
      ]);
      if (questions.error) throw questions.error;
      return prepReviewGroups(form, questions.data ?? [], answers, files);
    },
    refetchOnMount: "always",
  });
  if (query.isPending) return <p className="text-sm text-muted-foreground">Loading submitted lifts and videos…</p>;
  if (query.isError) return <div className="space-y-2"><p role="alert" className="text-sm text-destructive">Could not load the lift review.</p><Button variant="outline" onClick={() => void query.refetch()}>Retry</Button></div>;
  const groups = query.data ?? [];
  const count = groups.reduce((n,g) => n+g.lifts.length,0);
  const videos = groups.reduce((n,g) => n+g.lifts.reduce((m,l) => m+l.clips.length,0),0);
  return <div className="space-y-4" data-coach-prep-review>
    <div className="rounded-xl border bg-card p-3">
      <div className="text-sm font-semibold">Prep at a glance</div>
      <div className="mt-2 grid grid-cols-3 gap-2 text-center">
        {[{value:count,label:"Sets shared"},{value:groups.filter(g=>g.lifts.length).length,label:"Lifts covered"},{value:videos,label:"Videos"}].map(m=><div key={m.label} className="rounded-lg bg-muted/40 p-2"><div className="text-xl font-semibold tabular-nums">{m.value}</div><div className="text-xs text-muted-foreground">{m.label}</div></div>)}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">Athlete-reported data. Review footage before judging execution or selecting attempts.</p>
    </div>
    {groups.map(group=><section key={group.exercise} className="space-y-2">
      <div className="flex items-center justify-between"><h3 className="text-base font-semibold">{group.exercise}</h3><span className="text-xs text-muted-foreground">{group.lifts.length} shared</span></div>
      {!group.lifts.length && <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">No sets shared yet.</p>}
      {group.lifts.map(lift=><article key={lift.id} className="space-y-3 rounded-xl border bg-card p-3">
        <div className="flex items-baseline justify-between gap-2">
          <div className="min-w-0"><p className="text-xs text-muted-foreground">{lift.title}{lift.date ? " · "+lift.date : ""}</p><p className="text-xl font-semibold tabular-nums">{lift.weight === null ? "Load not entered" : lift.weight+(lift.unit?" "+lift.unit:"")}{lift.reps !== null ? " × "+lift.reps : ""}</p></div>
          <div className="shrink-0 text-right"><p className="text-xs text-muted-foreground">Athlete RPE</p><p className="text-lg font-semibold tabular-nums">{lift.rpe ?? "—"}</p></div>
        </div>
        {lift.notes && <div className="rounded-lg bg-muted/40 p-2"><p className="text-xs font-medium text-muted-foreground">Athlete notes</p><p className="mt-1 whitespace-pre-wrap break-words text-sm">{lift.notes}</p></div>}
        {lift.clips.length ? <FormMediaStrip items={liftMedia(lift, group.exercise, clientId)} /> : <p className="flex items-center gap-2 text-xs text-muted-foreground"><Video className="h-4 w-4"/>No video attached</p>}
      </article>)}
    </section>)}
  </div>;
}

/**
 * The athlete's Final Prep Lift Review on their competition file: the response
 * itself (read where it lives, never copied), the newest one sent for this meet
 * or with no meet named, with every lift and its videos. Hidden when there's none.
 */
export function CompetitionPrepLifts({ clientId, competitionId }: { clientId: string; competitionId: string }) {
  const query = useQuery({
    queryKey: ["competition-prep-lifts", clientId, competitionId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await db
        .from("nf_submissions")
        .select("id, submitted_at, competition_id, form:form_id(id, title, description, settings)")
        .eq("client_id", clientId)
        .neq("status", "in_progress")
        .or(`competition_id.eq.${competitionId},competition_id.is.null`)
        .order("submitted_at", { ascending: false, nullsFirst: false })
        .limit(20);
      if (error) throw error;
      const rows = (data ?? []).filter((r: any) => r.form?.settings?.lift_request === true);
      // this meet's response first, else the newest with no meet named
      return rows.find((r: any) => r.competition_id === competitionId) ?? rows[0] ?? null;
    },
  });
  const row = query.data as { id: string; submitted_at: string | null; form: FormMeta } | null | undefined;
  if (!row) return null;
  const day = row.submitted_at ? new Date(row.submitted_at).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : null;
  return (
    <details className="rounded-2xl border border-border px-4 py-3" data-competition-prep-lifts open>
      <summary className="cursor-pointer text-[14px] font-medium">
        {row.form.title}{day ? <span className="font-normal text-muted-foreground"> · sent {day}</span> : null}
      </summary>
      <div className="mt-3">
        <PrepLiftReview form={row.form} submissionId={row.id} clientId={clientId} />
      </div>
    </details>
  );
}
