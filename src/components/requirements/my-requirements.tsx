/**
 * The athlete's own requirements and records, in the portal's Account →
 * Privacy & data (ClientLegalSafety): what JF Effect still needs from them
 * that isn't a legal document (those are listed right there already), and
 * everything they've accepted or sent, as they accepted it.
 *
 * Both read the signed-in session ("my" server functions), so in a coach's
 * "View as client" they'd show the coach's own: they render nothing there.
 */
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { QueryState, ListSkeleton } from "@/components/loading";
import { useAuth } from "@/lib/auth";
import { useViewingAsClient } from "@/lib/client-impersonation";
import { useCoachingAgreement } from "@/components/coaching-agreement/agreement-context";
import { getMyAccountRecords, getMyRequirements } from "@/lib/requirements.functions";
import type { MyRequirement } from "@/lib/requirements/views";
import { AccountRecordsList, StatusChip, requirementLine, useRecordViewer } from "./requirement-ui";

/** The athlete's side only: legal documents are Legal & safety's own list, team items the team's account page. */
function relevant(items: readonly MyRequirement[]): MyRequirement[] {
  return items.filter((r) => r.live && r.source !== "legal_document" && r.kind === "client");
}

const isOpen = (r: MyRequirement) => r.status === "outstanding" || r.status === "awaiting_review";

const rowKey = (r: MyRequirement) => `${r.ruleId}:${r.occurrence?.id ?? ""}`;

/** What JF Effect still needs from the person (never a legal document; those are listed beside it). */
export function MyRequirementsSection() {
  const { user } = useAuth();
  const preview = useViewingAsClient();
  const fn = useServerFn(getMyRequirements);
  const q = useQuery({
    queryKey: ["my-requirements", user?.id],
    enabled: !!user?.id && !preview,
    queryFn: () => fn(),
    staleTime: 30_000,
  });
  if (preview || !user?.id) return null;
  return (
    <QueryState
      query={q}
      what="what's needed from you"
      errorSize="inline"
      skeleton={<ListSkeleton rows={2} avatar={false} />}
      isEmpty={(items) => relevant(items).length === 0}
      empty={null}
    >
      {(items) => <RequirementList items={relevant(items)} />}
    </QueryState>
  );
}

