import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Check, Clock, ExternalLink, Eye, Loader2, Search } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeFormPreviewDialog } from "@/components/forms/native-form-preview";
import { FormThumb, useFormThumbs } from "@/components/forms/form-thumb";
import { useLibraryForms } from "@/lib/form-library.queries";
import { isSetupSystemForm } from "@/lib/form-library";
import { duplicateForm, getForm, upsertForm, type NfForm, type NfQuestion } from "@/lib/native-forms";
import {
  GALLERY_CATEGORIES,
  LIBRARY_CATEGORY,
  existingFor,
  galleryGroups,
  templateQuestionRows,
  type FormTemplate,
  type GalleryCategory,
} from "@/lib/form-templates";
import { cn } from "@/lib/utils";

const db = supabase as any;

/** Makes a template the coach's own draft (or a copy of the live form it already is) and returns it. */
async function makeFromTemplate(t: FormTemplate, live: NfForm | null): Promise<NfForm> {
  let id: string;
  if (live) {
    // reuse what JF Effect already runs: a copy of the real form, never a second version
    id = await duplicateForm(live.id);
    await upsertForm({ id, title: t.title });
  } else {
    id = await upsertForm({
      title: t.title,
      description: t.description,
      category: LIBRARY_CATEGORY[t.category],
      form_type: "check_in",
      recurrence: "none",
      active: false,
      kind: "native",
      open_style: "embed",
      visibility: "selected",
      allow_updates: !!t.allowUpdates,
      settings: { template_key: t.key },
    } as any);
    const rows = templateQuestionRows(t, () => crypto.randomUUID());
    if (rows.length) {
      const { error } = await db.from("nf_questions").insert(rows.map((r) => ({ ...r, form_id: id })));
      if (error) {
        await db.from("nf_forms").delete().eq("id", id);
        throw error;
      }
    }
  }
  const form = await getForm(id);
  if (!form) throw new Error("The form was made but couldn't be opened. Find it in your library.");
  return form;
}

/** A template's questions as preview questions (the real renderer draws them). */
function previewOf(t: FormTemplate): { form: NfForm; questions: NfQuestion[] } {
  const rows = templateQuestionRows(t, () => crypto.randomUUID());
  const form = {
    id: `template-${t.key}`,
    title: t.title,
    description: t.description,
    form_type: "check_in",
    recurrence: "none",
    active: true,
    archived: false,
    kind: "native",
    open_style: "embed",
    visibility: "selected",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  } as unknown as NfForm;
  return { form, questions: rows.map((r) => ({ ...r, form_id: form.id })) as unknown as NfQuestion[] };
}

/**
 * The template gallery: ready-to-use forms in eight categories plus the
 * coach's own saved templates. Preview any of them as a client sees it; one tap
 * makes it the coach's own draft and opens it in the builder.
 */
