/**
 * The owner's sheet for one requirement (Forms → Agreements → Requirements):
 * change it, or start a new one from a legal document or a native form no
 * requirement asks for yet. A requirement an existing flow enforces (the
 * Terms gate, the Coaching Agreement, setup) only takes new words and a place
 * in the order here; who it's for and how it's asked follow that flow.
 * Saving never records anyone as having accepted anything.
 */
import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ErrorState, InlineLoading } from "@/components/loading";
import { Chip, Segmented } from "@/components/requirements/workspace-chips";
import { useIsMobile } from "@/hooks/use-mobile";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { cn } from "@/lib/utils";
import { listLegalDocuments } from "@/lib/legal.functions";
import { saveRequirementRule } from "@/lib/requirements.functions";
import { useLibraryForms } from "@/lib/form-library.queries";
import { isSetupSystemForm } from "@/lib/form-library";
import {
  MANAGED_LABEL,
  RELATIONSHIP_TAGS,
  STAGE_LABEL,
  STAGES,
  TAG_LABEL,
  TEAM_TAGS,
  audienceWords,
  type Enforcement,
  type RelationshipTag,
  type RuleOptions,
  type Stage,
} from "@/lib/requirements/model";
import type { RuleRow } from "@/lib/requirements/views";

type Kind = "team" | "client";
type Source = "legal_document" | "native_form";
/** What saveRequirementRule takes (its options never carry a flow's own settings). */
type SendOptions = Omit<RuleOptions, "acceptance">;
type SaveInput = {
  id?: string;
  title: string;
  description?: string | null;
  source?: Source;
  legalDocumentId?: string | null;
  formId?: string | null;
  audiences?: RelationshipTag[];
  excludes?: RelationshipTag[];
  stage?: Stage;
  enforcement?: Enforcement;
  graceDays?: number;
  options?: SendOptions;
  active?: boolean;
  sort?: number;
};

/**
 * Who a requirement can be for. A team requirement names team relationships
 * only (and never "assigned" alone, which would make it a client one that a
 * coach could see); a client one never names a team relationship.
 */
export function audienceChoices(kind: Kind): RelationshipTag[] {
  if (kind === "team") return TEAM_TAGS.filter((t) => t !== "independent_coach");
  return RELATIONSHIP_TAGS.filter((t) => !TEAM_TAGS.includes(t));
}

/** Who can be left out: the same family of relationships, never "assigned". */
export function excludeChoices(kind: Kind): RelationshipTag[] {
  return audienceChoices(kind).filter((t) => t !== "assigned");
}

const DEFAULT_AUDIENCE: Record<Kind, RelationshipTag[]> = {
  team: ["team"],
  client: ["coaching_client"],
};

const ASK_WORDS: Record<Enforcement, { label: string; detail: string }> = {
  track: { label: "Track only", detail: "On their account and this list, nothing else." },
  remind: { label: "Remind", detail: "A quiet prompt that never blocks." },
  gate: { label: "Required to continue", detail: "Blocks their side of the app until it's done." },
};

/** What goes to the server for a rule's options: only what that kind of source takes. */
export function optionsFor(
  source: Source,
  base: RuleOptions,
  choice: { carryForward: boolean; yearly: boolean },
): SendOptions {
  if (source === "legal_document") {
    const out: SendOptions = {};
    if (typeof base.minVersion === "number") out.minVersion = base.minVersion;
    if (choice.carryForward) out.carryForward = true;
    return out;
  }
  const out: SendOptions = {};
  if (base.flagWhen) out.flagWhen = base.flagWhen;
  if (choice.yearly) out.maxAgeDays = base.maxAgeDays ?? 365;
  return out;
}

type LegalDocOption = { id: string; title: string; kind: Kind; state: string };
type LegalVersionRow = { status?: string | null; needs_legal_review?: boolean | null };
type LegalDocRow = {
  id: string;
  title: string;
  archived?: boolean | null;
  audience?: string | null;
  emergency_disabled?: boolean | null;
  current_version?: LegalVersionRow | LegalVersionRow[] | null;
};
type FormOption = { id: string; title: string };

function one<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
}

