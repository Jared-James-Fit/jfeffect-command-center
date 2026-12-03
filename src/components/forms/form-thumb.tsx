import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";

export type ThumbQuestion = { label: string; question_type: string; options?: unknown };

/** How many questions a card's preview draws. */
export const THUMB_QUESTIONS = 4;

/**
 * The first questions of every form in one read (150 forms a request), for the
 * grid's previews. Only what a preview draws: never answers.
 */
export function useFormThumbs(formIds: string[], enabled: boolean) {
  const ids = [...formIds].sort();
  return useQuery({
    queryKey: ["nf-form-thumbs", ids],
    enabled: enabled && ids.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const out = new Map<string, ThumbQuestion[]>();
      for (let i = 0; i < ids.length; i += 150) {
        const chunk = ids.slice(i, i + 150);
        const { data, error } = await (supabase as any)
          .from("nf_questions")
          .select("form_id, label, question_type, options, order_index")
          .in("form_id", chunk)
          .is("archived_at", null)
          .order("order_index", { ascending: true })
          .limit(5000);
        if (error) throw error;
        for (const q of (data ?? []) as Array<ThumbQuestion & { form_id: string }>) {
          const list = out.get(q.form_id) ?? [];
          if (list.length < THUMB_QUESTIONS) list.push({ label: q.label, question_type: q.question_type, options: q.options });
          out.set(q.form_id, list);
        }
      }
      return out;
    },
  });
}

/**
 * A small drawing of the form itself (Google Forms' preview): its title bar and
 * its first questions as they'd look, a choice as its first options, a text
 * question as a line, a file as an upload box. Purely visual (aria-hidden).
 */
export function FormThumb({ title, questions, external = false, className }: { title: string; questions?: ThumbQuestion[]; external?: boolean; className?: string }) {
  return (
    <div className={cn("relative h-[132px] overflow-hidden bg-muted/60 px-3 pt-3", className)} aria-hidden data-form-thumb>
      <div className="mx-auto h-full max-w-[240px] rounded-t-lg border border-b-0 border-border bg-background px-2.5 pt-2 shadow-none">
        <div className="mb-1.5 h-1 w-full rounded-full bg-primary/70" />
        <p className="truncate text-[10px] font-semibold leading-tight">{title}</p>
        {external ? (
          <div className="mt-3 flex items-center gap-1 text-[9px] text-muted-foreground"><ExternalLink className="h-3 w-3" /> Opens an external form</div>
        ) : !questions ? (
          <div className="mt-2 space-y-2">
            {[0, 1, 2].map((i) => <div key={i} className="h-3 rounded bg-muted" />)}
          </div>
        ) : questions.length === 0 ? (
          <p className="mt-3 text-[9px] text-muted-foreground">No questions yet</p>
        ) : (
          <div className="mt-1.5 space-y-1.5">
            {questions.map((q, i) => <ThumbQuestionLine key={i} q={q} />)}
          </div>
        )}
      </div>
    </div>
  );
}

function ThumbQuestionLine({ q }: { q: ThumbQuestion }) {
  const opts = Array.isArray(q.options) ? (q.options as unknown[]).map(String).slice(0, 2) : [];
  const t = q.question_type;
  return (
    <div className="min-w-0">
      <p className={cn("truncate text-[8.5px] leading-tight", t === "info" ? "font-semibold" : "text-muted-foreground")}>{q.label}</p>
      {t === "info" ? null : (t === "single_choice" || t === "multi_choice" || t === "dropdown") && opts.length ? (
        <div className="mt-0.5 flex gap-1">
          {opts.map((o) => <span key={o} className="truncate rounded-full border border-border px-1.5 text-[7.5px] leading-[12px]">{o}</span>)}
        </div>
      ) : t === "file" || t === "video" || t === "image" ? (
        <div className="mt-0.5 h-3 w-14 rounded border border-dashed border-border" />
      ) : t === "rating" || t === "slider" ? (
        <div className="mt-0.5 flex gap-0.5">{Array.from({ length: 6 }, (_, i) => <span key={i} className="h-2 w-2 rounded-sm border border-border" />)}</div>
      ) : t === "long_text" ? (
        <div className="mt-0.5 h-3 rounded border border-border" />
      ) : (
        <div className="mt-0.5 h-px w-3/4 bg-border" />
      )}
    </div>
  );
}
