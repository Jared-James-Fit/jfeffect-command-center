import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useClientImpersonation } from "@/lib/client-impersonation";
import {
  listMyLegalStatus,
  previewLegalStatus,
  listMyConsents,
  setConsentPreference,
  recordAcceptance,
} from "@/lib/legal.functions";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { CheckCircle2, Clock, FileText, ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";
import { AiConsentDetails, AiConsentPanel } from "@/components/ai-consent/ai-consent";
import { LegalDocumentBody } from "./legal-document-body";
import { useAuth } from "@/lib/auth";
import { useViewingAsClient } from "@/lib/client-impersonation";
import { acceptanceWords } from "@/lib/legal-acceptance-words";
import { SIGNUP_LEGAL_SLUGS } from "@/lib/legal-signup";
import { MEMBERSHIP_AGREEMENT_SLUG } from "@/lib/membership-agreement/acks";
import { useKeyedSingleFlight, useSingleFlight } from "@/hooks/use-load-phase";
import { QueryState, ListSkeleton } from "@/components/loading";
import { MyRecordsSection, MyRequirementsSection } from "@/components/requirements/my-requirements";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const OPTIONAL_CONSENTS = [
  {
    key: "marketing_email",
    label: "Marketing emails",
    help: "Promotions, launches, and member news.",
  },
  {
    key: "testimonial_use",
    label: "Testimonial use",
    help: "Allow your coach to share a quote or before/after with attribution.",
  },
  {
    key: "social_publication",
    label: "Social media publication",
    help: "Allow approved photos/videos to appear on JF Effect social accounts.",
  },
  {
    key: "staff_review",
    label: "Internal staff review",
    help: "Allow other staff (not your coach) to review uploads for QA.",
  },
];

type LegalDoc = Awaited<ReturnType<typeof listMyLegalStatus>>[number];
type ConsentRow = Awaited<ReturnType<typeof listMyConsents>>[number];

const errorText = (e: unknown, fallback: string) =>
  e instanceof Error && e.message ? e.message : fallback;

/** A document someone has to accept: required, or asked for by a requirement (Forms → Agreements). */
const isAsked = (d: LegalDoc) =>
  !d.is_optional_consent &&
  (!!d.is_required || d.requirement_asks === true || d.requirement_blocking === true);

/**
 * Client-facing Legal & safety centre. Mounts inside the existing
 * /portal/account screen — does NOT add a sidebar item. `bare`: the Account
 * section already names it, so no card or title of its own. `requiredOnly`:
 * the terms gate (LegalAcceptanceGate) shows just the documents it waits on.
 */
export function ClientLegalSafety({
  bare = false,
  requiredOnly,
  documentsOnly = false,
}: { bare?: boolean; requiredOnly?: string[]; documentsOnly?: boolean } = {}) {
  const { user, accountRole } = useAuth();
  const preview = useViewingAsClient();
  const statusFn = useServerFn(listMyLegalStatus);
  const consentsFn = useServerFn(listMyConsents);
  const setConsentFn = useServerFn(setConsentPreference);
  const qc = useQueryClient();
  const { client, isImpersonating } = useClientImpersonation();
  const previewStatus = useServerFn(previewLegalStatus);
  const target = client?.pov?.id;

  const statusQ = useQuery({
    queryKey: isImpersonating ? ["legal-status", "pov", target, client?.id] : ["legal-status", user?.id ?? "anon"],
    enabled: !!user?.id && (!preview || (isImpersonating && !!target)),
    queryFn: () => isImpersonating && client ? previewStatus({ data: { clientId: client.id } }) : statusFn(),
  });
  const consentsQ = useQuery({
    queryKey: ["legal-consents", user?.id],
    enabled: !!user?.id && !requiredOnly && !documentsOnly && !preview,
    queryFn: () => consentsFn(),
  });
  const consentFlight = useKeyedSingleFlight();

  if (requiredOnly) {
    // the gate only mounts this once the same query has answered
    const docs = (statusQ.data ?? []).filter((d) => requiredOnly.includes(d.document_id));
    return <Section title="Required to continue" docs={docs} gate />;
  }

  const documentList = (
    <QueryState query={statusQ} what="your documents" errorSize="inline" skeleton={<ListSkeleton rows={3} avatar={false} />}>
      {(docs) => {
        // The member-specific health and risk form owns its acknowledgements.
        const staff = documentsOnly && accountRole !== "member" && accountRole !== "client";
        const available = docs.filter((d) => !d.emergency_disabled && d.slug !== MEMBERSHIP_AGREEMENT_SLUG &&
          (!staff || d.audience === "everyone" || (SIGNUP_LEGAL_SLUGS as readonly string[]).includes(d.slug)));
        const asked = available.filter(isAsked);
        const accepted = (d: LegalDoc) => !!d.accepted_at || d.satisfied_by_prior_version;
        const pending = documentsOnly ? asked.filter((d) => !accepted(d)) : asked;
        const onFile = documentsOnly ? available.filter(accepted) : [];
        const other = available.filter((d) => !isAsked(d) && !d.is_optional_consent && (!documentsOnly || !accepted(d)));
        const consentDocs = available.filter((d) => d.is_optional_consent && (!documentsOnly || !accepted(d)));
        return (
          <div className="space-y-5">
            {pending.length > 0 && <Section title={documentsOnly ? "Needs your attention" : "Required"} docs={pending} />}
            {onFile.length > 0 && <Section title="On file" docs={onFile} />}
            {other.length > 0 && <Section title="Other documents" docs={other} readOnly={documentsOnly} />}
            {consentDocs.length > 0 && <Section title="Optional releases and consent" docs={consentDocs} />}
          </div>
        );
      }}
    </QueryState>
  );
  if (documentsOnly) return documentList;

  const toggleConsent = (key: string, granted: boolean) =>
    consentFlight.run(key, async () => {
      try {
        await setConsentFn({ data: { consent_key: key, granted } });
        await qc.invalidateQueries({ queryKey: ["legal-consents"] });
        qc.invalidateQueries({ queryKey: ["my-account-records"] });
        toast.success(granted ? "Consent given" : "Consent withdrawn");
      } catch (e) {
        toast.error(errorText(e, "Couldn't update that consent"));
      }
    });

  const Shell = bare ? "div" : Card;
  return (
    // bare: the Account section around it carries the "legal" anchor
    <Shell
      id={bare ? undefined : "legal"}
      className={bare ? "space-y-5" : "border-border bg-card p-6 space-y-5"}
    >
      {!bare && (
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-muted-foreground" />
          <h3 className="text-base font-semibold">Legal & safety</h3>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        Your agreements, policies and consents. Optional consents can be changed any time.
      </p>

      {!preview && <MyRequirementsSection />}

      {documentList}

      {!preview && <div className="space-y-2 border-t border-border/50 pt-4">
        <h4 className="text-sm font-semibold">Communication and marketing</h4>
        <p className="text-xs text-muted-foreground">
          Withdrawing marketing or testimonial consent does <strong>not</strong> affect required
          coaching communications.
        </p>
        <QueryState
          query={consentsQ}
          what="your consent choices"
          errorSize="inline"
          skeleton={<ListSkeleton rows={2} avatar={false} />}
        >
          {(consents) => (
            <div className="grid gap-2 sm:grid-cols-2">
              {OPTIONAL_CONSENTS.map((c) => {
                const cur = (consents as ConsentRow[]).find((x) => x.consent_key === c.key);
                return (
                  <div
                    key={c.key}
                    className="flex items-start justify-between gap-3 rounded-xl border border-border bg-muted/20 p-3"
                  >
                    <div className="space-y-0.5">
                      <div className="text-sm font-medium">{c.label}</div>
                      <div className="text-xs text-muted-foreground">{c.help}</div>
                    </div>
                    <Switch
                      checked={!!cur?.granted}
                      disabled={consentFlight.isBusy(c.key)}
                      onCheckedChange={(v) => void toggleConsent(c.key, v)}
                      aria-label={c.label}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </QueryState>
      </div>}

      {!preview && (
        <div className="border-t border-border/50 pt-4">
          <MyRecordsSection />
        </div>
      )}
    </Shell>
  );
}

function Section({ title, docs, gate, readOnly }: { title: string; docs: LegalDoc[]; gate?: boolean; readOnly?: boolean }) {
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold">{title}</h4>
      <div className="space-y-2">
        {docs.map((d) => (
          <DocRow key={d.document_id} doc={d} gate={gate} readOnly={readOnly} />
        ))}
      </div>
    </div>
  );
}

type DocState = "accepted" | "prior" | "needed" | "info" | "optional" | "active";

function docState(doc: LegalDoc, gate?: boolean): DocState {
  if (doc.accepted_at) return "accepted";
  if (doc.satisfied_by_prior_version) return "prior";
  if (gate || isAsked(doc)) return "needed";
  if (doc.is_optional_consent) return "optional";
  // shown for reading only: a requirement covers it and doesn't ask this person to accept it
  // (never a document anything gates on: those can always be accepted here)
  if (
    doc.requirement_asks === false &&
    !(SIGNUP_LEGAL_SLUGS as readonly string[]).includes(doc.slug)
  )
    return "info";
  return "active";
}

const STATE_WORD: Record<DocState, string> = {
  accepted: "Accepted",
  prior: "Accepted an earlier version",
  needed: "Needed",
  info: "For your information",
  optional: "Optional",
  active: "Active",
};

function StateWord({ state }: { state: DocState }) {
  const done = state === "accepted" || state === "prior";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 text-xs font-medium",
        done ? "text-success" : state === "needed" ? "text-warning" : "text-muted-foreground",
      )}
      data-legal-doc-state={state}
    >
      {done && <CheckCircle2 className="h-3.5 w-3.5" />}
      {state === "needed" && <Clock className="h-3.5 w-3.5" />}
      {STATE_WORD[state]}
    </span>
  );
}

function DocRow({ doc, gate, readOnly }: { doc: LegalDoc; gate?: boolean; readOnly?: boolean }) {
  const { accountRole } = useAuth();
  const dataSection = useRef<HTMLElement>(null);
  const [open, setOpen] = useState(false);
  const [checked, setChecked] = useState(false);
  const [typedName, setTypedName] = useState("");
  const acceptFn = useServerFn(recordAcceptance);
  const qc = useQueryClient();
  const state = docState(doc, gate);
  const isAccepted = state === "accepted" || state === "prior";
  const preview = useViewingAsClient();
  const privacyDocument = doc.slug === "privacy-policy";
  const athlete = accountRole === "client" || accountRole === "member";
  const canAccept = !preview && !readOnly && !isAccepted && state !== "info";
  const method: string = doc.version?.signature_method ?? "checkbox";
  const words = acceptanceWords(doc.title ?? "", method);
  const ready =
    !!doc.version &&
    (method !== "checkbox" || checked) &&
    (method !== "typed_name" || !!typedName.trim());

  const accept = useSingleFlight(async () => {
    if (!canAccept || !ready) return;
    try {
      await acceptFn({
        data: {
          document_id: doc.document_id,
          version_id: doc.version.id,
          context: "account_centre",
          signature_method: method,
          checkbox_checked: checked || method !== "checkbox",
          typed_name: typedName.trim() || null,
          // the server records its own copy of the words (acceptanceWords); this is the same text
          acknowledgement_text: words,
          user_agent: typeof navigator !== "undefined" ? navigator.userAgent : null,
        },
      });
      toast.success(`Accepted ${doc.title}`);
      qc.invalidateQueries({ queryKey: ["legal-status"] });
      qc.invalidateQueries({ queryKey: ["legal-history"] });
      qc.invalidateQueries({ queryKey: ["my-requirements"] });
      qc.invalidateQueries({ queryKey: ["my-account-records"] });
      setOpen(false);
    } catch (e) {
      toast.error(errorText(e, "Couldn't record your acceptance"));
    }
  });
  const saving = accept.pending;

  return (
    <div
      className="flex items-center justify-between gap-2 rounded-xl border border-border bg-muted/20 p-3"
      data-legal-doc={doc.slug}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <FileText className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <div className="break-words text-sm font-medium leading-snug">{doc.title}</div>
          {doc.version?.summary && (
            <div className="line-clamp-2 text-xs text-muted-foreground">{doc.version.summary}</div>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            {doc.version?.version_number != null && (
              <span>Version {doc.version.version_number}</span>
            )}
            <StateWord state={state} />
          </div>
        </div>
      </div>
      <Sheet
        open={open}
        onOpenChange={(next) => {
          if (!saving) {
            setOpen(next);
            if (next) {
              setChecked(false);
              setTypedName("");
            }
          }
        }}
      >
        <SheetTrigger asChild>
          <Button
            size="sm"
            className="h-10 shrink-0"
            variant={state === "needed" ? "default" : "outline"}
          >
            {isAccepted ? "Review" : canAccept ? "Review" : "Read"}
          </Button>
        </SheetTrigger>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 overflow-hidden border-l-0 p-0 sm:max-w-xl"
        >
          <SheetHeader className="shrink-0 border-b border-border/60 px-5 pb-3 pt-4">
            <SheetTitle className="text-lg leading-tight tracking-tight">{doc.title}</SheetTitle>
            <p className="text-xs text-muted-foreground">
              Version {doc.version?.version_number}
              {isAccepted
                ? " · Accepted"
                : state === "needed"
                  ? " · Required"
                  : state === "info"
                    ? " · For your information"
                    : ""}
            </p>
            {privacyDocument && !preview && <button type="button" className="w-fit min-h-9 text-xs font-medium text-muted-foreground underline underline-offset-4" onClick={() => dataSection.current?.scrollIntoView({ block: "start", behavior: "smooth" })}>Data permissions</button>}
          </SheetHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-7">
            {doc.version?.summary && (
              <p className="mb-5 border-b border-border/60 pb-4 text-sm leading-relaxed text-muted-foreground">
                {doc.version.summary}
              </p>
            )}
            {privacyDocument && !preview && (
              <section ref={dataSection} className="mt-6 space-y-3 border-t border-border pt-5" aria-label="Data permissions">
                <h3 className="text-base font-semibold">App features &amp; data permissions</h3>
                {athlete ? <AiConsentPanel compact /> : <AiConsentDetails />}
              </section>
            )}
            <div className={privacyDocument && !preview ? "mt-6 border-t pt-5" : undefined}><LegalDocumentBody body={doc.version?.body ?? ""} /></div>
          </div>
          <div className="shrink-0 border-t border-border/60 bg-background px-5 pt-3 pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] sm:px-7">
            {canAccept && (
              <div className="space-y-3">
                {method === "checkbox" && (
                  <label className="flex min-h-10 cursor-pointer items-start gap-3 text-sm leading-relaxed">
                    <Checkbox
                      checked={checked}
                      disabled={saving}
                      onCheckedChange={(v) => setChecked(!!v)}
                      className="mt-0.5 h-5 w-5 shrink-0"
                    />
                    <span>{words}</span>
                  </label>
                )}
                {method === "typed_name" && (
                  <div className="space-y-1.5">
                    <p className="text-sm leading-relaxed">{words}</p>
                    <label
                      htmlFor={`legal-name-${doc.document_id}`}
                      className="text-xs text-muted-foreground"
                    >
                      Your full name
                    </label>
                    <Input
                      id={`legal-name-${doc.document_id}`}
                      autoComplete="name"
                      className="h-11"
                      value={typedName}
                      disabled={saving}
                      onChange={(e) => setTypedName(e.target.value)}
                    />
                  </div>
                )}
                {method !== "checkbox" && method !== "typed_name" && (
                  <p className="text-sm leading-relaxed">{words}</p>
                )}
                <Button
                  onClick={() => void accept.run()}
                  loading={saving}
                  disabled={!ready}
                  className="h-12 w-full text-[15px] font-semibold"
                >
                  {`Accept ${doc.title}`}
                </Button>
              </div>
            )}
            {isAccepted && (
              <div className="text-xs text-muted-foreground">
                {doc.accepted_at
                  ? `Accepted ${new Date(doc.accepted_at).toLocaleString()}.`
                  : "You accepted an earlier version. This update didn't need a new acceptance."}
              </div>
            )}
            {state === "info" && (
              <div className="text-xs text-muted-foreground">
                For your information. Nothing to accept.
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