/** A legal document's state in a word, for picking one. */
function docState(d: LegalDocRow): string {
  if (d.emergency_disabled) return "Switched off";
  const v = one(d.current_version);
  if (!v) return "No version yet";
  if (v.status === "published" && !v.needs_legal_review) return "Published";
  if (v.needs_legal_review) return "Needs review";
  return "Draft";
}

export function RuleSheet({
  open,
  onOpenChange,
  rule,
  rules,
  onSaved,
  formKey,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The requirement to change; null starts a new one. */
  rule: RuleRow | null;
  rules: RuleRow[];
  onSaved: () => void;
  /**
   * A new number each time the sheet opens: the form starts fresh then, and
   * stays as it was while the sheet slides away.
   */
  formKey: number;
}) {
  const isMobile = useIsMobile();
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side={isMobile ? "bottom" : "right"}
        className={cn(
          "flex flex-col gap-0 p-0",
          isMobile ? "max-h-[92dvh] rounded-t-3xl" : "w-full sm:max-w-lg",
        )}
        data-requirement-rule-sheet
      >
        {formKey > 0 && (
          <RuleForm
            key={formKey}
            rule={rule}
            rules={rules}
            onDone={() => onOpenChange(false)}
            onSaved={onSaved}
          />
        )}
      </SheetContent>
    </Sheet>
  );
}

