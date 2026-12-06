/**
 * Shared pieces for the unified requirements (src/lib/requirements): the
 * status of one requirement, one person's list with the owner's actions, and
 * the record viewers. Used by Forms → Agreements, a client's Forms card, the
 * portal's Legal & safety and the team's own account page.
 */
import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CheckCircle2, ChevronRight, Clock, MoreHorizontal, ShieldOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { LegalDocumentBody } from "@/components/legal/legal-document-body";
import { AgreementRecordViewer } from "@/components/coaching-agreement/agreement-record-viewer";
import { useSingleFlight } from "@/hooks/use-load-phase";
import { cn } from "@/lib/utils";
import { STATUS_WORD, type RequirementStatus } from "@/lib/requirements/engine";
import {
  assignRequirement,
  cancelRequirementAssignment,
  exemptRequirement,
  getMyAcceptanceRecord,
  getPersonAcceptanceRecord,
  revokeRequirementExemption,
  sendRequirementReminder,
} from "@/lib/requirements.functions";
import type { MyRequirement, StaffRequirement } from "@/lib/requirements/views";

type AnyRequirement = MyRequirement | StaffRequirement;

const dayFmt = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" });
export const fmtDay = (iso: string | null | undefined) => (iso ? dayFmt.format(new Date(iso)) : "");

/** What a requirement is waiting on, in a word, with a colour only when it means something. */
export function statusWord(r: Pick<AnyRequirement, "status" | "versionLabel" | "blocking" | "dueAt">): { word: string; tone: "done" | "attention" | "late" | "quiet" } {
  const s = r.status as RequirementStatus;
  if (s === "complete") return { word: "Done", tone: "done" };
  if (s === "complete_prior") return { word: r.versionLabel ? `Accepted ${r.versionLabel}` : STATUS_WORD.complete_prior, tone: "done" };
  if (s === "exempt") return { word: "Exempt", tone: "quiet" };
  if (s === "not_live") return { word: "Not live", tone: "quiet" };
  if (s === "awaiting_review") return { word: "Needs review", tone: "attention" };
  const late = r.blocking || (!!r.dueAt && new Date(r.dueAt).getTime() < Date.now());
  return { word: late ? "Overdue" : "Needed", tone: late ? "late" : "attention" };
}

export function StatusChip({ r, className }: { r: Pick<AnyRequirement, "status" | "versionLabel" | "blocking" | "dueAt">; className?: string }) {
  const { word, tone } = statusWord(r);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs font-medium",
        tone === "done" && "text-success",
        tone === "attention" && "text-warning",
        tone === "late" && "text-destructive",
        tone === "quiet" && "text-muted-foreground",
        className,
      )}
      data-requirement-status={r.status}
    >
      {tone === "done" && <CheckCircle2 className="h-3.5 w-3.5" />}
      {tone === "quiet" && r.status === "exempt" && <ShieldOff className="h-3.5 w-3.5" />}
      {(tone === "attention" || tone === "late") && <Clock className="h-3.5 w-3.5" />}
      {word}
    </span>
  );
}

