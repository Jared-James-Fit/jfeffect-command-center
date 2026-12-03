/**
 * Forms → Agreements → Documents (Dec 2 2026): the legal documents themselves,
 * versioned. Each document's versions are drafted here, published (only with
 * the professional-review confirmation, and with an explicit choice of whether
 * everyone accepts again), archived and read back with their acceptances.
 *
 * It used to be its own page, Admin → Legal (/admin/legal), which now only
 * redirects here. Who has to accept a document is a requirement (Forms →
 * Agreements → Requirements, src/lib/requirements); a document no requirement
 * names is only shown in the person's Legal & safety for reading. Team
 * documents (audience `staff`) are asked in admin and never shown to athletes.
 *
 * Writes are the admin's (legal.functions.ts checks again on the server); the
 * view-only finance login reads.
 */
import { useMemo, useRef, useState } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { BookOpen, FileText, History, Plus, ShieldAlert, Users } from "lucide-react";
import { toast } from "sonner";
import { LegalDocumentBody } from "@/components/legal/legal-document-body";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
} from "@/components/ui/alert-dialog";
import { CardSkeleton, EmptyState, ListSkeleton, QueryState } from "@/components/loading";
import { useRecordViewer } from "@/components/requirements/requirement-ui";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { acceptanceWords } from "@/lib/legal-acceptance-words";
import {
  listLegalDocuments,
  listVersions,
  listAcceptancesForVersion,
  upsertLegalDocument,
  saveDraftVersion,
  publishVersion,
  archiveVersion,
} from "@/lib/legal.functions";
import { listRequirementPeople } from "@/lib/requirements.functions";
import type { RuleRow } from "@/lib/requirements/views";

const DOC_TYPES = [
  ["terms", "Terms of Service"],
  ["privacy", "Privacy Policy"],
  ["coaching_disclaimer", "Coaching disclaimer"],
  ["medical_disclaimer", "Medical & injury disclaimer"],
  ["nutrition_disclaimer", "Nutrition disclaimer"],
  ["ai_disclosure", "AI-assisted coaching disclosure"],
  ["waiver", "Waiver & release"],
  ["par_q", "PAR-Q / readiness"],
  ["upload_consent", "Upload consent"],
  ["media_release", "Media & testimonial release"],
  ["communication_consent", "Communication consent"],
  ["cancellation_policy", "Cancellation policy"],
  ["custom", "Other legal document"],
] as const;
const DOC_TYPE_LABEL: Record<string, string> = Object.fromEntries(DOC_TYPES);

/** Who a document is written for (legal_documents.audience), in the screen's words. */
const AUDIENCE_LABEL: Record<string, string> = {
  everyone: "Everyone",
  all_clients: "Clients and members",
  new_clients: "New clients",
  selected_users: "Selected people",
  selected_products: "Selected products",
  selected_forms: "Selected forms",
  staff: "Team",
};
const TEAM_NOTE = "Team documents are asked in admin and never shown to athletes.";
const REVIEW_BADGE = "Needs professional review before it can be published";

const METHOD_LABEL: Record<string, string> = {
  checkbox: "They tick a box",
  typed_name: "They type their full legal name",
  signature: "They sign by drawing",
  link_only: "They're shown it (nothing to accept)",
};
const ACCEPTED_HOW: Record<string, string> = {
  checkbox: "Ticked the box",
  typed_name: "Typed their name",
  signature: "Signed",
  link_only: "Shown it",
};
const CONTEXT_WORDS: Record<string, string> = {
  onboarding: "During setup",
  account_centre: "From their account",
  form_submission: "With a form",
  agreement: "Agreement",
  upload: "Before an upload",
  reaccept_prompt: "When asked to accept again",
  public_form: "Public form",
  signup: "At sign-up",
  custom: "Other",
};

const isTeamDoc = (d: { audience?: string | null } | null | undefined) => d?.audience === "staff";
const dateTime = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : "");

type LegalDoc = Record<string, any> & {
  id: string;
  title: string;
  slug: string;
  doc_type: string;
  audience: string | null;
  archived?: boolean;
};
type LegalVersionRow = Record<string, any> & {
  id: string;
  version_number: number;
  status: "draft" | "published" | "archived";
  title: string;
};

/** The version being worked on: the draft when there is one, else the version in effect. */
function workingVersion(
  doc: LegalDoc,
  versions: LegalVersionRow[] | undefined,
): LegalVersionRow | null {
  const draft = versions?.find((v) => v.status === "draft");
  return draft ?? (doc.current_version as LegalVersionRow | null) ?? null;
}

