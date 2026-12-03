import { useMemo, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, MessageSquarePlus, StickyNote } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { listFiles, type NfFile } from "@/lib/native-forms";
import { FormMediaStrip, formFileItems } from "@/components/forms/form-media";
import { answerChange, reviewBlocks, type AnswerDisplay, type DisplayQuestion } from "@/lib/form-answer-display";
import { formAnswerText, type FormAnswerRow } from "@/lib/form-answer-text";
import { queueComposerInsert } from "@/lib/composer-insert";
import { cn } from "@/lib/utils";

const db = supabase as any;

/** The review's note source on client_file_notes: the client's coach notes, tied to this response. */
/** The link key that ties a coach note to one response (client_file_notes.quick_note_id). */
export const formNoteSource = (submissionId: string) => `form_review:${submissionId}`;

/**
 * One response, laid out by what each answer is (form-answer-display.ts):
 * short facts in a compact grid, words as paragraphs, choices as chips, a
 * signature as who signed and when, files and videos playable in place. What
 * changed since their last response says what it was; an answer fixed after
 * sending says so, with the original (nf_answer_history keeps every change,
 * so the original is never lost).
 */
export function ResponseAnswers({
  submissionId,
  clientId,
  formTitle,
  personName,
  submittedAt,
  questions,
  answers,
  previous,
}: {
  submissionId: string;
  clientId: string;
  formTitle: string;
  personName: string;
  submittedAt: string | null;
  questions: DisplayQuestion[];
  answers: FormAnswerRow[];
  /** Their response before this one, to say what changed. */
  previous?: FormAnswerRow[] | null;
}) {
  const filesQ = useQuery({ queryKey: ["nf-files", submissionId], queryFn: () => listFiles(submissionId), staleTime: 60_000 });
  const files: NfFile[] = filesQ.data ?? [];
  const historyQ = useQuery({
    queryKey: ["nf-answer-history", submissionId],
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await db
        .from("nf_answer_history")
        .select("question_id, old_value, changed_at")
        .eq("submission_id", submissionId)
        .order("changed_at", { ascending: true })
        .limit(500);
      if (error) throw error;
      return (data ?? []) as Array<{ question_id: string; old_value: any; changed_at: string }>;
    },
  });
  // the first value each answer had when it was sent: its original
  const original = useMemo(() => {
    const m = new Map<string, { text: string; at: string }>();
    for (const h of historyQ.data ?? []) {
      if (m.has(h.question_id) || !h.old_value) continue;
      const text = formAnswerText({ question_id: h.question_id, value_text: h.old_value.text, value_number: h.old_value.number, value_json: h.old_value.json }).trim();
      m.set(h.question_id, { text: text || "(empty)", at: h.changed_at });
    }
    return m;
  }, [historyQ.data]);

  const filesBy = useMemo(() => {
    const m = new Map<string, NfFile[]>();
    for (const f of files) m.set(f.question_id, [...(m.get(f.question_id) ?? []), f]);
    return m;
  }, [files]);
  const blocks = useMemo(() => reviewBlocks(questions, answers, (id) => (filesBy.get(id)?.length ?? 0) > 0), [questions, answers, filesBy]);
  const prevBy = useMemo(() => new Map((previous ?? []).map((a) => [a.question_id, a])), [previous]);
  const labelOf = (id: string) => questions.find((q) => q.id === id)?.label ?? "Upload";
  const day = submittedAt ? new Date(submittedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : null;

  const note = (qid: string, a: FormAnswerRow | null) => {
    const ch = previous ? answerChange(a, prevBy.get(qid)) : null;
    const orig = original.get(qid);
    if (!ch && !orig) return null;
    return (
      <span className="mt-0.5 block text-[12px] leading-snug text-muted-foreground" data-answer-change>
        {orig ? <>Edited after sending · originally “{orig.text.length > 80 ? `${orig.text.slice(0, 79)}…` : orig.text}”</> : <>Changed · was “{ch!.was}”</>}
      </span>
    );
  };

  if (!blocks.length && !filesQ.isPending) return <p className="text-[15px] text-muted-foreground">No answers were filled in.</p>;

  return (
    <div className="space-y-3" data-individual-answers>
      {blocks.map((b, i) => {
        if (b.kind === "heading") {
          return <h4 key={b.id} className="px-0.5 pt-1 text-[13px] font-semibold text-muted-foreground">{b.label}</h4>;
        }
        if (b.kind === "facts") {
          return (
            <dl key={`f${i}`} className="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl bg-muted/40 px-3.5 py-3 sm:grid-cols-3" data-answer-facts>
              {b.items.map(({ q, d, a }) => (
                <div key={q.id} className="min-w-0">
                  <dt className="text-[12px] leading-snug text-muted-foreground">{q.label}</dt>
                  <dd className="mt-0.5 break-words text-[15px] font-semibold leading-snug tabular-nums">
                    {d.kind === "scale" ? <>{d.value}<span className="font-normal text-muted-foreground"> / {d.max}</span></> : (d as { text: string }).text}
                  </dd>
                  {note(q.id, a)}
                </div>
              ))}
            </dl>
          );
        }
        const { q, d, a } = b;
        return (
          <div key={q.id} className="px-0.5" data-answer-kind={d.kind}>
            <p className="text-[13px] leading-snug text-muted-foreground">{q.label}</p>
            <div className="mt-1"><AnswerBody d={d} files={filesBy.get(q.id) ?? []} label={q.label} personName={personName} day={day} /></div>
            {d.kind !== "media" && note(q.id, a)}
          </div>
        );
      })}
      {filesQ.isPending && <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading attachments…</p>}
      {/* files on questions no longer in the form still show, never lost */}
      <OrphanFiles files={files} known={new Set(questions.map((q) => q.id))} labelOf={labelOf} personName={personName} day={day} />
      <ReviewNotes submissionId={submissionId} clientId={clientId} formTitle={formTitle} day={day} />
    </div>
  );

}

