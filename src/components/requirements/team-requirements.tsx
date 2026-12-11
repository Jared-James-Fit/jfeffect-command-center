/**
 * Team requirements on the admin side (src/lib/requirements): what JF Effect
 * asks everyone on the team to sign (the Team Agreement, the contractor
 * agreement), from three places:
 *   - TeamRequirementGate: before the admin app opens, only for a team
 *     document that's live, past its grace and set to "Required to continue".
 *     It fails open: loading, an error, a View as session, a team preview and
 *     the owner always get the app.
 *   - TeamAgreementsCard: the person's own account page (/admin/account#agreements).
 *   - TeamMemberAgreements / TeamMemberAgreementsSummary: the owner's view of
 *     one teammate on the Team page, with their engagement (employee or
 *     contractor), which decides whether the contractor agreement applies.
 *
 * Signing is always the person's own: the document's published text, the exact
 * words the server records (acceptanceWords, returned by getMyTeamDocument)
 * shown next to the box or the name field, and recordAcceptance.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronRight, FileSignature, ShieldCheck } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ErrorState, ListSkeleton, QueryState, CardSkeleton } from "@/components/loading";
import { LegalDocumentBody } from "@/components/legal/legal-document-body";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { useIsBusinessOwner } from "@/lib/business-owner";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { getPovSession, subscribePov } from "@/lib/pov/pov-store";
import { recordAcceptance } from "@/lib/legal.functions";
import {
  getMyAccountRecords,
  getMyRequirements,
  getMyTeamDocument,
  listPersonAccountRecords,
  listRequirementPeople,
  setTeamEngagement,
} from "@/lib/requirements.functions";
import type { MyRequirement } from "@/lib/requirements/views";
import { cn } from "@/lib/utils";
import {
  AccountRecordsList,
  PersonRequirements,
  StatusChip,
  requirementLine,
  useRecordViewer,
} from "./requirement-ui";

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The signed-in person's own requirements (the same key the portal's list uses). */
function useMyRequirements(enabled: boolean) {
  const { user } = useAuth();
  const fn = useServerFn(getMyRequirements);
  return useQuery({
    queryKey: ["my-requirements", user?.id],
    queryFn: () => fn(),
    enabled: enabled && !!user?.id,
    staleTime: 60_000,
  });
}

/** A team document this person can sign here: live, still needed, and one we can show. */
function signable(r: MyRequirement): boolean {
  return (
    r.kind === "team" &&
    r.live &&
    r.status === "outstanding" &&
    r.source === "legal_document" &&
    !!r.sourceId
  );
}

/** What locks the admin app: a team document past its grace, set to "Required to continue". */
function locks(r: MyRequirement): boolean {
  return signable(r) && r.blocking;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

const messageOf = (e: unknown): string =>
  e instanceof Error ? e.message : typeof e === "string" ? e : "";

function useRefreshAfterSigning() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ["my-requirements"] });
    void qc.invalidateQueries({ queryKey: ["my-account-records"] });
    void qc.invalidateQueries({ queryKey: ["requirement-people"] });
    void qc.invalidateQueries({ queryKey: ["legal-status"] });
  };
}

// ---------------------------------------------------------------------------
// Reading and signing one team document (shared by the gate and the account page)
// ---------------------------------------------------------------------------

function TeamDocumentSheet({
  documentId,
  title,
  open,
  onOpenChange,
  onSigned,
}: {
  documentId: string;
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSigned?: () => void;
}) {
  const fn = useServerFn(getMyTeamDocument);
  const q = useQuery({
    queryKey: ["my-team-document", documentId],
    queryFn: () => fn({ data: { documentId } }),
    enabled: open,
    staleTime: 60_000,
    retry: 1,
  });
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-xl"
        data-team-document-sheet
      >
        <SheetHeader className="shrink-0 border-b border-border pb-3 px-4 pt-4">
          <SheetTitle className="text-lg font-semibold leading-tight">
            {q.data?.title ?? title}
          </SheetTitle>
          {q.data && (
            <p className="text-xs text-muted-foreground">Version {q.data.version.number}</p>
          )}
        </SheetHeader>
        <QueryState
          query={q}
          what="this document"
          className="flex min-h-0 flex-1 flex-col"
          skeleton={<CardSkeleton lines={8} className="m-5" />}
        >
          {(doc) => (
            <TeamDocumentBody
              key={doc.version.id}
              doc={doc}
              onSigned={() => {
                onSigned?.();
                onOpenChange(false);
              }}
              onStale={() => void q.refetch()}
            />
          )}
        </QueryState>
      </SheetContent>
    </Sheet>
  );
}