/** True when the version being worked on is a draft still waiting on its professional review. */
function needsReview(doc: LegalDoc, versions: LegalVersionRow[] | undefined): boolean {
  const v = workingVersion(doc, versions);
  return !!v && v.status === "draft" && !!v.needs_legal_review;
}

/** Where a document stands, in a few words, coloured only when it means something. */
function docState(
  doc: LegalDoc,
  versions: LegalVersionRow[] | undefined,
): { word: string; tone: "done" | "quiet"; extra?: string } {
  if (doc.archived) return { word: "Archived", tone: "quiet" };
  const cur = doc.current_version as LegalVersionRow | null;
  const draft = versions?.find((v) => v.status === "draft");
  if (cur?.status === "published") {
    return {
      word: `Published v${cur.version_number}`,
      tone: "done",
      extra: draft ? `Draft v${draft.version_number} in progress` : undefined,
    };
  }
  if (draft)
    return { word: "Not live yet", tone: "quiet", extra: `Draft v${draft.version_number}` };
  if (cur) return { word: "Not live", tone: "quiet", extra: `v${cur.version_number} archived` };
  return { word: "No version yet", tone: "quiet" };
}

/** The requirements (Forms → Agreements) that ask for a document. */
function rulesFor(rules: RuleRow[] | undefined, docId: string): RuleRow[] {
  return (rules ?? []).filter((r) => r.source === "legal_document" && r.legalDocumentId === docId);
}

function askedByWords(rules: RuleRow[], team: boolean): string {
  const on = rules.filter((r) => r.active);
  if (on.length) return `Asked by: ${on.map((r) => r.title).join(", ")}`;
  if (rules.length) return `Asked by: ${rules.map((r) => r.title).join(", ")} (switched off)`;
  return team
    ? "Not asked by any requirement yet"
    : "Not asked by any requirement (shown in Legal & safety for reading)";
}

function ReviewBadge({ className }: { className?: string }) {
  return (
    <Badge
      variant="outline"
      className={cn("gap-1 rounded-md border-warning/40 font-medium text-warning", className)}
      data-legal-needs-review
    >
      <ShieldAlert className="h-3 w-3 shrink-0" /> {REVIEW_BADGE}
    </Badge>
  );
}

// ---------------------------------------------------------------------------
// The panel
// ---------------------------------------------------------------------------