export function TemplateGallery({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (form: NfForm) => void }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<GalleryCategory | "yours" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<FormTemplate | null>(null);
  const { data: forms = [] } = useLibraryForms(open);
  const library = forms as unknown as NfForm[];
  const yours = useMemo(() => library.filter((f) => f.is_template && !f.archived && f.kind !== "external" && f.settings?.system_setup !== true && !isSetupSystemForm(f as any)), [library]);
  const thumbs = useFormThumbs(yours.map((f) => f.id), open && yours.length > 0);
  const groups = useMemo(() => (cat === "yours" ? [] : galleryGroups(query, cat)), [query, cat]);
  const shownYours = yours.filter((f) => !query.trim() || f.title.toLowerCase().includes(query.trim().toLowerCase()));

  const run = async (key: string, make: () => Promise<NfForm>) => {
    if (busy) return;
    setBusy(key);
    try {
      const form = await make();
      toast.success("Made your copy. It's a draft until you send it.");
      onCreated(form);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't make that form");
    } finally {
      setBusy(null);
    }
  };

  const pick = (t: FormTemplate) => {
    if (t.link) {
      onClose();
      void navigate({ to: t.link.to as any });
      return;
    }
    const live = existingFor(t, library);
    void run(t.key, () => makeFromTemplate(t, live));
  };

  const pv = preview ? previewOf(preview) : null;

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onClose()}>
      <DialogContent
        className="fixed inset-0 left-0 top-0 flex h-[100dvh] max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-0 overflow-hidden rounded-none border-0 p-0 sm:left-1/2 sm:top-1/2 sm:h-[min(92dvh,900px)] sm:max-w-5xl sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border"
        data-template-gallery
      >
        <DialogHeader className="space-y-1 border-b border-border px-4 pb-3 pt-[calc(env(safe-area-inset-top)+12px)] text-left sm:pt-4">
          <DialogTitle className="text-[20px]">Templates</DialogTitle>
          <DialogDescription className="text-[13px]">Start from a ready form, then change anything. It's your draft until you send it.</DialogDescription>
          <div className="relative pt-2">
            <Search className="pointer-events-none absolute left-3 top-[calc(50%+4px)] h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search templates" className="h-11 pl-9 text-[16px]" aria-label="Search templates" />
          </div>
          <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pt-1 [scrollbar-width:none]" data-template-categories>
            {([null, ...(yours.length ? (["yours"] as const) : []), ...GALLERY_CATEGORIES] as Array<GalleryCategory | "yours" | null>).map((c) => (
              <button
                key={c ?? "all"}
                type="button"
                onClick={() => setCat(c)}
                aria-pressed={cat === c}
                className={cn("h-9 shrink-0 rounded-full px-3.5 text-[14px] font-medium", cat === c ? "bg-foreground text-background" : "bg-muted")}
              >
                {c === null ? "All" : c === "yours" ? `Yours · ${yours.length}` : c}
              </button>
            ))}
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-4 py-4 pb-[calc(env(safe-area-inset-bottom)+16px)]">
          {(cat === null || cat === "yours") && shownYours.length > 0 && (
            <section>
              <h3 className="mb-2 text-[13px] font-semibold text-muted-foreground">Your templates</h3>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
                {shownYours.map((f) => (
                  <li key={f.id} className="overflow-hidden rounded-2xl border border-border bg-card">
                    <FormThumb title={f.title} questions={thumbs.data?.get(f.id)} />
                    <div className="space-y-2 p-3">
                      <p className="line-clamp-2 text-[15px] font-semibold leading-snug">{f.title}</p>
                      <Button size="sm" className="h-9 w-full" disabled={!!busy} onClick={() => void run(f.id, async () => { const id = await duplicateForm(f.id); const form = await getForm(id); if (!form) throw new Error("Couldn't open the copy"); return form; })}>
                        {busy === f.id ? <Loader2 className="h-4 w-4 animate-spin" /> : "Use"}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {groups.map((g) => (
            <section key={g.category}>
              <h3 className="mb-2 text-[13px] font-semibold text-muted-foreground">{g.category}</h3>
              <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" data-template-grid>
                {g.templates.map((t) => {
                  const live = existingFor(t, library);
                  return (
                    <li key={t.key} className="flex flex-col overflow-hidden rounded-2xl border border-border bg-card" data-template={t.key}>
                      <button type="button" onClick={() => (t.link ? pick(t) : setPreview(t))} className="text-left" aria-label={`Preview ${t.title}`}>
                        {t.link ? (
                          <div className="grid h-[132px] place-items-center bg-muted/60 text-muted-foreground"><ExternalLink className="h-6 w-6" /></div>
                        ) : (
                          <FormThumb title={t.title} questions={t.questions.slice(0, 4).map((q) => ({ label: q.label, question_type: q.question_type, options: q.options }))} />
                        )}
                      </button>
                      <div className="flex flex-1 flex-col gap-1 p-3">
                        <p className="text-[15px] font-semibold leading-snug">{t.title}</p>
                        <p className="line-clamp-3 text-[12px] leading-snug text-muted-foreground">{t.description}</p>
                        <p className="mt-auto flex flex-wrap items-center gap-x-2 gap-y-0.5 pt-1 text-[12px] text-muted-foreground">
                          {!t.link && <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> {t.minutes} min</span>}
                          {!t.link && <span>{t.questions.filter((q) => q.question_type !== "info").length} questions</span>}
                          {live && <span className="inline-flex items-center gap-1 text-success"><Check className="h-3 w-3" /> Your live form</span>}
                        </p>
                        <div className="mt-1.5 flex gap-1.5">
                          {!t.link && (
                            <Button size="sm" variant="outline" className="h-9 w-10 shrink-0 px-0" onClick={() => setPreview(t)} aria-label={`Preview ${t.title}`}>
                              <Eye className="h-4 w-4" />
                            </Button>
                          )}
                          <Button size="sm" className="h-9 flex-1" disabled={!!busy} onClick={() => pick(t)} data-template-use>
                            {busy === t.key ? <Loader2 className="h-4 w-4 animate-spin" /> : t.link ? t.link.label : "Use"}
                          </Button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {groups.length === 0 && !(shownYours.length && (cat === null || cat === "yours")) && (
            <p className="py-10 text-center text-[15px] text-muted-foreground">No template matches that. Start a blank form instead.</p>
          )}
        </div>
      </DialogContent>
      {pv && preview && (
        <NativeFormPreviewDialog open onClose={() => setPreview(null)} form={pv.form} questions={pv.questions} />
      )}
    </Dialog>
  );
}