type TeamDocument = Awaited<ReturnType<typeof getMyTeamDocument>>;

function TeamDocumentBody({
  doc,
  onSigned,
  onStale,
}: {
  doc: TeamDocument;
  onSigned: () => void;
  onStale: () => void;
}) {
  const { preview } = useAuth();
  const accept = useServerFn(recordAcceptance);
  const refresh = useRefreshAfterSigning();
  const method = doc.version.signatureMethod;
  const typed = method === "typed_name";
  const shownOnly = method === "link_only";
  const [checked, setChecked] = useState(false);
  const [name, setName] = useState("");
  const ready = typed ? name.trim().length >= 2 : shownOnly ? true : checked;

  const sign = useSingleFlight(async () => {
    if (!ready) return;
    try {
      await accept({
        data: {
          document_id: doc.documentId,
          version_id: doc.version.id,
          context: "agreement",
          signature_method: method as "checkbox" | "typed_name" | "signature" | "link_only",
          // A box (or a version signed another way, accepted with the box here); a name; or "I was shown".
          checkbox_checked: !typed && !shownOnly,
          typed_name: typed ? name.trim() : null,
          acknowledgement_text: doc.words,
        },
      });
      toast.success(typed ? `Signed ${doc.title}` : `Accepted ${doc.title}`);
      refresh();
      onSigned();
    } catch (e) {
      const message = messageOf(e);
      if (/updated or is unavailable/i.test(message)) {
        toast.error("This document was just updated. Read the new version, then sign it.");
        onStale();
        return;
      }
      toast.error(message || "Couldn't record that. Try again.");
    }
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-5 sm:px-7">
        {doc.version.summary && (
          <p className="mb-5 border-b border-border pb-4 text-sm leading-relaxed text-muted-foreground">
            {doc.version.summary}
          </p>
        )}
        <LegalDocumentBody body={doc.version.body} />
      </div>
      <div className="shrink-0 space-y-3 border-t border-border bg-background px-5 pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] pt-3 sm:px-7">
        {typed ? (
          <div className="space-y-2">
            <p className="text-sm leading-relaxed" data-acceptance-words>
              {doc.words}
            </p>
            <Label htmlFor="team-sign-name" className="text-xs text-muted-foreground">
              Your full legal name
            </Label>
            <Input
              id="team-sign-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              maxLength={200}
              disabled={sign.pending || !!preview}
              className="h-11"
            />
          </div>
        ) : shownOnly ? (
          <p className="text-sm leading-relaxed" data-acceptance-words>
            {doc.words}
          </p>
        ) : (
          <label className="flex min-h-10 cursor-pointer items-start gap-3 text-sm leading-relaxed">
            <Checkbox
              checked={checked}
              disabled={sign.pending || !!preview}
              onCheckedChange={(v) => setChecked(v === true)}
              className="mt-0.5 h-5 w-5 shrink-0"
            />
            <span data-acceptance-words>{doc.words}</span>
          </label>
        )}
        {preview ? (
          <p className="text-xs text-muted-foreground">
            You're previewing a team member's view, so nothing can be signed here.
          </p>
        ) : (
          <Button
            className="h-12 w-full text-[15px] font-semibold"
            disabled={!ready}
            loading={sign.pending}
            onClick={() => void sign.run()}
          >
            {typed ? "Sign" : shownOnly ? "I've read it" : "Accept"}
          </Button>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// The gate
// ---------------------------------------------------------------------------

/**
 * Before the admin app: a team document marked "Required to continue" that's
 * live and past its grace. Everything else (loading, an error, nothing
 * blocking, a View as session, a team preview, the owner) is the app itself.
 */
export function TeamRequirementGate({ children }: { children: ReactNode }) {
  const { user, preview, coachPov } = useAuth();
  const { client } = useClientImpersonation();
  const pov = useSyncExternalStore(subscribePov, getPovSession, () => null);
  const owner = useIsBusinessOwner();
  const skip = !user?.id || !!preview || !!coachPov || !!client || !!pov || owner === true;
  const q = useMyRequirements(!skip);
  if (skip || !q.data) return <>{children}</>;
  const blocking = q.data.filter(locks);
  if (!blocking.length) return <>{children}</>;
  return <TeamSignOffScreen items={blocking} />;
}

function TeamSignOffScreen({ items }: { items: MyRequirement[] }) {
  const { signOut } = useAuth();
  const [open, setOpen] = useState<MyRequirement | null>(null);
  const one = items.length === 1;
  const leave = useSingleFlight(async () => {
    try {
      await signOut();
    } finally {
      window.location.assign("/auth");
    }
  });
  return (
    <main
      className="min-h-[100dvh] bg-background px-4 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] pt-[calc(env(safe-area-inset-top)+2rem)]"
      data-team-requirement-gate
    >
      <div className="mx-auto max-w-lg space-y-5">
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <ShieldCheck className="h-4 w-4" /> JF Effect team
        </div>
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">
            {one ? "Sign your team agreement" : "Sign your team agreements"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {one ? "It needs your signature" : "They need your signature"} before you can use the
            app. Read {one ? "it" : "each one"} in full first.
          </p>
        </div>
        <ul className="divide-y divide-border rounded-2xl border border-border">
          {items.map((r, i) => (
            <li
              key={`${r.ruleId}:${r.occurrence?.id ?? ""}`}
              className="flex flex-wrap items-center gap-3 px-4 py-3"
              data-team-gate-item={r.key}
            >
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium leading-snug">{r.title}</p>
                {r.description && <p className="text-xs text-muted-foreground">{r.description}</p>}
                <StatusChip r={r} className="mt-1" />
              </div>
              <Button
                variant={i === 0 ? "default" : "outline"}
                className="min-h-10 shrink-0"
                onClick={() => setOpen(r)}
              >
                Review and sign
              </Button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
          <a
            href="mailto:support@jfeffect.com"
            className="inline-flex min-h-10 items-center text-sm text-muted-foreground underline"
          >
            Contact support
          </a>
          <Button
            variant="ghost"
            size="sm"
            className="min-h-10"
            loading={leave.pending}
            onClick={() => void leave.run()}
          >
            Sign out
          </Button>
        </div>
      </div>
      {open?.sourceId && (
        <TeamDocumentSheet
          documentId={open.sourceId}
          title={open.title}
          open
          onOpenChange={(v) => !v && setOpen(null)}
        />
      )}
    </main>
  );
}

// ---------------------------------------------------------------------------
// The person's own account page
// ---------------------------------------------------------------------------

/** The signed-in team member's own agreements: what's needed, and what's on record. Nothing when nothing applies. */
export function TeamAgreementsCard() {
  const { user } = useAuth();
  const { client } = useClientImpersonation();
  const recordsFn = useServerFn(getMyAccountRecords);
  const off = !user?.id || !!client;
  const reqs = useMyRequirements(!off);
  const records = useQuery({
    queryKey: ["my-account-records", user?.id],
    queryFn: () => recordsFn(),
    enabled: !off,
    staleTime: 60_000,
  });
  const [signing, setSigning] = useState<MyRequirement | null>(null);
  const viewer = useRecordViewer(true);

  const items = (reqs.data ?? []).filter((r) => r.kind === "team" && r.live);
  const teamRecords = (records.data ?? []).filter((r) => r.team);
  const reqsFailed = reqs.isError && !reqs.data;
  const recordsFailed = records.isError && !records.data;
  // Wait for both before deciding there's nothing (the owner usually has nothing here).
  const settled = !(reqs.isPending && !reqsFailed) && !(records.isPending && !recordsFailed);
  const shown =
    !off && settled && (items.length > 0 || teamRecords.length > 0 || reqsFailed || recordsFailed);

  // A reminder opens /admin/account#agreements: the card arrives after the page, so bring it into view then.
  const scrolled = useRef(false);
  const cardRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (
      !shown ||
      scrolled.current ||
      typeof window === "undefined" ||
      window.location.hash !== "#agreements"
    )
      return;
    scrolled.current = true;
    cardRef.current?.scrollIntoView({ block: "start" });
  }, [shown]);

  if (!shown) return null;

  const open = items.filter((r) => r.status === "outstanding" || r.status === "awaiting_review");
  const done = items.filter((r) => !open.includes(r));

  return (
    <Card ref={cardRef} className="scroll-mt-24 space-y-4 p-6" data-team-agreements>
      <div className="space-y-1">
        <div className="flex items-center gap-2">
          <FileSignature className="h-4 w-4 text-muted-foreground" />
          <h3 className="text-base font-semibold">Team agreements</h3>
        </div>
        <p className="text-sm text-muted-foreground">
          What JF Effect asks everyone on the team to sign, and what you've signed.
        </p>
      </div>

      {reqsFailed ? (
        <ErrorState
          error={reqs.error}
          what="your agreements"
          size="inline"
          onRetry={() => reqs.refetch()}
          retrying={reqs.isFetching}
        />
      ) : items.length > 0 ? (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {[...open, ...done].map((r) => {
            const canSign = signable(r);
            const canOpen = !canSign && !!r.recordId && r.recordKind === "legal_acceptance";
            return (
              <li
                key={`${r.ruleId}:${r.occurrence?.id ?? ""}`}
                className="flex flex-wrap items-center gap-2 px-3 py-2"
                data-team-agreement-row={r.key}
              >
                <button
                  type="button"
                  className="min-h-10 min-w-0 flex-1 py-1 text-left disabled:cursor-default"
                  disabled={!canOpen && !canSign}
                  onClick={() =>
                    canSign
                      ? setSigning(r)
                      : canOpen
                        ? viewer.open(r.recordKind, r.recordId)
                        : undefined
                  }
                >
                  <span className="block text-sm font-medium leading-snug">{r.title}</span>
                  <span className="block text-xs text-muted-foreground">{requirementLine(r)}</span>
                </button>
                <StatusChip r={r} />
                {canSign ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-10 shrink-0"
                    onClick={() => setSigning(r)}
                  >
                    Review and sign
                  </Button>
                ) : canOpen ? (
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {(teamRecords.length > 0 || recordsFailed) && (
        <div className="space-y-2">
          <h4 className="text-sm font-semibold">On record</h4>
          {recordsFailed ? (
            <ErrorState
              error={records.error}
              what="your records"
              size="inline"
              onRetry={() => records.refetch()}
              retrying={records.isFetching}
            />
          ) : (
            <AccountRecordsList records={teamRecords} mine />
          )}
        </div>
      )}

      {viewer.node}
      {signing?.sourceId && (
        <TeamDocumentSheet
          documentId={signing.sourceId}
          title={signing.title}
          open
          onOpenChange={(v) => !v && setSigning(null)}
        />
      )}
    </Card>
  );
}

// ---------------------------------------------------------------------------
// The owner's view of one teammate (Team page)
// ---------------------------------------------------------------------------

type Engagement = "employee" | "contractor";

/** Their engagement, read through the owner's own login (organization_members: org admins read their team). */
function useEngagement(userId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["team-engagement", userId],
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<{ onTeam: boolean; engagement: Engagement | null }> => {
      // `engagement` is newer than the generated types (20271206090000_unified_requirements.sql).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const db = supabase as any;
      const { data: org, error: orgError } = await db.rpc("jf_org_id");
      if (orgError) throw orgError;
      const { data, error } = await db
        .from("organization_members")
        .select("engagement")
        .eq("org_id", org)
        .eq("user_id", userId)
        .maybeSingle();
      if (error) throw error;
      const e = data?.engagement;
      return { onTeam: !!data, engagement: e === "employee" || e === "contractor" ? e : null };
    },
  });
}

function usePeopleFor(userId: string) {
  const { user } = useAuth();
  const fn = useServerFn(listRequirementPeople);
  return useQuery({
    // Under ["requirement-people"], so every requirements screen's refresh reaches it.
    queryKey: ["requirement-people", user?.id, "team-member", userId],
    queryFn: () => fn({ data: { userId } }),
    enabled: !!user?.id,
    staleTime: 30_000,
  });
}

const ENGAGEMENT_WORD: Record<Engagement | "none", string> = {
  employee: "Employee",
  contractor: "Contractor",
  none: "Not set",
};

function EngagementSelect({
  userId,
  name,
  canManage,
  onChanged,
}: {
  userId: string;
  name: string;
  canManage: boolean;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const setFn = useServerFn(setTeamEngagement);
  const q = useEngagement(userId, canManage);
  const save = useSingleFlight(async (next: Engagement | "none") => {
    try {
      await setFn({ data: { userId, engagement: next === "none" ? null : next } });
      toast.success(`${firstName(name)}: ${ENGAGEMENT_WORD[next]}`);
      await qc.invalidateQueries({ queryKey: ["team-engagement", userId] });
      onChanged();
    } catch (e) {
      toast.error(messageOf(e) || "Couldn't save that");
    }
  });
  if (!canManage) return null;
  // "" shows the placeholder (unread, or it couldn't be read), never a guessed value.
  const value = q.data ? (q.data.engagement ?? "none") : "";
  return (
    <div className="space-y-2" data-team-engagement>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <Label htmlFor={`engagement-${userId}`} className="text-sm font-semibold">
            Engagement
          </Label>
          <p className="text-xs text-muted-foreground">
            Decides which team agreements apply: contractors are asked for the contractor agreement.
          </p>
        </div>
        <Select
          value={value}
          onValueChange={(v) => void save.run(v as Engagement | "none")}
          disabled={save.pending || q.isPending || (!!q.data && !q.data.onTeam)}
        >
          <SelectTrigger
            id={`engagement-${userId}`}
            className="h-10 w-40 shrink-0"
            aria-label={`${firstName(name)}'s engagement`}
          >
            <SelectValue placeholder={q.isPending ? "Loading…" : "Choose"} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="employee">Employee</SelectItem>
            <SelectItem value="contractor">Contractor</SelectItem>
            <SelectItem value="none">Not set</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {q.isError && (
        <ErrorState
          error={q.error}
          what="their engagement"
          size="inline"
          onRetry={() => q.refetch()}
          retrying={q.isFetching}
        />
      )}
      {q.data && !q.data.onTeam && (
        <p className="text-xs text-muted-foreground">
          They aren't on the team list yet, so this can't be set.
        </p>
      )}
    </div>
  );
}

/**
 * One teammate's team agreements for the owner: their engagement, what's
 * needed with the owner's actions (remind, ask with a due date, exempt), and
 * what they've signed. Client items stay on their client account.
 */
export function TeamMemberAgreements({
  userId,
  name,
  clientId,
}: {
  userId: string;
  name: string;
  clientId?: string | null;
}) {
  const qc = useQueryClient();
  const people = usePeopleFor(userId);
  const recordsFn = useServerFn(listPersonAccountRecords);
  const records = useQuery({
    queryKey: ["requirement-people-records", "team-member", userId],
    queryFn: () => recordsFn({ data: { userId } }),
    staleTime: 60_000,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["requirement-people"] });
    void qc.invalidateQueries({ queryKey: ["requirement-people-records", "team-member", userId] });
  };
  const first = firstName(name);
  return (
    <div className="space-y-4" data-team-member-agreements>
      {people.data?.canManage && (
        <Card className="p-4">
          <EngagementSelect userId={userId} name={name} canManage onChanged={refresh} />
        </Card>
      )}
      <Card className="space-y-3 p-4">
        <div>
          <h3 className="text-base font-semibold">Team agreements</h3>
          <p className="text-xs text-muted-foreground">
            What {first} is asked to sign as part of the team. Client items stay on their client
            account.
          </p>
        </div>
        <QueryState
          query={people}
          what={`${first}'s agreements`}
          errorSize="inline"
          skeleton={<ListSkeleton rows={2} avatar={false} />}
        >
          {(data) => {
            const row = data.people.find((p) => p.userId === userId);
            const items = (row?.items ?? []).filter((r) => r.kind === "team");
            return (
              <PersonRequirements
                person={{ userId, clientId: row?.clientId ?? clientId ?? null, name }}
                items={items}
                canManage={data.canManage}
                onChanged={refresh}
                empty={
                  <p className="text-sm text-muted-foreground">
                    No team agreements apply to {first} right now.
                  </p>
                }
              />
            );
          }}
        </QueryState>
      </Card>
      <Card className="space-y-3 p-4">
        <h3 className="text-base font-semibold">On record</h3>
        <QueryState
          query={records}
          what={`${first}'s records`}
          errorSize="inline"
          skeleton={<ListSkeleton rows={2} avatar={false} />}
        >
          {(rows) => {
            const team = rows.filter((r) => r.team || r.kind === "monthly_reminder");
            return team.length ? (
              <AccountRecordsList records={team} />
            ) : (
              <p className="text-sm text-muted-foreground">
                {first} hasn't signed a team agreement yet.
              </p>
            );
          }}
        </QueryState>
      </Card>
    </div>
  );
}

/** One line for a teammate's Summary: where their team agreements stand. */
export function TeamMemberAgreementsSummary({
  userId,
  name,
  onOpen,
}: {
  userId: string;
  name: string;
  onOpen: () => void;
}) {
  const people = usePeopleFor(userId);
  const row = people.data?.people.find((p) => p.userId === userId);
  const items = (row?.items ?? []).filter((r) => r.kind === "team" && r.live);
  const needed = items.filter((r) => r.status === "outstanding").length;
  const words =
    people.isError && !people.data
      ? "Couldn't load them"
      : !people.data
        ? "Checking…"
        : !items.length
          ? `None apply to ${firstName(name)} right now`
          : needed
            ? `${needed} needed`
            : "All signed";
  return (
    <Card
      className="flex flex-wrap items-center justify-between gap-3 p-4"
      data-team-agreements-summary
    >
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">Team agreements</p>
        <p className={cn("text-sm font-semibold", needed > 0 && "text-warning")}>{words}</p>
      </div>
      <Button size="sm" variant="outline" className="min-h-10" onClick={onOpen}>
        Open
      </Button>
    </Card>
  );
}
