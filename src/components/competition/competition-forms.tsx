import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useMutation } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { FormConnectionIndicator } from "@/components/forms/form-connection-indicator";
import { formConnections } from "@/lib/form-connections";
import { sendNativeFormFn } from "@/lib/native-forms.functions";
import { chatSearch } from "@/lib/submission-message";
import type { useCompetitionForms } from "./athlete-competition-forms";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FormThumb, useFormThumbs } from "@/components/forms/form-thumb";
import { FormResponsesSheet } from "@/components/forms/form-responses";
import { FormPickerSheet } from "@/components/forms/form-picker-sheet";
import { AttemptConfirmation, invalidateCompetitionForms } from "@/components/forms/attempt-confirmation";
import { NativeFormPreviewDialog } from "@/components/forms/native-form-preview";
import { FormEditorDialog } from "@/route-pages/_authenticated/admin/native-forms";
import { getForm, listQuestions, type NfForm, type NfQuestion } from "@/lib/native-forms";
import { useLibraryForms } from "@/lib/form-library.queries";
import { COMPETITION_FORM_ID } from "@/lib/competition-plan";
import { MEET_CHECKLIST_FORM_ID } from "@/lib/meet-checklist";
import { ATTEMPT_CONFIRMATION_FORM } from "@/lib/competition/attempt-confirmation";
import { remindMeetReviewFn, type competitionFormsFn } from "@/lib/competition/workspace-forms.functions";
import type { PrepRead } from "@/lib/competition/prep.server";

const statusLabel: Record<string, string> = {
  needs_review: "Needs review", ready: "Ready to send", in_progress: "In progress",
  awaiting: "Awaiting response", completed: "Completed", reviewed: "Reviewed",
};
const priority = ["needs_review", "ready", "in_progress", "awaiting", "completed", "reviewed"];
const sentTime = (value: string | null) => value ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : null;
type FormItem = Awaited<ReturnType<typeof competitionFormsFn>>[number];
type Mode = "gameplan" | "preparation" | "forms";