export function LegalDocumentsPanel() {
  const { user, role, viewOnly, preview } = useAuth();
  const isAdmin = role === "admin" && !viewOnly;
  // The owner previewing a team member, and the view-only login, read only.
  const canEdit = isAdmin && !preview;

  const docsFn = useServerFn(listLegalDocuments);
  const versionsFn = useServerFn(listVersions);
  const peopleFn = useServerFn(listRequirementPeople);
  const upsertFn = useServerFn(upsertLegalDocument);
  const qc = useQueryClient();

  const docsQ = useQuery({
    queryKey: ["legal-admin-docs"],
    queryFn: () => docsFn() as Promise<LegalDoc[]>,
  });
  const docs = useMemo(() => (docsQ.data ?? []) as LegalDoc[], [docsQ.data]);

  // Every document's versions (the same reads the editor makes), so the list can say which have a
  // draft and which are still waiting on their professional review.
  const versionQs = useQueries({
    queries: docs.map((d) => ({
      queryKey: ["legal-versions", d.id],
      queryFn: () => versionsFn({ data: { documentId: d.id } }) as Promise<LegalVersionRow[]>,
      staleTime: 30_000,
    })),
  });
  const versionsOf = (id: string): LegalVersionRow[] | undefined => {
    const i = docs.findIndex((d) => d.id === id);
    return i >= 0 ? (versionQs[i]?.data as LegalVersionRow[] | undefined) : undefined;
  };

  // Which requirement asks for each document: the admin's read (shared with Forms → Agreements).
  const rulesQ = useQuery({
    queryKey: ["requirement-people", user?.id],
    queryFn: () => peopleFn({ data: {} }),
    enabled: isAdmin && !!user?.id,
    staleTime: 60_000,
  });
  const rules = rulesQ.data?.rules as RuleRow[] | undefined;

  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const detailRef = useRef<HTMLDivElement>(null);
  const reveal = () => {
    // On a phone the editor is under the list: bring it into view.
    if (typeof window === "undefined" || !window.matchMedia?.("(max-width: 1023px)").matches)
      return;
    requestAnimationFrame(() =>
      detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
  };

  const create = useSingleFlight(async (form: Record<string, unknown>) => {
    try {
      const row = await upsertFn({ data: form as any });
      toast.success("Document made. Now write its first version.");
      await qc.invalidateQueries({ queryKey: ["legal-admin-docs"] });
      setSelected((row as any).id);
      setCreating(false);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't make the document");
    }
  });

  const selectedDoc = docs.find((d) => d.id === selected) ?? null;
  const groups = [
    {
      key: "clients",
      title: "Clients and members",
      note: null as string | null,
      items: docs.filter((d) => !isTeamDoc(d) && !d.archived),
    },
    {
      key: "team",
      title: "Team",
      note: TEAM_NOTE,
      items: docs.filter((d) => isTeamDoc(d) && !d.archived),
    },
    { key: "archived", title: "Archived", note: null, items: docs.filter((d) => d.archived) },
  ].filter((g) => g.items.length > 0);

  return (
    <div className="grid gap-4 p-4 md:p-6 lg:grid-cols-[340px_1fr]" data-legal-documents>
      <Card className="h-fit space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-base font-semibold">Legal documents</h3>
          {canEdit && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setCreating(true);
                setSelected(null);
                reveal();
              }}
            >
              <Plus className="mr-1 h-3.5 w-3.5" /> New
            </Button>
          )}
        </div>
        <QueryState
          query={docsQ}
          what="the legal documents"
          skeleton={<ListSkeleton rows={5} label="Loading legal documents" />}
          isEmpty={(d) => !d?.length}
          empty={
            <EmptyState
              size="inline"
              title={
                canEdit ? "No legal documents yet. Start one with New." : "No legal documents yet."
              }
            />
          }
        >
          {() => (
            <div className="space-y-4">
              {groups.map((g) => (
                <section key={g.key} className="space-y-1.5" data-legal-group={g.key}>
                  <div className="px-1">
                    <h4 className="flex items-center gap-1.5 text-sm font-semibold">
                      {g.key === "team" && <Users className="h-3.5 w-3.5 text-muted-foreground" />}
                      {g.title}
                    </h4>
                    {g.note && <p className="text-xs text-muted-foreground">{g.note}</p>}
                  </div>
                  <ul className="space-y-1">
                    {g.items.map((d) => {
                      const versions = versionsOf(d.id);
                      const state = docState(d, versions);
                      const review = needsReview(d, versions);
                      const asking = rulesFor(rules, d.id);
                      return (
                        <li key={d.id}>
                          <button
                            type="button"
                            onClick={() => {
                              setSelected(d.id);
                              setCreating(false);
                              reveal();
                            }}
                            className={cn(
                              "min-h-[44px] w-full rounded-lg px-3 py-2 text-left transition-colors hover:bg-muted/60",
                              selected === d.id && "bg-secondary text-foreground",
                            )}
                            aria-current={selected === d.id ? "true" : undefined}
                            data-legal-doc={d.slug}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="min-w-0 text-sm font-medium">{d.title}</span>
                              <span
                                className={cn(
                                  "shrink-0 text-xs font-medium",
                                  state.tone === "done" ? "text-success" : "text-muted-foreground",
                                )}
                              >
                                {state.word}
                              </span>
                            </div>
                            <div className="mt-0.5 text-xs text-muted-foreground">
                              {DOC_TYPE_LABEL[d.doc_type] ?? "Legal document"}
                              {!isTeamDoc(d) && d.audience && d.audience !== "all_clients"
                                ? ` · ${AUDIENCE_LABEL[d.audience] ?? d.audience}`
                                : ""}
                              {state.extra ? ` · ${state.extra}` : ""}
                            </div>
                            {review && (
                              <ReviewBadge className="mt-1.5 whitespace-normal text-left" />
                            )}
                            {isAdmin && rulesQ.isSuccess && (
                              <div
                                className="mt-1 text-xs text-muted-foreground"
                                data-legal-asked-by
                              >
                                {askedByWords(asking, isTeamDoc(d))}
                              </div>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </QueryState>
      </Card>

      <div ref={detailRef} className="min-w-0 scroll-mt-4 space-y-4">
        {creating && canEdit && (
          <CreateDocumentForm
            busy={create.pending}
            onCreate={(f) => void create.run(f)}
            onCancel={() => setCreating(false)}
          />
        )}
        {selectedDoc && (
          <DocumentDetail
            key={selectedDoc.id}
            doc={selectedDoc}
            canEdit={canEdit}
            isAdmin={isAdmin}
            rules={rules}
            rulesState={rulesQ.isSuccess ? "ready" : rulesQ.isError ? "error" : "loading"}
            onRetryRules={() => void rulesQ.refetch()}
          />
        )}
        {!creating && !selectedDoc && (
          <Card className="border-dashed p-10 text-center text-sm text-muted-foreground">
            {canEdit
              ? "Pick a document, or start a new one."
              : "Pick a document to read it and its acceptances."}
          </Card>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// A new document
// ---------------------------------------------------------------------------

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);

function CreateDocumentForm({
  busy,
  onCreate,
  onCancel,
}: {
  busy: boolean;
  onCreate: (f: Record<string, unknown>) => void;
  onCancel: () => void;
}) {
  const [doc_type, setDocType] = useState<string>("custom");
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [audience, setAudience] = useState<"all_clients" | "everyone" | "staff">("all_clients");
  const [is_required, setRequired] = useState(false);
  const [is_optional_consent, setOptional] = useState(false);
  const link = slugTouched ? slug : slugify(title);

  return (
    <Card className="space-y-4 p-5 md:p-6">
      <h3 className="text-base font-semibold">New legal document</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor="legal-new-type">Type</Label>
          <Select value={doc_type} onValueChange={setDocType}>
            <SelectTrigger id="legal-new-type">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {DOC_TYPES.map(([v, l]) => (
                <SelectItem key={v} value={v}>
                  {l}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1">
          <Label htmlFor="legal-new-title">Title</Label>
          <Input
            id="legal-new-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            maxLength={200}
          />
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="legal-new-audience">Who it's for</Label>
          <Select value={audience} onValueChange={(v) => setAudience(v as typeof audience)}>
            <SelectTrigger id="legal-new-audience">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all_clients">Clients and members</SelectItem>
              <SelectItem value="everyone">Everyone</SelectItem>
              <SelectItem value="staff">Team</SelectItem>
            </SelectContent>
          </Select>
          {audience === "staff" && <p className="text-xs text-muted-foreground">{TEAM_NOTE}</p>}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <Label htmlFor="legal-new-slug">Link</Label>
          <Input
            id="legal-new-slug"
            value={link}
            onChange={(e) => {
              setSlugTouched(true);
              setSlug(slugify(e.target.value));
            }}
            placeholder="my-document"
          />
          <p className="text-xs text-muted-foreground">
            jfeffect.com/legal/{link || "…"} · it can't change once people have accepted it.
          </p>
        </div>
        <label className="flex min-h-[40px] items-center gap-2 text-sm">
          <Switch checked={is_required} onCheckedChange={setRequired} /> Must be accepted
        </label>
        <label className="flex min-h-[40px] items-center gap-2 text-sm">
          <Switch checked={is_optional_consent} onCheckedChange={setOptional} /> Optional consent
          (they can say yes or no)
        </label>
      </div>
      <p className="text-xs text-muted-foreground">
        Who's actually asked for it is set by a requirement in Forms → Agreements → Requirements.
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button
          disabled={!title.trim() || !link}
          loading={busy}
          onClick={() =>
            onCreate({
              doc_type,
              title: title.trim(),
              slug: link,
              is_required,
              is_optional_consent,
              audience,
            })
          }
        >
          Make the document
        </Button>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// One document: who asks for it, the draft, the history
// ---------------------------------------------------------------------------

type ConfirmState =
  | { kind: "publish"; versionId: string; versionNumber: number }
  | { kind: "archive"; versionId: string; versionNumber: number; inEffect: boolean }
  | null;

function DocumentDetail({
  doc,
  canEdit,
  isAdmin,
  rules,
  rulesState,
  onRetryRules,
}: {
  doc: LegalDoc;
  canEdit: boolean;
  isAdmin: boolean;
  rules: RuleRow[] | undefined;
  rulesState: "loading" | "ready" | "error";
  onRetryRules: () => void;
}) {
  const documentId = doc.id;
  const team = isTeamDoc(doc);
  const versionsFn = useServerFn(listVersions);
  const saveFn = useServerFn(saveDraftVersion);
  const publishFn = useServerFn(publishVersion);
  const archiveFn = useServerFn(archiveVersion);
  const qc = useQueryClient();

  const versionsQ = useQuery({
    queryKey: ["legal-versions", documentId],
    queryFn: () => versionsFn({ data: { documentId } }) as Promise<LegalVersionRow[]>,
  });
  const versions = (versionsQ.data ?? []) as LegalVersionRow[];

  const draft = versions.find((v) => v.status === "draft");
  const published = versions.find((v) => v.status === "published");
  const editing = draft ?? null;

  // Confirmation dialog state. Replaces the native window.confirm() which can
  // block the renderer (especially inside iframed previews) and was reported
  // to hang the page for 45s+ on publish.
  const [confirmState, setConfirmState] = useState<ConfirmState>(null);
  // Publishing asks for the review in the dialog itself (an unticked box), never through a switch
  // that had to be saved first: the old Publish read the saved draft, so turning "Still needs
  // professional legal review" off did nothing until Save draft, and nothing on a phone said so.
  const [reviewed, setReviewed] = useState(false);
  // Whether everyone accepts this version again is chosen when it's published, in plain words.
  const [reaccept, setReaccept] = useState<"again" | "update">("again");
  // With a version in effect and no draft, the next version starts from its text on a tap.
  const [startedNext, setStartedNext] = useState(false);
  const [reading, setReading] = useState<LegalVersionRow | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const [form, setForm] = useState<any>(null);
  const blank = {
    document_id: documentId,
    title: published?.title ?? doc.title ?? "",
    summary: published?.summary ?? "",
    body: published?.body ?? "",
    signature_method: published?.signature_method ?? "checkbox",
    requires_reacceptance: true,
    reacceptance_audience: team ? "staff" : "all_clients",
    needs_legal_review: true,
    legal_review_note: "Requires professional legal review before publishing.",
  };
  const current = form ?? editing ?? blank;
  const set = (k: string, v: any) => setForm({ ...(form ?? editing ?? current), [k]: v });

  const dirty = form !== null;
  const draftPayload = () => ({
    id: editing?.id,
    document_id: documentId,
    title: current.title,
    summary: current.summary,
    body: current.body,
    signature_method: current.signature_method,
    requires_reacceptance: !!current.requires_reacceptance,
    reacceptance_audience: current.reacceptance_audience ?? (team ? "staff" : "all_clients"),
    effective_date: current.effective_date || null,
    needs_legal_review: !!current.needs_legal_review,
    legal_review_note: current.legal_review_note ?? null,
  });
  const canSave = !!String(current.title ?? "").trim() && !!String(current.body ?? "").trim();

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["legal-versions", documentId] });
    void qc.invalidateQueries({ queryKey: ["legal-admin-docs"] });
    // What a person is asked for reads the documents (src/lib/requirements).
    void qc.invalidateQueries({ queryKey: ["requirement-people"] });
  };

  const save = useSingleFlight(async () => {
    try {
      await saveFn({ data: draftPayload() });
      toast.success("Draft saved.");
      refresh();
      setForm(null);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save the draft");
    }
  });

  const publish = (v: LegalVersionRow) => {
    setReviewed(false);
    setReaccept(current.requires_reacceptance === false ? "update" : "again");
    setConfirmState({ kind: "publish", versionId: v.id, versionNumber: v.version_number });
  };
  const archive = (v: LegalVersionRow) =>
    setConfirmState({
      kind: "archive",
      versionId: v.id,
      versionNumber: v.version_number,
      inEffect: v.status === "published",
    });

  const confirm = useSingleFlight(async () => {
    if (!confirmState) return;
    try {
      if (confirmState.kind === "publish") {
        if (!reviewed) return;
        const askAgain = reaccept === "again";
        // What's on screen is what's published: unsaved edits, and the re-acceptance choice made
        // here, go into the draft first.
        if (
          editing?.id === confirmState.versionId &&
          (dirty || !!editing.requires_reacceptance !== askAgain)
        ) {
          await saveFn({
            data: { ...draftPayload(), requires_reacceptance: askAgain, needs_legal_review: false },
          });
          setForm(null);
        }
        await publishFn({ data: { versionId: confirmState.versionId, confirmLegalReview: true } });
        toast.success(`v${confirmState.versionNumber} published.`);
        setStartedNext(false);
      } else {
        await archiveFn({ data: { versionId: confirmState.versionId } });
        toast.success(`v${confirmState.versionNumber} archived.`);
      }
      refresh();
      setConfirmState(null);
    } catch (e: any) {
      toast.error(
        e?.message ??
          (confirmState.kind === "publish" ? "Couldn't publish it" : "Couldn't archive it"),
      );
    }
  });

  const asking = rulesFor(rules, documentId);
  const review = !!current.needs_legal_review;
  const showEditor = canEdit && (!!editing || !published || startedNext);
  const nextNumber = (versions[0]?.version_number ?? 0) + 1;

  return (
    <>
      <Card className="space-y-2 p-5 md:p-6">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-lg font-semibold">{doc.title}</h3>
            <p className="text-sm text-muted-foreground">
              {DOC_TYPE_LABEL[doc.doc_type] ?? "Legal document"} ·{" "}
              {AUDIENCE_LABEL[doc.audience ?? ""] ?? "Clients and members"} · jfeffect.com/legal/
              {doc.slug}
            </p>
          </div>
          {published && (
            <span className="shrink-0 text-sm font-medium text-success">
              Published v{published.version_number}
            </span>
          )}
        </div>
        {team && (
          <p className="text-sm text-muted-foreground" data-legal-team-note>
            {TEAM_NOTE}
          </p>
        )}
        {versionsQ.isSuccess && needsReview(doc, versions) && (
          <ReviewBadge className="whitespace-normal" />
        )}
        {isAdmin && (
          <p className="text-sm text-muted-foreground" data-legal-asked-by>
            {rulesState === "ready" ? (
              askedByWords(asking, team)
            ) : rulesState === "error" ? (
              <>
                Couldn't check which requirement asks for it.{" "}
                <button
                  type="button"
                  className="font-medium text-foreground underline underline-offset-2"
                  onClick={onRetryRules}
                >
                  Try again
                </button>
              </>
            ) : (
              "Checking which requirement asks for it…"
            )}
          </p>
        )}
      </Card>

      <QueryState
        query={versionsQ}
        what="this document's versions"
        skeleton={<CardSkeleton lines={6} label="Loading versions" />}
      >
        {() => (
          <>
            {showEditor ? (
              <Card className="space-y-4 p-5 md:p-6" data-legal-editor>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 text-base font-semibold">
                    <FileText className="h-4 w-4" />
                    {editing
                      ? `Draft v${editing.version_number}`
                      : published
                        ? `Next version (v${nextNumber})`
                        : "First version"}
                  </h3>
                  {review && <ReviewBadge />}
                </div>
                {!editing && published && (
                  <p className="text-sm text-muted-foreground">
                    Starts from v{published.version_number}'s text. Nothing changes for anyone until
                    you publish it.
                  </p>
                )}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="legal-v-title">Title (shown to people)</Label>
                    <Input
                      id="legal-v-title"
                      value={current.title ?? ""}
                      onChange={(e) => set("title", e.target.value)}
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="legal-v-summary">Plain-language summary</Label>
                    <Textarea
                      id="legal-v-summary"
                      rows={2}
                      value={current.summary ?? ""}
                      onChange={(e) => set("summary", e.target.value)}
                      placeholder="A short summary shown above the full document."
                    />
                  </div>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="legal-v-body">The document (Markdown works)</Label>
                    <Textarea
                      id="legal-v-body"
                      rows={14}
                      value={current.body ?? ""}
                      onChange={(e) => set("body", e.target.value)}
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="legal-v-method">How they accept it</Label>
                    <Select
                      value={current.signature_method}
                      onValueChange={(v) => set("signature_method", v)}
                    >
                      <SelectTrigger id="legal-v-method">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(METHOD_LABEL).map(([v, l]) => (
                          <SelectItem key={v} value={v}>
                            {l}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="legal-v-effective">Effective date</Label>
                    <Input
                      id="legal-v-effective"
                      type="date"
                      value={current.effective_date ?? ""}
                      onChange={(e) => set("effective_date", e.target.value)}
                    />
                  </div>
                  <p
                    className="text-xs text-muted-foreground sm:col-span-2"
                    data-legal-acceptance-words
                  >
                    The words kept with each acceptance: “
                    {acceptanceWords(current.title ?? "", current.signature_method ?? "checkbox")}”
                  </p>
                  <label className="flex min-h-[40px] items-center gap-2 text-sm sm:col-span-2">
                    <Switch
                      checked={!!current.needs_legal_review}
                      onCheckedChange={(v) => set("needs_legal_review", v)}
                    />
                    Still needs professional review
                  </label>
                  <div className="space-y-1 sm:col-span-2">
                    <Label htmlFor="legal-v-note">Review note (only the team sees it)</Label>
                    <Textarea
                      id="legal-v-note"
                      rows={2}
                      value={current.legal_review_note ?? ""}
                      onChange={(e) => set("legal_review_note", e.target.value)}
                    />
                  </div>
                </div>

                <div className="flex flex-wrap justify-end gap-2 border-t border-border/60 pt-3">
                  {!editing && published ? (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setStartedNext(false);
                        setForm(null);
                      }}
                    >
                      {dirty ? "Discard" : "Not now"}
                    </Button>
                  ) : dirty ? (
                    <Button variant="ghost" onClick={() => setForm(null)} data-legal-undo-changes>
                      Undo changes
                    </Button>
                  ) : null}
                  <Button variant="outline" onClick={() => setPreviewOpen(true)}>
                    <BookOpen className="mr-2 h-4 w-4" /> Preview
                  </Button>
                  <Button
                    variant={editing ? "outline" : "default"}
                    disabled={!canSave}
                    loading={save.pending}
                    onClick={() => void save.run()}
                  >
                    Save draft
                  </Button>
                  {editing && (
                    <Button onClick={() => publish(editing)} disabled={!canSave} data-legal-publish>
                      Publish v{editing.version_number}
                    </Button>
                  )}
                </div>
                {!canSave && (
                  <p className="text-right text-xs text-muted-foreground">
                    Add a title and the document's text to save it.
                  </p>
                )}
              </Card>
            ) : canEdit && published ? (
              <Card className="flex flex-wrap items-center justify-between gap-3 p-5 md:p-6">
                <p className="text-sm text-muted-foreground">
                  v{published.version_number} is in effect. A change is a new version, so what
                  people accepted never changes.
                </p>
                <Button
                  variant="outline"
                  onClick={() => setStartedNext(true)}
                  data-legal-start-next
                >
                  <Plus className="mr-1 h-4 w-4" /> Start v{nextNumber}
                </Button>
              </Card>
            ) : null}

            <Card className="space-y-3 p-5 md:p-6">
              <h3 className="flex items-center gap-2 text-base font-semibold">
                <History className="h-4 w-4" /> Versions
              </h3>
              {versions.length === 0 ? (
                <EmptyState size="inline" title="No versions yet." />
              ) : (
                <ul className="divide-y divide-border">
                  {versions.map((v) => (
                    <li
                      key={v.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          <span>
                            v{v.version_number} · {v.title}
                          </span>
                          <span
                            className={cn(
                              "text-xs font-medium",
                              v.status === "published" ? "text-success" : "text-muted-foreground",
                            )}
                          >
                            {v.status === "published"
                              ? "Published"
                              : v.status === "draft"
                                ? "Draft"
                                : "Archived"}
                          </span>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {v.published_at
                            ? `Published ${dateTime(v.published_at)}`
                            : `Made ${dateTime(v.created_at)}`}
                          {v.status !== "draft"
                            ? v.requires_reacceptance
                              ? " · asked everyone to accept it"
                              : " · an update: earlier acceptances counted"
                            : ""}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" onClick={() => setReading(v)}>
                          Read
                        </Button>
                        {v.status !== "draft" && (
                          <AcceptancesSheet
                            versionId={v.id}
                            versionLabel={`v${v.version_number}`}
                            team={team}
                          />
                        )}
                        {canEdit &&
                          (v.status === "published" ||
                            (v.status === "draft" && v.id !== editing?.id)) && (
                            <Button size="sm" variant="outline" onClick={() => archive(v)}>
                              Archive
                            </Button>
                          )}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          </>
        )}
      </QueryState>

      <ReadVersionSheet
        open={previewOpen}
        onOpenChange={setPreviewOpen}
        title={current.title ?? ""}
        summary={current.summary}
        body={current.body ?? ""}
        method={current.signature_method}
        label="Preview"
      />
      <ReadVersionSheet
        open={!!reading}
        onOpenChange={(o) => !o && setReading(null)}
        title={reading?.title ?? ""}
        summary={reading?.summary}
        body={reading?.body ?? ""}
        method={reading?.signature_method}
        label={reading ? `v${reading.version_number}` : ""}
      />

      <AlertDialog
        open={!!confirmState}
        onOpenChange={(o) => {
          if (!o && !confirm.pending) setConfirmState(null);
        }}
      >
        <AlertDialogContent className="max-h-[90dvh] overflow-y-auto">
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmState?.kind === "publish"
                ? `Publish v${confirmState.versionNumber}?`
                : `Archive v${confirmState?.versionNumber ?? ""}?`}
            </AlertDialogTitle>
            <AlertDialogDescription className="whitespace-pre-line">
              {confirmState?.kind === "publish"
                ? `This version becomes the one in effect${published ? `, replacing v${published.version_number}` : ""}. Every acceptance keeps pointing at the version that person accepted.${dirty ? "\n\nYour unsaved changes are saved into this version first." : ""}`
                : confirmState?.kind === "archive" && confirmState.inEffect
                  ? "This is the version in effect: archiving it takes the document out of the app until a new version is published. Every acceptance of it is kept."
                  : "Every acceptance of it is kept."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirmState?.kind === "publish" && (
            <div className="space-y-3">
              {published ? (
                <RadioGroup
                  value={reaccept}
                  onValueChange={(v) => setReaccept(v as "again" | "update")}
                  className="gap-2"
                  data-legal-reaccept
                >
                  <label className="flex min-h-[44px] items-start gap-3 rounded-lg border p-3 text-sm">
                    <RadioGroupItem value="again" className="mt-0.5" />
                    <span>
                      <span className="font-medium">Ask everyone to accept this version</span>
                      <span className="block text-xs text-muted-foreground">
                        Earlier acceptances stop counting. Everyone it applies to is asked again.
                      </span>
                    </span>
                  </label>
                  <label className="flex min-h-[44px] items-start gap-3 rounded-lg border p-3 text-sm">
                    <RadioGroupItem value="update" className="mt-0.5" />
                    <span>
                      <span className="font-medium">
                        Publish as an update: earlier acceptances still count
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        Nobody who already accepted is asked again. New people accept this version.
                      </span>
                    </span>
                  </label>
                </RadioGroup>
              ) : (
                <p className="text-sm text-muted-foreground">
                  This is the first version, so there are no earlier acceptances to carry over.
                </p>
              )}
              {team && <p className="text-sm text-muted-foreground">{TEAM_NOTE}</p>}
              <label
                className="flex items-start gap-3 rounded-lg border p-3 text-sm"
                data-legal-reviewed
              >
                <Checkbox
                  checked={reviewed}
                  onCheckedChange={(v) => setReviewed(v === true)}
                  className="mt-0.5"
                />
                <span>
                  I've reviewed this wording (with a lawyer where it needs one) and want it in
                  effect now.
                </span>
              </label>
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={confirm.pending}>Cancel</AlertDialogCancel>
            <Button
              disabled={confirmState?.kind === "publish" && !reviewed}
              loading={confirm.pending}
              loadingText={confirmState?.kind === "publish" ? "Publishing…" : "Archiving…"}
              variant={confirmState?.kind === "archive" ? "outline" : "default"}
              onClick={() => void confirm.run()}
              data-legal-confirm
            >
              {confirmState?.kind === "publish" ? "Publish" : "Archive"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** A version's text as people read it, with the words kept when they accept it. */
function ReadVersionSheet({
  open,
  onOpenChange,
  title,
  summary,
  body,
  method,
  label,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  summary?: string | null;
  body: string;
  method?: string | null;
  label: string;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>{title || "Untitled"}</SheetTitle>
          {label && <p className="text-xs text-muted-foreground">{label}</p>}
        </SheetHeader>
        <div className="mt-4 space-y-3">
          {summary && <p className="text-sm text-muted-foreground">{summary}</p>}
          {body ? (
            <LegalDocumentBody body={body} className="rounded-xl border border-border/60 p-4" />
          ) : (
            <p className="text-sm text-muted-foreground">No text yet.</p>
          )}
          {method && (
            <p className="rounded-lg bg-muted p-3 text-sm">“{acceptanceWords(title, method)}”</p>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** Everyone who accepted one version, each opening the record word for word. */
function AcceptancesSheet({
  versionId,
  versionLabel,
  team,
}: {
  versionId: string;
  versionLabel: string;
  team: boolean;
}) {
  const fn = useServerFn(listAcceptancesForVersion);
  const [open, setOpen] = useState(false);
  const records = useRecordViewer(false);
  const q = useQuery({
    queryKey: ["legal-acceptances-for-version", versionId],
    queryFn: () => fn({ data: { versionId } }) as Promise<Array<Record<string, any>>>,
    enabled: open,
  });
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Acceptances
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-2xl">
          <SheetHeader>
            <SheetTitle>{versionLabel}: who accepted it</SheetTitle>
          </SheetHeader>
          <div className="mt-4">
            <QueryState
              query={q}
              what="the acceptances"
              skeleton={<ListSkeleton rows={4} label="Loading acceptances" />}
              isEmpty={(d) => !d?.length}
              empty={<EmptyState size="inline" title="Nobody has accepted this version yet." />}
            >
              {(rows) => (
                <ul className="space-y-2">
                  {rows.map((a) => (
                    <li key={a.id} className="rounded-lg border border-border p-3 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">
                          {a.client?.full_name ??
                            a.client?.email ??
                            (team ? "Team member" : "No name on file")}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {dateTime(a.accepted_at)}
                        </span>
                      </div>
                      <div className="mt-1 text-xs text-muted-foreground">
                        {ACCEPTED_HOW[a.signature_method] ?? a.signature_method}
                        {a.typed_name ? ` “${a.typed_name}”` : ""}
                        {a.context ? ` · ${CONTEXT_WORDS[a.context] ?? a.context}` : ""}
                      </div>
                      {(a.ip_address || a.user_agent) && (
                        <div className="mt-1 truncate text-xs text-muted-foreground/80">
                          {a.ip_address ?? ""} {a.user_agent ? `· ${a.user_agent}` : ""}
                        </div>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {a.revoked_at && (
                          <span className="text-xs font-medium text-destructive">
                            Withdrawn {dateTime(a.revoked_at)}
                          </span>
                        )}
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-9 px-2"
                          onClick={() => records.open("legal_acceptance", a.id)}
                        >
                          Open the record
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </QueryState>
          </div>
        </SheetContent>
      </Sheet>
      {records.node}
    </>
  );
}