function RuleForm({
  rule,
  rules,
  onDone,
  onSaved,
}: {
  rule: RuleRow | null;
  rules: RuleRow[];
  onDone: () => void;
  onSaved: () => void;
}) {
  const isNew = !rule;
  const managed = !!rule?.managedBy;
  const saveFn = useServerFn(saveRequirementRule);

  // A new requirement starts from a document or a form nothing asks for yet.
  const [source, setSource] = useState<Source>(
    rule?.source === "native_form" ? "native_form" : "legal_document",
  );
  const [pickedId, setPickedId] = useState<string>("");
  const docsFn = useServerFn(listLegalDocuments);
  const docsQ = useQuery({
    queryKey: ["legal-admin-docs"],
    queryFn: () => docsFn(),
    enabled: isNew,
    staleTime: 30_000,
  });
  const formsQ = useLibraryForms(isNew);
  const docs = useMemo<LegalDocOption[]>(() => {
    const used = new Set(rules.map((r) => r.legalDocumentId).filter(Boolean));
    return ((docsQ.data ?? []) as unknown as LegalDocRow[])
      .filter((d) => !d.archived && !used.has(d.id))
      .map(
        (d): LegalDocOption => ({
          id: String(d.id),
          title: String(d.title),
          kind: d.audience === "staff" ? "team" : "client",
          state: docState(d),
        }),
      );
  }, [docsQ.data, rules]);
  const forms = useMemo<FormOption[]>(() => {
    const used = new Set(rules.map((r) => r.formId).filter(Boolean));
    return (formsQ.data ?? [])
      .filter(
        (f) =>
          !f.archived &&
          f.kind !== "external" &&
          !f.is_template &&
          !isSetupSystemForm(f) &&
          !used.has(f.id),
      )
      .map((f): FormOption => ({ id: f.id, title: f.title }));
  }, [formsQ.data, rules]);

  const pickedDoc = source === "legal_document" ? docs.find((d) => d.id === pickedId) : undefined;
  const pickedForm = source === "native_form" ? forms.find((f) => f.id === pickedId) : undefined;
  const picked = pickedDoc ?? pickedForm;
  // A team document's requirement is a team one; anything else is for clients.
  const kind: Kind = rule ? rule.kind : (pickedDoc?.kind ?? "client");
  const effectiveSource: Source = rule
    ? rule.source === "native_form"
      ? "native_form"
      : "legal_document"
    : source;

  const base = rule?.options ?? {};
  const [title, setTitle] = useState(rule?.title ?? "");
  const [titleTouched, setTitleTouched] = useState(!isNew);
  const [description, setDescription] = useState(rule?.description ?? "");
  const [audiences, setAudiences] = useState<RelationshipTag[]>(
    rule?.audiences ?? DEFAULT_AUDIENCE.client,
  );
  const [excludes, setExcludes] = useState<RelationshipTag[]>(rule?.excludes ?? []);
  const [enforcement, setEnforcement] = useState<Enforcement>(rule?.enforcement ?? "remind");
  const [grace, setGrace] = useState(String(rule?.graceDays ?? 14));
  const [stage, setStage] = useState<Stage>(rule?.stage ?? "account");
  const [carryForward, setCarryForward] = useState(isNew ? true : !!base.carryForward);
  const [yearly, setYearly] = useState(!!base.maxAgeDays);
  const [active, setActive] = useState(rule?.active ?? true);
  const [sort, setSort] = useState(rule ? String(rule.sort) : "");
  const [error, setError] = useState<string | null>(null);

  const pick = (id: string) => {
    setPickedId(id);
    setError(null);
    const doc = source === "legal_document" ? docs.find((d) => d.id === id) : undefined;
    const item = doc ?? (source === "native_form" ? forms.find((f) => f.id === id) : undefined);
    if (!item) return;
    if (!titleTouched) setTitle(item.title);
    const nextKind: Kind = doc?.kind ?? "client";
    if (nextKind !== kind) {
      setAudiences(DEFAULT_AUDIENCE[nextKind]);
      setExcludes([]);
    }
  };
  const switchSource = (s: Source) => {
    setSource(s);
    setPickedId("");
    if (!titleTouched) setTitle("");
    setAudiences(DEFAULT_AUDIENCE.client);
    setExcludes([]);
    if (s === "native_form" && enforcement === "gate") setEnforcement("remind");
  };

  // Who it's for: "Only people it's assigned to" stands alone.
  const toggleAudience = (t: RelationshipTag) => {
    setError(null);
    setAudiences((prev) => {
      if (prev.includes(t)) return prev.filter((x) => x !== t);
      if (t === "assigned") return ["assigned"];
      return [...prev.filter((x) => x !== "assigned"), t];
    });
    setExcludes((prev) => prev.filter((x) => x !== t));
  };
  const toggleExclude = (t: RelationshipTag) =>
    setExcludes((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]));

  const audienceOptions = useMemo(() => {
    const allowed = audienceChoices(kind);
    return [...allowed, ...audiences.filter((t) => !allowed.includes(t))];
  }, [kind, audiences]);
  const excludeOptions = useMemo(() => {
    const allowed = excludeChoices(kind);
    return [...allowed, ...excludes.filter((t) => !allowed.includes(t))].filter(
      (t) => !audiences.includes(t),
    );
  }, [kind, audiences, excludes]);
  const canGate = effectiveSource === "legal_document";
  const asks: Enforcement[] = canGate ? ["track", "remind", "gate"] : ["track", "remind"];
  const askOptions = asks.map((e) => ({ value: e, label: ASK_WORDS[e].label }));

  const save = useSingleFlight(async () => {
    setError(null);
    const t = title.trim();
    if (!t) return setError("Give it a title.");
    if (isNew && !picked)
      return setError(source === "legal_document" ? "Pick the document." : "Pick the form.");
    if (!managed && !audiences.length) return setError("Pick who it's for.");
    const graceDays = Math.round(Number(grace));
    if (
      !managed &&
      enforcement === "gate" &&
      (!Number.isFinite(graceDays) || graceDays < 0 || graceDays > 365)
    ) {
      return setError("Days before it blocks: a number from 0 to 365.");
    }
    const sortNum = sort.trim() === "" ? undefined : Math.round(Number(sort));
    if (sortNum !== undefined && (!Number.isFinite(sortNum) || sortNum < 0 || sortNum > 100_000))
      return setError("Order: a number from 0 to 100000.");

    const payload: SaveInput = { title: t, description: description.trim() || null };
    if (rule) payload.id = rule.id;
    if (sortNum !== undefined) payload.sort = sortNum;
    if (!managed) {
      payload.audiences = audiences;
      payload.excludes = excludes.filter((x) => !audiences.includes(x));
      payload.stage = stage;
      payload.enforcement = !canGate && enforcement === "gate" ? "remind" : enforcement;
      payload.graceDays = enforcement === "gate" ? graceDays : (rule?.graceDays ?? 14);
      payload.options = optionsFor(effectiveSource, base, { carryForward, yearly });
      payload.active = active;
    }
    if (isNew && picked) {
      payload.source = source;
      if (source === "legal_document") payload.legalDocumentId = picked.id;
      else payload.formId = picked.id;
    }
    try {
      await saveFn({ data: payload });
      toast.success(isNew ? "Requirement added" : "Saved");
      onSaved();
      onDone();
    } catch (e: unknown) {
      setError(e instanceof Error && e.message ? e.message : "Couldn't save that");
    }
  });

  return (
    <>
      <SheetHeader className="shrink-0 pb-3 pl-28 pr-5 pt-4">
        <SheetTitle>{isNew ? "New requirement" : "Requirement"}</SheetTitle>
        <SheetDescription>
          {isNew
            ? "Ask for a document or a form. A document is only asked for once its current version is published and reviewed."
            : managed
              ? `${MANAGED_LABEL[rule!.managedBy!]}. Who it's for and how it's asked follow that flow.`
              : rule!.kind === "team"
                ? "For the team: only the person and you ever see it."
                : "For clients: their coach sees it on their profile."}
        </SheetDescription>
      </SheetHeader>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 pb-5">
        {isNew && (
          <Field label="What it asks for">
            <Segmented
              label="What it asks for"
              value={source}
              onChange={switchSource}
              options={[
                { value: "legal_document", label: "A document" },
                { value: "native_form", label: "A form" },
              ]}
            />
            <SourcePicker
              source={source}
              docs={docs}
              forms={forms}
              value={pickedId}
              onChange={pick}
              loading={source === "legal_document" ? docsQ.isLoading : formsQ.isLoading}
              failed={source === "legal_document" ? docsQ.isError : formsQ.isError}
              error={source === "legal_document" ? docsQ.error : formsQ.error}
              onRetry={() =>
                void (source === "legal_document" ? docsQ.refetch() : formsQ.refetch())
              }
            />
            {picked && (
              <p className="text-xs text-muted-foreground">
                {kind === "team"
                  ? "A team document: only the person and you ever see it."
                  : "For clients: their coach sees it on their profile."}
                {source === "native_form" && " A form is asked with a reminder, never a block."}
              </p>
            )}
          </Field>
        )}

        <Field label="Title" htmlFor="req-title">
          <Input
            id="req-title"
            value={title}
            maxLength={160}
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleTouched(true);
            }}
            className="h-10"
          />
        </Field>

        <Field label="Description (optional)" htmlFor="req-description">
          <Textarea
            id="req-description"
            value={description}
            maxLength={1000}
            rows={3}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What it's for, in a line or two"
          />
        </Field>

        {managed ? (
          <Field label="Who it's for">
            <p className="text-sm text-muted-foreground">{audienceWords(rule!)}</p>
          </Field>
        ) : (
          <>
            <Field
              label="Who it's for"
              hint={
                audiences.includes("assigned")
                  ? "Only people you ask for it from their row in People."
                  : undefined
              }
            >
              <div className="flex flex-wrap gap-2">
                {audienceOptions.map((t) => (
                  <Chip key={t} on={audiences.includes(t)} onClick={() => toggleAudience(t)} check>
                    {TAG_LABEL[t]}
                  </Chip>
                ))}
              </div>
            </Field>

            {excludeOptions.length > 0 && (
              <Field
                label="Who's left out"
                hint="Anyone with one of these isn't asked, even if they're in the group above."
              >
                <div className="flex flex-wrap gap-2">
                  {excludeOptions.map((t) => (
                    <Chip key={t} on={excludes.includes(t)} onClick={() => toggleExclude(t)} check>
                      {TAG_LABEL[t]}
                    </Chip>
                  ))}
                </div>
              </Field>
            )}

            <Field label="How it's asked" hint={ASK_WORDS[enforcement].detail}>
              <Segmented
                label="How it's asked"
                value={enforcement}
                onChange={setEnforcement}
                options={askOptions}
              />
            </Field>

            {enforcement === "gate" && (
              <Field
                label="Days before it blocks people already here"
                htmlFor="req-grace"
                hint="Anyone who joins after it goes live is asked from day one."
              >
                <Input
                  id="req-grace"
                  type="text"
                  inputMode="numeric"
                  value={grace}
                  onChange={(e) => setGrace(e.target.value.replace(/[^0-9]/g, "").slice(0, 3))}
                  className="h-10 w-28"
                />
              </Field>
            )}

            <Field label="When" htmlFor="req-stage">
              <Select value={stage} onValueChange={(v) => setStage(v as Stage)}>
                <SelectTrigger id="req-stage" className="h-10">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {STAGES.map((s) => (
                    <SelectItem key={s} value={s}>
                      {STAGE_LABEL[s]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            {effectiveSource === "legal_document" ? (
              <SwitchRow
                id="req-carry"
                label="Carry earlier acceptances forward"
                detail="Someone who accepted an earlier version still counts when a new version is published without asking everyone again."
                checked={carryForward}
                onChange={setCarryForward}
              />
            ) : (
              <SwitchRow
                id="req-yearly"
                label="Ask again every year"
                detail={
                  base.maxAgeDays && base.maxAgeDays !== 365 && yearly
                    ? `Asked again once their last answer is ${base.maxAgeDays} days old.`
                    : "Asked again once their last answer is a year old."
                }
                checked={yearly}
                onChange={setYearly}
              />
            )}

            <SwitchRow
              id="req-active"
              label="Asking for it"
              detail="Turn off to stop asking anyone. What's on record stays."
              checked={active}
              onChange={setActive}
            />
          </>
        )}

        <Field
          label="Order (optional)"
          htmlFor="req-sort"
          hint="Lower numbers come first on everyone's list."
        >
          <Input
            id="req-sort"
            type="text"
            inputMode="numeric"
            value={sort}
            placeholder={isNew ? "500" : undefined}
            onChange={(e) => setSort(e.target.value.replace(/[^0-9]/g, "").slice(0, 6))}
            className="h-10 w-28"
          />
        </Field>
      </div>

      <div className="shrink-0 space-y-2 border-t border-border bg-background px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] dark:bg-card">
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" className="h-10" onClick={onDone}>
            Cancel
          </Button>
          <Button className="h-10" loading={save.pending} onClick={() => void save.run()}>
            {isNew ? "Add requirement" : "Save"}
          </Button>
        </div>
      </div>
    </>
  );
}

function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      {htmlFor ? (
        <Label htmlFor={htmlFor} className="text-sm font-semibold">
          {label}
        </Label>
      ) : (
        <p className="text-sm font-semibold">{label}</p>
      )}
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function SwitchRow({
  id,
  label,
  detail,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  detail: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4">
      <div className="min-w-0">
        <Label htmlFor={id} className="text-sm font-semibold">
          {label}
        </Label>
        <p className="mt-0.5 text-xs text-muted-foreground">{detail}</p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} className="mt-0.5" />
    </div>
  );
}

function SourcePicker({
  source,
  docs,
  forms,
  value,
  onChange,
  loading,
  failed,
  error,
  onRetry,
}: {
  source: Source;
  docs: LegalDocOption[];
  forms: FormOption[];
  value: string;
  onChange: (id: string) => void;
  loading: boolean;
  failed: boolean;
  error: unknown;
  onRetry: () => void;
}) {
  const what = source === "legal_document" ? "the documents" : "the forms";
  if (loading) return <InlineLoading label={`Loading ${what}`} />;
  if (failed) return <ErrorState error={error} what={what} onRetry={onRetry} size="inline" />;
  const items = source === "legal_document" ? docs : forms;
  if (!items.length) {
    return (
      <p className="text-sm text-muted-foreground">
        {source === "legal_document"
          ? "Every document already has a requirement, or there are none yet."
          : "Every form already has a requirement, or there are none yet."}
      </p>
    );
  }
  return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger
        className="h-10"
        aria-label={source === "legal_document" ? "Pick a document" : "Pick a form"}
      >
        <SelectValue
          placeholder={source === "legal_document" ? "Pick a document" : "Pick a form"}
        />
      </SelectTrigger>
      <SelectContent>
        {source === "legal_document"
          ? docs.map((d) => (
              <SelectItem key={d.id} value={d.id}>
                {d.title} · {d.state}
                {d.kind === "team" ? " · Team" : ""}
              </SelectItem>
            ))
          : forms.map((f) => (
              <SelectItem key={f.id} value={f.id}>
                {f.title}
              </SelectItem>
            ))}
      </SelectContent>
    </Select>
  );
}