function RequirementList({ items }: { items: MyRequirement[] }) {
  const [showDone, setShowDone] = useState(false);
  const open = items.filter(isOpen);
  const done = items.filter((r) => !isOpen(r));
  const shown = open.length ? open : showDone ? done : [];
  return (
    <div className="space-y-2" data-my-requirements>
      <h4 className="text-sm font-semibold">Needed from you</h4>
      {open.length === 0 && (
        <p className="text-sm text-muted-foreground" data-my-requirements-done>
          You're all set.
          {done.length > 0 && !showDone && (
            <>
              {" "}
              <button
                type="button"
                className="inline-flex min-h-10 items-center font-medium text-foreground underline-offset-2 hover:underline"
                onClick={() => setShowDone(true)}
              >
                See what's done
              </button>
            </>
          )}
        </p>
      )}
      {shown.length > 0 && (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {shown.map((r) => (
            <RequirementRow key={rowKey(r)} r={r} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** Where the person goes to do it (or to see it, once it's done). */
type Target =
  | { kind: "sign" }
  | { kind: "agreement" }
  | { kind: "form"; formId: string }
  | { kind: "goals" }
  | { kind: "meet"; meet: string; onboard: boolean };

function targetOf(r: MyRequirement, canSignHere: boolean): Target | null {
  const open = isOpen(r);
  if (r.source === "coaching_agreement")
    return open && canSignHere ? { kind: "sign" } : { kind: "agreement" };
  // a form already sent in has nothing more to do on its page
  if (r.source === "native_form")
    return open && r.status === "outstanding" && r.sourceId
      ? { kind: "form", formId: r.sourceId }
      : null;
  if (r.legacyKey === "setup_goals") return { kind: "goals" };
  if ((r.legacyKey === "setup_competition" || r.legacyKey === "handling_terms") && r.occurrence) {
    return { kind: "meet", meet: r.occurrence.id, onboard: open };
  }
  return null;
}

function TargetLink({
  t,
  children,
  className,
}: {
  t: Exclude<Target, { kind: "sign" }>;
  children: ReactNode;
  className?: string;
}) {
  if (t.kind === "agreement")
    return (
      <Link to="/portal/account" hash="coaching-agreement" className={className}>
        {children}
      </Link>
    );
  if (t.kind === "form")
    return (
      <Link to="/portal/check-ins/$formId" params={{ formId: t.formId }} className={className}>
        {children}
      </Link>
    );
  if (t.kind === "goals")
    return (
      <Link to="/portal/goals-setup" className={className}>
        {children}
      </Link>
    );
  return (
    <Link
      to="/portal/competition"
      search={t.onboard ? { meet: t.meet, onboard: true } : { meet: t.meet }}
      className={className}
    >
      {children}
    </Link>
  );
}

const ACTION_LABEL: Record<Target["kind"], string> = {
  sign: "Sign",
  agreement: "Open",
  form: "Fill in",
  goals: "Fill in",
  meet: "Open",
};

function RequirementRow({ r }: { r: MyRequirement }) {
  const viewer = useRecordViewer(true);
  const agreement = useCoachingAgreement();
  const open = isOpen(r);
  const target = targetOf(r, agreement.needsSignature && agreement.canSign);
  // a signed Coaching Agreement opens its signed copy, word for word
  const record = !open && r.recordKind === "coaching_signature" && r.recordId ? r.recordId : null;
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-snug">
          {r.title}
          {r.occurrence && (
            <span className="font-normal text-muted-foreground"> · {r.occurrence.label}</span>
          )}
        </span>
        {r.description && open && (
          <span className="block text-xs text-muted-foreground">{r.description}</span>
        )}
        <span className="block text-xs text-muted-foreground">{personLine(r)}</span>
      </span>
      <StatusChip r={r} />
    </>
  );
  const rowClass = "flex min-h-11 min-w-0 flex-1 items-center gap-2 py-1 text-left";
  return (
    <li className="flex items-center gap-2 px-3 py-2" data-my-requirement={r.key}>
      {record ? (
        <button
          type="button"
          className={rowClass}
          onClick={() => viewer.open("coaching_signature", record)}
        >
          {body}
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      ) : target && target.kind !== "sign" && !open ? (
        <TargetLink t={target} className={rowClass}>
          {body}
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        </TargetLink>
      ) : (
        <div className={rowClass}>{body}</div>
      )}
      {open && target ? (
        target.kind === "sign" ? (
          <Button
            size="sm"
            variant="outline"
            className="h-10 shrink-0"
            onClick={() => agreement.openSignFlow()}
          >
            {ACTION_LABEL.sign}
          </Button>
        ) : (
          <TargetLink
            t={target}
            className={cn(buttonVariants({ variant: "outline", size: "sm" }), "h-10 shrink-0")}
          >
            {ACTION_LABEL[target.kind]}
          </TargetLink>
        )
      ) : null}
      {viewer.node}
    </li>
  );
}

/** The person's own words for a requirement: an exemption reads as "not needed", never as theirs. */
function personLine(r: MyRequirement): string {
  if (r.status === "exempt")
    return r.source === "coaching_agreement" && r.reason.startsWith("Signed outside")
      ? r.reason
      : "Not needed for you.";
  if (r.status === "awaiting_review") return "Sent in. Your coach is looking it over.";
  return requirementLine(r);
}

/** Everything the person has accepted or sent, as they accepted it (read-only). */
export function MyRecordsSection() {
  const { user } = useAuth();
  const preview = useViewingAsClient();
  const navigate = useNavigate();
  const fn = useServerFn(getMyAccountRecords);
  const q = useQuery({
    queryKey: ["my-account-records", user?.id],
    enabled: !!user?.id && !preview,
    queryFn: () => fn(),
    staleTime: 60_000,
  });
  if (preview || !user?.id) return null;
  return (
    <div className="space-y-2" data-my-records>
      <div>
        <h4 className="text-sm font-semibold">Your records</h4>
        <p className="text-xs text-muted-foreground">
          Everything you've accepted or sent us, as you accepted it.
        </p>
      </div>
      <QueryState
        query={q}
        what="your records"
        errorSize="inline"
        skeleton={<ListSkeleton rows={3} avatar={false} />}
      >
        {(records) => (
          <AccountRecordsList
            records={records}
            mine
            onOpenDocument={() => void navigate({ to: "/portal/documents" })}
          />
        )}
      </QueryState>
    </div>
  );
}