/** One line under a requirement: why it's in this state, and when. */
export function requirementLine(r: AnyRequirement): string {
  const parts = [r.reason];
  if (r.doneAt && (r.status === "complete" || r.status === "complete_prior" || r.status === "awaiting_review")) parts.push(fmtDay(r.doneAt));
  else if (r.dueAt && r.status === "outstanding") parts.push(`Due ${fmtDay(r.dueAt)}`);
  return parts.filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------------------
// Records
// ---------------------------------------------------------------------------

type AcceptanceView = Awaited<ReturnType<typeof getMyAcceptanceRecord>>;

function AcceptanceBody({ rec }: { rec: AcceptanceView }) {
  return (
    <div className="space-y-3 text-sm">
      <p className="text-muted-foreground">
        {rec.version != null ? `Version ${rec.version} · ` : ""}
        {rec.method === "typed_name" ? `Signed as ${rec.typedName ?? "their name"}` : "Accepted"} · {new Date(rec.acceptedAt).toLocaleString()}
        {rec.revokedAt ? ` · Withdrawn ${fmtDay(rec.revokedAt)}` : ""}
      </p>
      {rec.acknowledgement && <p className="rounded-lg bg-muted p-3 whitespace-pre-wrap">{rec.acknowledgement}</p>}
      <details>
        <summary className="cursor-pointer font-medium">The text as accepted</summary>
        <div className="mt-2 max-h-[50dvh] overflow-y-auto rounded-lg border border-border p-3">
          {rec.text ? <LegalDocumentBody body={rec.text} /> : <p className="text-muted-foreground">No copy of the text was kept with this record.</p>}
        </div>
      </details>
    </div>
  );
}

/** One acceptance, word for word: the person's own (`mine`) or one staff may see. */
export function AcceptanceRecordDialog({ id, mine, onClose }: { id: string; mine?: boolean; onClose: () => void }) {
  const own = useServerFn(getMyAcceptanceRecord);
  const staff = useServerFn(getPersonAcceptanceRecord);
  const q = useQuery({
    queryKey: ["requirement-acceptance-record", mine ? "mine" : "staff", id],
    queryFn: () => (mine ? own({ data: { id } }) : staff({ data: { id } })),
    staleTime: 60_000,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{q.data?.title ?? "Acceptance record"}</DialogTitle>
        </DialogHeader>
        {q.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading the record…</p>
        ) : q.isError ? (
          <Button variant="outline" onClick={() => void q.refetch()}>Couldn't load it · Try again</Button>
        ) : q.data ? (
          <AcceptanceBody rec={q.data} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** Opens what a requirement's record is: an acceptance, or a signed Coaching Agreement. */
export function useRecordViewer(mine?: boolean) {
  const [open, setOpen] = useState<{ kind: string; id: string } | null>(null);
  const node: ReactNode = !open ? null : open.kind === "legal_acceptance" ? (
    <AcceptanceRecordDialog id={open.id} mine={mine} onClose={() => setOpen(null)} />
  ) : open.kind === "coaching_signature" ? (
    <AgreementRecordViewer signatureId={open.id} open onOpenChange={(v) => !v && setOpen(null)} />
  ) : null;
  return { open: (kind: string | null, id: string | null) => kind && id && setOpen({ kind, id }), node };
}

// ---------------------------------------------------------------------------
// One person's requirements, for staff (the owner can act on them)
// ---------------------------------------------------------------------------

type Person = { userId: string; clientId: string | null; name: string };

export function PersonRequirements({
  person,
  items,
  canManage,
  onChanged,
  onOpenItem,
  empty,
}: {
  person: Person;
  items: StaffRequirement[];
  canManage: boolean;
  onChanged: () => void;
  /** Where to take staff for something that isn't a record (Goals & Setup, a form). */
  onOpenItem?: (r: StaffRequirement) => void;
  empty?: ReactNode;
}) {
  const viewer = useRecordViewer(false);
  const [exempting, setExempting] = useState<StaffRequirement | null>(null);
  const [assigning, setAssigning] = useState<StaffRequirement | null>(null);
  const remindFn = useServerFn(sendRequirementReminder);
  const cancelFn = useServerFn(cancelRequirementAssignment);
  const revokeFn = useServerFn(revokeRequirementExemption);
  const remind = useSingleFlight(async () => {
    try {
      const res = await remindFn({ data: { userId: person.userId } });
      toast.success(res.sent ? `Reminded ${person.name}` : `${person.name} has no device for reminders yet`);
      onChanged();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't send the reminder");
    }
  });
  const act = useSingleFlight(async (fn: () => Promise<unknown>, done: string) => {
    try {
      await fn();
      toast.success(done);
      onChanged();
    } catch (e: any) {
      toast.error(e?.message ?? "That didn't work");
    }
  });
  const visible = items.filter((r) => r.live || canManage);
  const open = visible.filter((r) => r.live && r.status === "outstanding");
  if (!visible.length) return <>{empty ?? <p className="text-sm text-muted-foreground">Nothing applies to {person.name} right now.</p>}</>;
  return (
    <div className="space-y-2" data-person-requirements>
      <ul className="divide-y divide-border rounded-xl border border-border">
        {visible.map((r) => {
          const key = `${r.ruleId}:${r.occurrence?.id ?? ""}`;
          const canOpen = !!r.recordId && (r.recordKind === "legal_acceptance" || r.recordKind === "coaching_signature");
          return (
            <li key={key} className="flex items-center gap-2 px-3 py-2" data-requirement-row={r.key}>
              <button
                type="button"
                className="min-w-0 flex-1 py-1 text-left disabled:cursor-default"
                disabled={!canOpen && !onOpenItem}
                onClick={() => (canOpen ? viewer.open(r.recordKind, r.recordId) : onOpenItem?.(r))}
              >
                <span className="block text-sm font-medium leading-snug">
                  {r.title}
                  {r.occurrence && <span className="font-normal text-muted-foreground"> · {r.occurrence.label}</span>}
                </span>
                <span className="block text-xs text-muted-foreground">{requirementLine(r)}</span>
                {canManage && r.exemption?.note && <span className="block text-xs text-muted-foreground">Your note: {r.exemption.note}</span>}
                {canManage && r.assignmentNote && <span className="block text-xs text-muted-foreground">Note: {r.assignmentNote}</span>}
              </button>
              <StatusChip r={r} />
              {canOpen && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
              {canManage && !r.managed && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label={`Manage ${r.title}`}>
                      <MoreHorizontal className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => setAssigning(r)}>{r.assigned ? "Change due date" : "Ask with a due date"}</DropdownMenuItem>
                    {r.assigned && (
                      <DropdownMenuItem onClick={() => void act.run(() => cancelFn({ data: { ruleId: r.ruleId, userId: person.userId } }), "No longer asked")}>
                        Stop asking
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    {r.status === "exempt" ? (
                      <DropdownMenuItem onClick={() => void act.run(() => revokeFn({ data: { ruleId: r.ruleId, userId: person.userId } }), "Exemption removed")}>
                        Remove exemption
                      </DropdownMenuItem>
                    ) : r.status === "outstanding" ? (
                      <DropdownMenuItem onClick={() => setExempting(r)}>Exempt {person.name.split(" ")[0]}…</DropdownMenuItem>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </li>
          );
        })}
      </ul>
      {canManage && open.length > 0 && (
        <Button variant="outline" size="sm" loading={remind.pending} onClick={() => void remind.run()}>
          Remind {person.name.split(" ")[0]}
        </Button>
      )}
      {viewer.node}
      {exempting && <ExemptDialog person={person} r={exempting} onClose={() => setExempting(null)} onDone={onChanged} />}
      {assigning && <AssignDialog person={person} ruleId={assigning.ruleId} title={assigning.title} dueAt={assigning.dueAt} onClose={() => setAssigning(null)} onDone={onChanged} />}
    </div>
  );
}

export function ExemptDialog({ person, r, onClose, onDone }: { person: Person; r: { ruleId: string; title: string }; onClose: () => void; onDone: () => void }) {
  const fn = useServerFn(exemptRequirement);
  const [kind, setKind] = useState<"signed_elsewhere" | "not_applicable">("not_applicable");
  const [note, setNote] = useState("");
  const save = useSingleFlight(async () => {
    try {
      await fn({ data: { ruleId: r.ruleId, userId: person.userId, kind, note } });
      toast.success(`${person.name} won't be asked for ${r.title}`);
      onDone();
      onClose();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save that");
    }
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Don't ask {person.name} for {r.title}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          This is your decision, kept on their record with your reason. It never counts as them accepting anything, and it ends when a new version asks everyone again.
        </p>
        <RadioGroup value={kind} onValueChange={(v) => setKind(v as typeof kind)} className="space-y-2">
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem value="not_applicable" className="mt-0.5" /> It doesn't apply to them
          </label>
          <label className="flex items-start gap-2 text-sm">
            <RadioGroupItem value="signed_elsewhere" className="mt-0.5" /> They signed it outside the app (file the copy in their Documents)
          </label>
        </RadioGroup>
        <div className="space-y-1">
          <Label htmlFor="exempt-note">Why</Label>
          <Textarea id="exempt-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Signed on paper Nov 3, copy in their Documents" />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!note.trim()} loading={save.pending} onClick={() => void save.run()}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AssignDialog({ person, ruleId, title, dueAt, onClose, onDone }: { person: Person; ruleId: string; title: string; dueAt?: string | null; onClose: () => void; onDone: () => void }) {
  const fn = useServerFn(assignRequirement);
  const [due, setDue] = useState(dueAt ? dueAt.slice(0, 10) : "");
  const [note, setNote] = useState("");
  const save = useSingleFlight(async () => {
    try {
      await fn({ data: { ruleId, userId: person.userId, dueAt: due ? new Date(`${due}T23:59:00`).toISOString() : null, note: note.trim() || null } });
      toast.success(`${person.name} was asked for ${title}`);
      onDone();
      onClose();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't save that");
    }
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Ask {person.name} for {title}</DialogTitle>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">They get one notification, and it waits in their account until it's done.</p>
        <div className="space-y-1">
          <Label htmlFor="assign-due">Due (optional)</Label>
          <Input id="assign-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label htmlFor="assign-note">Note for your records (optional)</Label>
          <Input id="assign-note" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={save.pending} onClick={() => void save.run()}>Ask</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// The account file: everything on record, read-only
// ---------------------------------------------------------------------------

export type AccountRecordRow = import("@/lib/requirements/views").AccountRecord;

const recordTime = new Intl.DateTimeFormat(undefined, {
  year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short",
});

const RECORD_GROUP: Record<AccountRecordRow["kind"], string> = {
  legal_acceptance: "Agreements and policies",
  coaching_signature: "Agreements and policies",
  form_submission: "Forms",
  consent: "Consent choices",
  ai_consent: "AI data permission",
  monthly_reminder: "Personal-use acknowledgements",
  document: "Documents",
};

export function AccountRecordsList({
  records,
  mine,
  onOpenForm,
  onOpenDocument,
}: {
  records: AccountRecordRow[];
  mine?: boolean;
  onOpenForm?: (id: string) => void;
  onOpenDocument?: (id: string) => void;
}) {
  const viewer = useRecordViewer(mine);
  const [showAll, setShowAll] = useState(false);
  if (!records.length) return <p className="text-sm text-muted-foreground">Nothing on record yet.</p>;
  const groups = new Map<string, AccountRecordRow[]>();
  for (const r of records) {
    const g = RECORD_GROUP[r.kind];
    groups.set(g, [...(groups.get(g) ?? []), r]);
  }
  return (
    <div className="space-y-4" data-account-records>
      {[...groups.entries()].map(([group, rows]) => {
        const shown = showAll ? rows : rows.slice(0, 6);
        return (
          <section key={group} className="space-y-1">
            <h4 className="text-xs font-semibold text-muted-foreground">{group}</h4>
            <ul className="divide-y divide-border rounded-xl border border-border">
              {shown.map((r) => {
                const opens =
                  r.kind === "legal_acceptance" || r.kind === "coaching_signature"
                    ? () => viewer.open(r.kind, r.id)
                    : r.kind === "form_submission" && onOpenForm
                      ? () => onOpenForm(r.id)
                      : r.kind === "document" && onOpenDocument
                        ? () => onOpenDocument(r.id)
                        : null;
                return (
                  <li key={`${r.kind}:${r.id}`}>
                    <button type="button" disabled={!opens} onClick={() => opens?.()} className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left disabled:cursor-default">
                      <span className="min-w-0 flex-1">
                        <span className={cn("block text-sm font-medium", r.revoked && "line-through text-muted-foreground")}>{r.title}</span>
                        <span className="block text-xs text-muted-foreground">{r.detail} · <time dateTime={r.at}>{recordTime.format(new Date(r.at))}</time>{r.revoked ? " · Revoked" : ""}</span>
                      </span>
                      {opens && <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />}
                    </button>
                  </li>
                );
              })}
            </ul>
            {!showAll && rows.length > 6 && (
              <Button variant="ghost" size="sm" onClick={() => setShowAll(true)}>Show all {rows.length}</Button>
            )}
          </section>
        );
      })}
      {viewer.node}
    </div>
  );
}
