import { useCompetitionForms } from "./athlete-competition-forms";
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Ellipsis, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FormThumb, useFormThumbs } from "@/components/forms/form-thumb";
import { FormResponsesSheet } from "@/components/forms/form-responses";
import { FormPickerSheet } from "@/components/forms/form-picker-sheet";
import { invalidateCompetitionForms } from "@/components/forms/attempt-confirmation";
import { NativeFormPreviewDialog } from "@/components/forms/native-form-preview";
import { FormEditorDialog } from "@/route-pages/_authenticated/admin/native-forms";
import { getForm, listQuestions, type NfForm, type NfQuestion } from "@/lib/native-forms";
import { useLibraryForms } from "@/lib/form-library.queries";
import { COMPETITION_FORM_ID } from "@/lib/competition-plan";
import { MEET_CHECKLIST_FORM_ID } from "@/lib/meet-checklist";
import { readGameplan } from "@/lib/competition/gameplan";
import { ATTEMPT_CONFIRMATION_FORM } from "@/lib/competition/attempt-confirmation";
import { FINAL_MEET_PREP_FORM } from "@/lib/competition/final-meet-prep";
import type { competitionFormsFn } from "@/lib/competition/workspace-forms.functions";
import type { PrepRead } from "@/lib/competition/prep.server";

const statusLabel: Record<string, string> = {
  needs_review: "Needs review", ready: "Ready to send", in_progress: "In progress",
  awaiting: "Awaiting response", completed: "Completed", reviewed: "Reviewed",
};
const priority = ["needs_review", "ready", "in_progress", "awaiting", "completed", "reviewed"];
type FormItem = Awaited<ReturnType<typeof competitionFormsFn>>[number];
type Mode = "gameplan" | "preparation" | "forms";


export function CompetitionForms({ prep, mode, readOnly }: { prep: PrepRead; mode: Mode; readOnly: boolean }) {
  const qc = useQueryClient();
  const comp = prep.competition;
  const q = useCompetitionForms(comp.id);
  const { data: library } = useLibraryForms(!readOnly);
  const [picker, setPicker] = useState<{ formId?: string } | null>(null);
  const [response, setResponse] = useState<FormItem | null>(null);
  const [preview, setPreview] = useState<{ form: NfForm; questions: NfQuestion[] } | null>(null);
  const [edit, setEdit] = useState<NfForm | null>(null);
  const current = q.data ?? [];
  const currentIds = new Set(current.map(row => row.id));
  const days = Math.round((Date.parse(comp.meet_date) - Date.parse(prep.today)) / 86400000);
  const gameplan = prep.plans.draft ?? prep.plans.approved;
  const recommendations = new Set<string>();
  if (!readOnly && days >= 0 && (comp.sport ?? "powerlifting") === "powerlifting") {
    if (!prep.infoComplete && !prep.handling && days > 14) recommendations.add(COMPETITION_FORM_ID);
    if (days <= 14 && !prep.infoComplete) recommendations.add(FINAL_MEET_PREP_FORM);
    if (days <= 7 && !current.some(row => row.id === MEET_CHECKLIST_FORM_ID && row.submittedAt)) recommendations.add(MEET_CHECKLIST_FORM_ID);
    if (days <= 21 && gameplan && Object.values(readGameplan(gameplan.plan).attempts).some(line => line?.opener)) recommendations.add(ATTEMPT_CONFIRMATION_FORM);
  }
  const ready = (library ?? []).filter(form => recommendations.has(form.id) && !currentIds.has(form.id) && !form.archived)
    .map(form => ({ id: form.id, title: form.title, status: "ready", submissionId: null, sentAt: null,
      submittedAt: null, reviewedAt: null, allowUpdates: false }));
  const rows = [...current, ...ready].filter(row => mode === "forms" ||
    (mode === "gameplan" ? row.id === ATTEMPT_CONFIRMATION_FORM : row.id !== ATTEMPT_CONFIRMATION_FORM) &&
    ["needs_review", "ready", "in_progress", "awaiting"].includes(row.status))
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
  if (mode !== "forms" && !rows.length) return null;
  if (mode === "forms" && q.isError) return <p className="text-sm text-muted-foreground">Couldn’t load competition forms. <button className="underline" onClick={() => void q.refetch()}>Try again</button></p>;
  return <section className={mode === "forms" ? "space-y-3" : "space-y-1"} aria-label="Competition forms">
    {mode === "forms" && !readOnly ? <div className="flex justify-end">
      <Button size="sm" variant="outline" onClick={() => setPicker({})} disabled={!prep.client.hasLogin}><Plus className="h-4 w-4" /> Add Form</Button>
    </div> : null}
    {mode === "forms" && !rows.length ? <p className="text-sm text-muted-foreground">{q.isPending ? "Loading forms…" : "No forms for this competition yet."}</p> : null}
    <div className={mode === "forms" ? "grid gap-3 sm:grid-cols-2 xl:grid-cols-3" : "space-y-1"}>
      {rows.map(row => <article key={row.id} className={mode === "forms" ? "overflow-hidden rounded-xl border bg-card" : "border-b py-2"}>
        {mode === "forms" ? <FormThumb title={row.title} questions={thumbs?.get(row.id)} className="h-[80px]" /> : null}
        <div className={mode === "forms" ? "flex items-center gap-2 p-3" : "flex items-center gap-2"}>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold leading-tight">{row.title}</h3>
            <p className="mt-0.5 text-xs text-muted-foreground">{statusLabel[row.status]}{row.submittedAt ? " · 1 response" : ""}</p>
          </div>
          {row.status === "ready" ? <Button size="sm" variant="outline" disabled={!prep.client.hasLogin} onClick={() => setPicker({ formId: row.id })}>Send</Button>
            : row.submissionId && row.submittedAt ? <Button size="sm" variant="outline" onClick={() => setResponse(row)}>{row.status === "needs_review" ? "Review" : "Response"}</Button>
              : mode !== "forms" ? <Button size="sm" variant="ghost" onClick={() => void view(row.id)}>Preview</Button> : null}
          {mode === "forms" ? <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" aria-label={`Actions for ${row.title}`}><Ellipsis className="h-4 w-4" /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => void view(row.id)}>Preview form</DropdownMenuItem>
              {!readOnly && row.id !== ATTEMPT_CONFIRMATION_FORM ? <DropdownMenuItem onSelect={() => void view(row.id, true)}>Edit template</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu> : null}
        </div>
      </article>)}
    </div>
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
