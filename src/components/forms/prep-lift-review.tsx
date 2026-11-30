import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Play, Video, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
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
  const result = await supabase.storage.from(set ? "message-attachments" : "lift-videos").createSignedUrl(data[column], 600);
  if (result.error || !result.data?.signedUrl) throw new Error("Could not open video");
  return result.data.signedUrl;
}

function PrepVideo({ clip, clientId, label }: { clip: Clip; clientId: string; label: string }) {
  const [playing, setPlaying] = useState(false);
  const query = useQuery({ queryKey: ["prep-review-video", clientId, clip.id, clip.path ?? clip.ref], queryFn: () => openClip(clip, clientId), enabled: playing, staleTime: 5 * 60_000, retry: 1 });
  if (playing && query.data && !query.isError) return <video className="max-h-[55vh] w-full rounded-lg bg-black" src={query.data} controls playsInline preload="metadata" aria-label={label} />;
  return <div className="space-y-1">
    <Button type="button" variant="outline" className="h-11 w-full justify-start" disabled={playing && query.isFetching} onClick={() => { if (playing) void query.refetch(); else setPlaying(true); }}>
      {playing && query.isFetching ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Play className="mr-2 h-4 w-4" />}
      {query.isError ? "Retry video" : "Watch lift video"}
    </Button>
    {query.isError && <p role="alert" className="text-xs text-destructive">Could not open this private video. Retry or check access.</p>}
  </div>;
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
        {lift.clips.length ? lift.clips.map((clip,i)=><PrepVideo key={clip.id} clip={clip} clientId={clientId} label={group.exercise+" "+lift.title+" video "+(i+1)} />) : <p className="flex items-center gap-2 text-xs text-muted-foreground"><Video className="h-4 w-4"/>No video attached</p>}
      </article>)}
    </section>)}
  </div>;
}