export function CompetitionForms({ prep, mode, readOnly, query: q }: {
  prep: PrepRead; mode: Mode; readOnly: boolean; query: ReturnType<typeof useCompetitionForms>;
}) {
  const qc = useQueryClient();
  const comp = prep.competition;
  const send = useServerFn(sendNativeFormFn);
  const remind = useServerFn(remindMeetReviewFn);
  const reminder = useMutation({
    mutationFn: () => remind({ data: { competitionId: comp.id } }),
    onSuccess: result => toast.success(result.sent ? "Review reminder sent in Messenger" : "This review was sent or reminded within the last day"),
    onError: error => toast.error(error.message),
  });
  const [previewReview, setPreviewReview] = useState(false);
  const [reviewNote, setReviewNote] = useState("");
  const request = useMutation({
    mutationFn: () => send({ data: { formId: ATTEMPT_CONFIRMATION_FORM, clientIds: [comp.client_id],
      competitionId: comp.id, competitionChatNote: reviewNote.trim() || `Please review your preparation and strategy for ${comp.name}.` } }),
    onSuccess: result => {
      setPreviewReview(false);
      invalidateCompetitionForms(qc);
      void qc.invalidateQueries({ queryKey: ["competition-workspace", comp.client_id] });
      void qc.invalidateQueries({ queryKey: ["messages", comp.client_id] });
      toast.success(result.count ? "Meet Prep Review sent" : "Meet Prep Review already sent");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const { data: library } = useLibraryForms(!readOnly && q.isSuccess);
  const [picker, setPicker] = useState<{ formId?: string } | null>(null);
  const [response, setResponse] = useState<FormItem | null>(null);
  const [preview, setPreview] = useState<{ form: NfForm; questions: NfQuestion[] } | null>(null);
  const [edit, setEdit] = useState<NfForm | null>(null);
  const current = q.data ?? [];
  const currentIds = new Set(current.map(row => row.id));
  const days = Math.round((Date.parse(comp.meet_date) - Date.parse(prep.today)) / 86400000);
  const review = current.find(row => row.id === ATTEMPT_CONFIRMATION_FORM);
  const recommendations = new Set<string>();
  if (!readOnly && days >= 0 && (comp.sport ?? "powerlifting") === "powerlifting") {
    if (!prep.infoComplete && !prep.handling && days > 14) recommendations.add(COMPETITION_FORM_ID);
    if (days <= 7 && !review && !current.some(row => row.id === MEET_CHECKLIST_FORM_ID && row.submittedAt)) recommendations.add(MEET_CHECKLIST_FORM_ID);
    if (mode !== "preparation") recommendations.add(ATTEMPT_CONFIRMATION_FORM);
  }
  const ready = (library ?? []).filter(form => recommendations.has(form.id) && !currentIds.has(form.id) && !form.archived)
    .map(form => ({ id: form.id, title: form.title, messageId: null, settings: form.settings ?? null, formType: form.form_type ?? null, status: "ready", submissionId: null, sentAt: null,
      submittedAt: null, reviewedAt: null, allowUpdates: false, canOpen: false }));
  const rows = [...current, ...ready].filter(row => mode === "forms" ||
    (mode === "gameplan" ? row.id === ATTEMPT_CONFIRMATION_FORM : row.id !== ATTEMPT_CONFIRMATION_FORM) &&
    (["needs_review", "ready", "in_progress", "awaiting"].includes(row.status) || mode === "gameplan" && row.status === "reviewed"))
    .sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status) || a.title.localeCompare(b.title));
  const { data: thumbs } = useFormThumbs(rows.map(row => row.id), mode === "forms");
  const view = async (id: string, editing = false) => {
    try {
      const form = await getForm(id);
      if (!form) throw new Error("This form is not available in your library.");
      if (editing) setEdit(form);
      else setPreview({ form, questions: await listQuestions(id) });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't open the form");
    }
  };
  if (mode === "forms" && q.isError) return <p className="text-sm text-muted-foreground">Couldn’t load competition forms. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>;
  if (mode !== "forms" && !rows.length) return null;
  return <section className={mode === "forms" ? "space-y-3" : "space-y-1"} aria-label="Competition forms">
    {mode === "forms" && !readOnly ? <div className="flex justify-end">
      <Button size="sm" variant="outline" onClick={() => setPicker({})} disabled={!prep.client.hasLogin || !q.isSuccess}><Plus className="h-4 w-4" /> Choose form to send</Button>
    </div> : null}
    {mode === "forms" && !rows.length ? <p className="text-sm text-muted-foreground">{q.isPending ? "Loading forms…" : "No forms for this competition yet."}</p> : null}
    <div className={mode === "forms" ? "grid gap-3 sm:grid-cols-2 xl:grid-cols-3" : "space-y-1"}>
      {rows.map(row => <article key={row.id} className={mode === "forms" ? "overflow-hidden rounded-xl border bg-card" : "border-b py-2"}>
        {mode === "forms" ? <FormThumb title={row.title} questions={thumbs?.get(row.id)} className="h-[80px]" /> : null}
        <div className={mode === "forms" ? "flex items-center gap-2 p-3" : "flex items-center gap-2"}>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold leading-tight">{row.title}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">{row.id === ATTEMPT_CONFIRMATION_FORM && row.status === "awaiting" ? "Awaiting athlete" : row.id === ATTEMPT_CONFIRMATION_FORM && row.status === "reviewed" ? "Athlete reviewed" : statusLabel[row.status]}</p>
            {mode === "forms" ? <FormConnectionIndicator info={formConnections({
              id: row.id, form_type: row.formType, active: true, settings: row.settings,
            }, { competition: true, verified: true })} location={`/admin/clients/${comp.client_id}?tab=competition&section=forms&competition=${comp.id}`} /> : null}
            {(row.reviewedAt || row.submittedAt || row.sentAt) ?
              <p className="text-xs text-muted-foreground">
                {[row.sentAt && `Sent ${sentTime(row.sentAt)}`, row.submittedAt && `Submitted ${sentTime(row.submittedAt)}`, row.reviewedAt && `Reviewed ${sentTime(row.reviewedAt)}`].filter(Boolean).join(" · ")}
              </p> : null}
          </div>
          {row.status === "ready" ? <Button size="sm" variant="outline" disabled={!prep.client.hasLogin} onClick={() => row.id === ATTEMPT_CONFIRMATION_FORM ? request.mutate() : setPicker({ formId: row.id })}
            loading={row.id === ATTEMPT_CONFIRMATION_FORM && request.isPending}>{row.id === ATTEMPT_CONFIRMATION_FORM ? "Send athlete review" : row.id === MEET_CHECKLIST_FORM_ID ? "Send prep checklist" : "Prepare to send"}</Button>
            : row.submissionId && row.submittedAt ? <Button size="sm" variant="outline" onClick={() => setResponse(row)}>{row.status === "needs_review" ? row.id === ATTEMPT_CONFIRMATION_FORM ? "Review requested changes" : "Review response" : "View response"}</Button>
              : row.sentAt || row.messageId ? <Button size="sm" variant="ghost" asChild><Link to="/admin/messages" search={chatSearch(comp.client_id, row.messageId) as any}>View in chat</Link></Button> : null}
          {mode === "gameplan" && row.status === "ready" && row.id === ATTEMPT_CONFIRMATION_FORM ?
            <Button size="sm" variant="ghost" onClick={() => setPreviewReview(true)}>Preview</Button> : null}
          {mode === "forms" ? <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" aria-label={`Actions for ${row.title}`}><Ellipsis className="h-4 w-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {row.id !== ATTEMPT_CONFIRMATION_FORM || row.status === "ready" ?
                <DropdownMenuItem onSelect={() => row.id === ATTEMPT_CONFIRMATION_FORM ? setPreviewReview(true) : void view(row.id)}>Preview form</DropdownMenuItem> : null}
              {(row.sentAt || row.messageId) && row.submittedAt ? <DropdownMenuItem asChild>
                <Link to="/admin/messages" search={chatSearch(comp.client_id, row.messageId) as any}>View in chat</Link>
              </DropdownMenuItem> : null}
              {!readOnly && prep.client.hasLogin && row.id === ATTEMPT_CONFIRMATION_FORM && ["awaiting", "in_progress"].includes(row.status)
                ? <DropdownMenuItem disabled={reminder.isPending} onSelect={() => reminder.mutate()}>Send review reminder</DropdownMenuItem> : null}
              {!readOnly && row.id !== ATTEMPT_CONFIRMATION_FORM ? <DropdownMenuItem onSelect={() => void view(row.id, true)}>Edit template</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu> : null}
        </div>
      </article>)}
    </div>
    {previewReview ? <Dialog open onOpenChange={open => { if (!open) setPreviewReview(false); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>Preview athlete review</DialogTitle>
        <AttemptConfirmation competitionId={comp.id} preview />
        <Textarea maxLength={600} aria-label="Message to athlete" placeholder="Optional note to the athlete" value={reviewNote}
          onChange={event => setReviewNote(event.target.value)} />
        <Button loading={request.isPending} disabled={!prep.client.hasLogin} onClick={() => request.mutate()}>Send athlete review</Button>
      </DialogContent>
    </Dialog> : null}
    {picker && !readOnly ? <FormPickerSheet open onOpenChange={open => { if (!open) setPicker(null); }}
      clientIds={[comp.client_id]} clientName={prep.client.first} fixedCompetition={comp}
      excludedForms={[...currentIds]} initialFormId={picker.formId}
      onCompetitionSent={() => {
        invalidateCompetitionForms(qc);
        void qc.invalidateQueries({ queryKey: ["competition-workspace", comp.client_id] });
        void qc.invalidateQueries({ queryKey: ["messages", comp.client_id] });
      }} /> : null}
    {response ? <FormResponsesSheet formId={response.id} title={response.title} submissionId={response.submissionId}
      clientId={comp.client_id} competitionId={comp.id} readOnly={readOnly} open onOpenChange={open => { if (!open) setResponse(null); }} /> : null}
    {preview ? <NativeFormPreviewDialog form={preview.form} questions={preview.questions} open onClose={() => setPreview(null)} /> : null}
    {edit ? <FormEditorDialog form={edit} open onClose={() => setEdit(null)} /> : null}
  </section>;
}