/** One answer by its kind (module level, so a video playing in it never remounts when the notes refresh). */
function AnswerBody({ d, files: qFiles, label, personName: who, day: when }: { d: AnswerDisplay; files: NfFile[]; label: string; personName: string; day: string | null }) {
  if (d.kind === "media") {
    return <FormMediaStrip items={formFileItems(qFiles, () => label, () => [who, when].filter(Boolean) as string[])} />;
  }
  if (d.kind === "chips") {
    return (
      <div className="flex flex-wrap gap-1.5">
        {d.items.map((t) => <span key={t} className="rounded-full bg-muted px-2.5 py-1 text-[14px]">{t}</span>)}
      </div>
    );
  }
  if (d.kind === "signature") {
    return (
      <div className="space-y-1">
        {d.image && <img src={d.image} alt={`Signature of ${d.name}`} className="h-16 max-w-[240px] rounded-md bg-white object-contain p-1" />}
        <p className="text-[15px] font-semibold">{d.name}</p>
        {d.at && <p className="text-[12px] text-muted-foreground">Signed {new Date(d.at).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</p>}
      </div>
    );
  }
  if (d.kind === "sets") {
    return (
      <table className="w-full text-left text-[14px] tabular-nums">
        <thead className="text-[12px] text-muted-foreground"><tr><th className="py-1 font-normal">Set</th><th className="py-1 font-normal">Weight</th><th className="py-1 font-normal">Reps</th><th className="py-1 font-normal">RPE</th></tr></thead>
        <tbody>{d.rows.map((r, i) => <tr key={i} className="border-t border-border"><td className="py-1.5">{r.label}</td><td className="py-1.5 font-semibold">{r.weight || "—"}</td><td className="py-1.5">{r.reps || "—"}</td><td className="py-1.5">{r.rpe || "—"}</td></tr>)}</tbody>
      </table>
    );
  }
  if (d.kind === "text") return <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">{d.text}</p>;
  if (d.kind === "scale") return <p className="text-[15px] font-semibold">{d.value} / {d.max}</p>;
  return <p className="text-[15px]">{d.text}</p>;
}

function OrphanFiles({ files, known, labelOf, personName, day }: { files: NfFile[]; known: Set<string>; labelOf: (id: string) => string; personName: string; day: string | null }) {
  const extra = files.filter((f) => !known.has(f.question_id));
  if (!extra.length) return null;
  return (
    <div className="px-0.5">
      <p className="text-[13px] text-muted-foreground">Other attachments</p>
      <FormMediaStrip className="mt-1" items={formFileItems(extra, labelOf, () => [personName, day].filter(Boolean) as string[])} />
    </div>
  );
}

/**
 * The coach's notes on this response: separate from what the client sent (their
 * answers are never changed by a note), kept with the client's coach notes
 * (client_file_notes, source 'client_file', so they show on the client's profile
 * too) and tied to the response by its link key (`quick_note_id` =
 * `form_review:<submission>`; client_file_notes.source only allows 'client_file'
 * and 'quick_note', and the key is unique per author, so each staff member keeps
 * one note per response that they edit).
 */
function ReviewNotes({ submissionId, clientId, formTitle, day }: { submissionId: string; clientId: string; formTitle: string; day: string | null }) {
  const qc = useQueryClient();
  const link = formNoteSource(submissionId);
  const key = ["form-review-notes", submissionId];
  const { data } = useQuery({
    queryKey: key,
    staleTime: 30_000,
    queryFn: async () => {
      const [{ data: rows, error }, { data: auth }] = await Promise.all([
        db
          .from("client_file_notes")
          .select("id, body, author_id, created_at, updated_at")
          .eq("client_id", clientId)
          .eq("quick_note_id", link)
          .is("archived_at", null)
          .order("created_at", { ascending: true }),
        supabase.auth.getUser(),
      ]);
      if (error) throw error;
      return { rows: (rows ?? []) as Array<{ id: string; body: string; author_id: string; created_at: string; updated_at: string }>, me: auth.user?.id ?? null };
    },
  });
  const notes = data?.rows ?? [];
  const mine = notes.find((n) => n.author_id === data?.me) ?? null;
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const start = () => { setText(mine?.body ?? ""); setOpen(true); };
  const save = async () => {
    if (!text.trim() || saving) return;
    setSaving(true);
    try {
      if (mine) {
        const { data: done, error } = await db.from("client_file_notes").update({ body: text.trim() }).eq("id", mine.id).select("id");
        if (error) throw error;
        if (!done?.length) throw new Error("Couldn't save the note");
      } else {
        const { data: auth } = await supabase.auth.getUser();
        const { error } = await db.from("client_file_notes").insert({
          client_id: clientId,
          author_id: auth.user?.id,
          title: `${formTitle}${day ? ` · ${day}` : ""}`.slice(0, 200),
          body: text.trim(),
          source: "client_file",
          quick_note_id: link,
        });
        if (error) throw error;
      }
      setText("");
      setOpen(false);
      void qc.invalidateQueries({ queryKey: key });
      void qc.invalidateQueries({ queryKey: ["client-file-notes", clientId] });
      toast.success("Note saved");
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save the note");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="border-t border-border pt-3" data-review-notes>
      {notes.map((n) => (n.id === mine?.id && open ? null : (
        <div key={n.id} className="mb-2 rounded-lg bg-warning/10 px-3 py-2">
          <p className="whitespace-pre-wrap break-words text-[14px] leading-snug">{n.body}</p>
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            {n.id === mine?.id ? "Your note" : "Team note"} · {new Date(n.updated_at ?? n.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
          </p>
        </div>
      )))}
      {open ? (
        <div className="space-y-2">
          <Textarea autoFocus value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder="Only you and your team see this. Their answers stay as they sent them." className="text-[16px]" />
          <div className="flex gap-2">
            <Button size="sm" className="h-10" onClick={save} loading={saving} disabled={!text.trim()}>Save note</Button>
            <Button size="sm" variant="ghost" className="h-10" onClick={() => { setOpen(false); setText(""); }}>Cancel</Button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={start} className="inline-flex min-h-[40px] items-center gap-1.5 text-[14px] font-medium text-muted-foreground hover:text-foreground" data-add-review-note>
          <StickyNote className="h-4 w-4" /> {mine ? "Edit your note" : "Add a private note"}
        </button>
      )}
    </div>
  );
}

/** "Ask for more": their chat, with a follow-up started in the box (the coach finishes and sends it). */
export function RequestMoreButton({ clientId, formTitle, className, onLeave }: { clientId: string; formTitle: string; className?: string; onLeave?: () => void }) {
  const navigate = useNavigate();
  return (
    <Button
      size="sm"
      variant="outline"
      className={cn("h-10", className)}
      onClick={() => {
        queueComposerInsert(clientId, `Quick follow-up on your ${formTitle}: `);
        onLeave?.();
        void navigate({ to: "/admin/messages", search: { client: clientId } as any });
      }}
      data-request-more
    >
      <MessageSquarePlus className="mr-1.5 h-4 w-4" /> Ask for more
    </Button>
  );
}

/** Where this response belongs on the client's file: one tap to the records it's about. */
export function RelatedRecords({ clientId, formType, title, competitionId, onLeave }: { clientId: string; formType: string | null; title: string; competitionId?: string | null; onLeave?: () => void }) {
  const t = `${formType ?? ""} ${title}`.toLowerCase();
  const links: Array<{ label: string; tab: string; extra?: Record<string, string> }> = [];
  if (/meet|competition|lift_request|prep|attempt|strategy/.test(t)) links.push({ label: "Competition", tab: "competition", extra: competitionId ? { competition: competitionId } : undefined });
  if (/nutrition|meal|food|diet/.test(t)) links.push({ label: "Nutrition", tab: "nutrition" });
  if (/check|training|program|technique|workout|availability|lift/.test(t)) links.push({ label: "Training", tab: "training" });
  if (/progress|photo|bodyweight/.test(t)) links.push({ label: "Progress", tab: "metrics" });
  links.push({ label: "Notes", tab: "notes" });
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-related-records>
      {links.map((l) => (
        <Link
          key={l.tab}
          to="/admin/clients/$id"
          params={{ id: clientId }}
          search={{ tab: l.tab, ...(l.extra ?? {}) } as any}
          onClick={() => onLeave?.()}
          className="inline-flex h-8 items-center rounded-full bg-muted px-3 text-[13px] font-medium hover:bg-muted/70"
        >
          {l.label}
        </Link>
      ))}
    </div>
  );
}
