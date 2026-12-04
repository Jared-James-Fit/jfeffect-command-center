import { useState, type ReactNode } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Send } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { sendMessage } from "@/lib/messages";
import { readinessLine } from "@/lib/form-checklist";
import { FormPickerSheet } from "@/components/forms/form-picker-sheet";
import { ChecklistAnswers, ReadinessSummary, relativeTime, useFormReadiness, verdictTone } from "@/components/forms/readiness-view";
import { FormAnswersList, FormResponsesSheet } from "@/components/forms/form-responses";
import { formPeople, isReviewed, type PersonState } from "@/lib/form-response-status";
import { ClientRequirementsCard, useRequirementPerson } from "@/components/requirements/client-requirements-card";
import { listFormTrackerFn } from "@/lib/form-requests.functions";
import type { TrackedRequest } from "@/lib/form-requests";
import { RequestActions } from "@/components/forms/request-actions";
import { OpenInChatButton } from "@/components/forms/open-in-chat";
import { ErrorState } from "@/components/loading";

const db = supabase as any;

type Sub = { id: string; status: string; submitted_at: string | null; answers_updated_at: string | null; created_at: string; updated_at?: string | null; reviewed_at?: string | null; competition_id?: string | null };

type Item = {
  formId: string;
  title: string;
  allowUpdates: boolean;
  askedAt: string | null;
  dueAt: string | null;
  /** Their latest sent response: what opens. */
  sub: Sub | null;
  /** The draft they're on, when they've touched it since it was asked for. */
  draft: Sub | null;
  /** Where it stands, on the library's and the responses viewer's rule (personState). */
  state: PersonState;
  older: number;
  needsReview: number;
};

/**
 * A client's forms on their profile: what's out with them (waiting, being
 * filled in, overdue), what came back (latest first, answers a tap away) and
 * Send a form. The same assignments and submissions the chat card and the
 * library read, never a copy.
 */
export function ClientFormsOverview({ clientId, firstName, onOpenSetup, checkIns, agreement, replaceCoachingRequirement, documents, settings }: {
  clientId: string;
  firstName?: string | null;
  onOpenSetup?: (key: string) => void;
  checkIns?: (requests: TrackedRequest[]) => ReactNode;
  agreement?: ReactNode;
  replaceCoachingRequirement?: boolean;
  documents?: ReactNode;
  settings?: ReactNode;
}) {
  const { user, role, viewOnly } = useAuth();
  const canSend = !viewOnly && (role === "admin" || role === "coach");
  const requirements = useRequirementPerson({ clientId }, role === "admin" || role === "coach");
  const listRequests = useServerFn(listFormTrackerFn);
  const tracker = useQuery({
    queryKey: ["form-tracker", clientId],
    queryFn: () => listRequests({ data: { clientId } }),
    staleTime: 30_000,
  });
  const qc = useQueryClient();
  const [picking, setPicking] = useState(false);
  const { data: items = [], isLoading, isError, error, isFetching, refetch } = useQuery({
    queryKey: ["client-forms-overview", clientId],
    staleTime: 30_000,
    queryFn: async (): Promise<Item[]> => {
      const [{ data: asg, error: assignmentError }, { data: subs, error: submissionError }] = await Promise.all([
        db.from("nf_assignments").select("form_id, client_id, created_at, updated_at, last_sent_at, next_due_at, settings, form:form_id(title, allow_updates, archived)").eq("client_id", clientId),
        db
          .from("nf_submissions")
          .select("id, form_id, client_id, status, submitted_at, reviewed_at, answers_updated_at, competition_id, created_at, updated_at, form:form_id(title, allow_updates, archived)")
          .eq("client_id", clientId)
          .order("created_at", { ascending: false })
          .limit(200),
      ]);
      if(assignmentError || submissionError) throw new Error(assignmentError?.message ?? submissionError?.message ?? "Could not load forms");
      // One form at a time, on the same rule as the library and the responses viewer.
      type FormEntry = { title: string; allowUpdates: boolean; archived: boolean; asg: any | null; subs: any[] };
      const forms = new Map<string, FormEntry>();
      const entry = (formId: string, f: any): FormEntry => {
        const e: FormEntry = forms.get(formId) ?? { title: f?.title ?? "Form", allowUpdates: !!f?.allow_updates, archived: !!f?.archived, asg: null, subs: [] };
        forms.set(formId, e);
        return e;
      };
      // a draft is touched when an answer on it changes (saving one never moves the submission's row)
      const draftIds = ((subs ?? []) as any[]).filter((x) => x.status === "in_progress").map((x) => x.id);
      if (draftIds.length) {
        const { data: touched } = await db.from("nf_answers").select("submission_id, created_at, updated_at").in("submission_id", draftIds.slice(0, 150));
        const last = new Map<string, string>();
        for (const r of (touched ?? []) as any[]) {
          const at = [r.updated_at, r.created_at].filter(Boolean).sort().pop();
          if (at && (!last.has(r.submission_id) || at > last.get(r.submission_id)!)) last.set(r.submission_id, at);
        }
        for (const x of (subs ?? []) as any[]) if (last.has(x.id)) x.answers_touched_at = last.get(x.id);
      }
      for (const s of (subs ?? []) as any[]) entry(s.form_id, s.form).subs.push(s);
      // an archived form isn't out with anyone: only what they sent stays
      for (const a of (asg ?? []) as any[]) if (!a.form?.archived) entry(a.form_id, a.form).asg = a;
      const out: Item[] = [];
      for (const [formId, f] of forms) {
        const person = formPeople(f.asg ? [f.asg] : [], f.subs, { keepsUpdating: f.allowUpdates })[0];
        if (!person) continue;
        const sentSub = person.responses[0] ? f.subs.find((s) => s.id === person.responses[0].id) ?? null : null;
        const draft = person.draft ? f.subs.find((s) => s.id === person.draft!.id) ?? null : null;
        out.push({
          formId,
          title: f.title,
          allowUpdates: f.allowUpdates,
          askedAt: person.lastSentAt ?? person.askedAt,
          dueAt: f.asg?.next_due_at ?? null,
          sub: sentSub,
          draft,
          state: person.state,
          older: Math.max(0, person.responses.length - 1),
          needsReview: person.responses.filter((response) => !response.reviewed).length,
        });
      }
      const when = (i: Item) => String(i.sub?.answers_updated_at ?? i.sub?.submitted_at ?? i.draft?.created_at ?? i.askedAt ?? "");
      return out.sort((a, b) => when(b).localeCompare(when(a)));
    },
  });

  const requests = tracker.data ?? [];
  const openByForm = new Map<string, TrackedRequest>();
  for (const request of requests) {
    if (request.source === "form" && request.state === "open" && request.formId && !openByForm.has(request.formId)) {
      openByForm.set(request.formId, request);
    }
  }
  const additionalRequests = [...openByForm.values()].filter((request) => !items.some((item) => item.formId === request.formId));
  const waiting = items.filter(isWaiting).length + additionalRequests.length;
  const review = items.reduce((count, item) => count + item.needsReview, 0);
  const completed = items.reduce((count, item) => count + (item.sub ? item.older + 1 - item.needsReview : 0), 0);
  const missing = requirements.data?.row?.items.filter((r) => r.live && r.status === "outstanding").length;
  const ordered = [...items].sort((a, b) => Number(!!b.needsReview) - Number(!!a.needsReview) || Number(isWaiting(b)) - Number(isWaiting(a)));
  const [allForms, setAllForms] = useState(false);
  const shownForms = allForms ? ordered : ordered.slice(0, 6);

  return (
    <div className="space-y-5" data-client-forms>
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Overview</h2>
          {canSend && <Button size="sm" onClick={() => setPicking(true)} data-client-forms-send>
            <Send className="mr-1.5 h-4 w-4" /> Send form
          </Button>}
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
          {!isLoading && !isError && !tracker.isError && !tracker.isLoading && <span><strong className="text-foreground">{waiting + requests.filter((r) => r.source === "checkin" && r.state === "open").length}</strong> Awaiting client response</span>}
          {!isLoading && !isError && <span><strong className="text-foreground">{review}</strong> Forms to review</span>}
          {!isLoading && !isError && <span><strong className="text-foreground">{completed}</strong> Forms completed</span>}
          {!!missing && <span className="text-warning">{missing} Required items outstanding</span>}
        </div>
      </section>
      <section className="space-y-2">
        <h3 className="text-sm font-semibold">Form submissions</h3>
        {isError && <ErrorState error={error} what="their forms" size="inline" onRetry={() => refetch()} retrying={isFetching} />}
        {tracker.isError && <ErrorState error={tracker.error} what="sent forms" size="inline" onRetry={() => tracker.refetch()} retrying={tracker.isFetching} />}
        {isLoading ? <p className="text-sm text-muted-foreground">Loading forms…</p> : (shownForms.length || additionalRequests.length) ? (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {shownForms.map((i) => <OverviewRow key={i.formId} item={i} clientId={clientId} request={openByForm.get(i.formId)} canSend={canSend} />)}
            {additionalRequests.map((request) => (
              <li key={request.key} className="space-y-1 px-3 py-2">
                <div className="text-sm font-semibold">{request.title}</div>
                <div className="text-xs text-muted-foreground">Awaiting response · sent {formatDate(request.sentAt)}</div>
                <RequestActions request={request} canResend={canSend} />
              </li>
            ))}
          </ul>
        ) : !isError && <p className="text-sm text-muted-foreground">No forms on record.</p>}
        {ordered.length > 6 && <Button type="button" size="sm" variant="ghost" onClick={() => setAllForms(!allForms)}>{allForms ? "Show recent forms" : `Show all ${ordered.length} forms`}</Button>}
        {requests.some((request) => request.source === "form" && request.state !== "open") && (
          <details className="rounded-xl border border-border px-3 py-2">
            <summary className="cursor-pointer text-sm font-medium">Sent form history</summary>
            <ul className="mt-2 divide-y divide-border">
              {requests.filter((request) => request.source === "form" && request.state !== "open").map((request) => (
                <li key={request.key} className="space-y-1 py-2">
                  <div className="text-sm font-medium">{request.title}</div>
                  <div className="text-xs text-muted-foreground">
                    Sent {formatDate(request.sentAt)} · {request.submittedAt ? `Submitted ${formatDate(request.submittedAt)}` : "Superseded"}
                  </div>
                  <RequestActions request={request} canResend={false} />
                </li>
              ))}
            </ul>
          </details>
        )}
        {settings}
      </section>
      {checkIns?.(requests)}
      <ClientRequirementsCard clientId={clientId} onOpenSetup={onOpenSetup} coachingAgreement={agreement} replaceCoachingRequirement={replaceCoachingRequirement} documents={documents} workspace />
      <FormPickerSheet
        open={picking}
        onOpenChange={setPicking}
        clientIds={[clientId]}
        clientName={firstName ?? null}
        onAttach={async (att, body) => {
          if (!user) return;
          // The card goes to their chat like any send, so they open it where they always do.
          await sendMessage({ clientId, senderId: user.id, senderRole: "admin", body, attachments: [att as any], messageType: "Form" });
          await qc.invalidateQueries({ queryKey: ["client-forms-overview", clientId] });
          await qc.invalidateQueries({ queryKey: ["messages", clientId] });
          await qc.invalidateQueries({ queryKey: ["form-tracker"] });
        }}
      />
    </div>
  );
}

/** Out with them: asked for and nothing back since (or a draft they started), personState's reading. */
function isWaiting(i: Item): boolean {
  return i.state !== "answered";
}

function formatDate(at: string) {
  return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function OverviewRow({ item, clientId, request, canSend }: { item: Item; clientId: string; request?: TrackedRequest; canSend: boolean }) {
  const [open, setOpen] = useState(false);
  const [viewing, setViewing] = useState(false);
  const overdue = item.state === "waiting" && !!item.dueAt && item.dueAt < new Date().toISOString();
  // a checklist they keep updating reads off the copy they're on, sent or not
  const latest = item.allowUpdates ? item.sub ?? item.draft : item.sub;
  const { data: ready } = useFormReadiness(latest?.id, item.formId, { enabled: item.allowUpdates && !!latest });
  // the line follows where it stands (personState), never just the newest row
  const line = ready
    ? readinessLine(ready.readiness)
    : item.state === "in_progress"
      ? "Filling it in"
      : item.state === "waiting"
        ? overdue
          ? "Overdue"
          : `${item.sub ? "Asked again" : "Sent"} ${relativeTime(item.askedAt) ?? ""}`.trim()
        : `Answered ${new Date(item.sub!.submitted_at ?? item.sub!.created_at).toLocaleDateString("en-CA", { month: "short", day: "numeric" })}`;
  const canOpen = !!(item.sub || ready || request);
  return (
    <li>
      <button type="button" disabled={!canOpen} onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex min-h-[52px] w-full items-center gap-3 px-3 py-2 text-left disabled:opacity-100">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-semibold">{item.title}</p>
          <p className={cn("truncate text-[13px]", overdue ? "text-destructive" : ready ? verdictTone(ready.readiness) : "text-muted-foreground")}>
            {line}
            {item.sub?.answers_updated_at ? ` · updated ${relativeTime(item.sub.answers_updated_at)}` : ""}
            {item.sub && ` · ${isReviewed(item.sub) ? "Reviewed" : "Needs coach review"}`}
            {item.askedAt && ` · Sent ${formatDate(item.askedAt)}`}
            {isWaiting(item) && item.sub?.submitted_at && ` · Last response ${formatDate(item.sub.submitted_at)}`}
          </p>
        </div>
        {(canOpen || ready) && <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} />}
      </button>
      {open && canOpen && (
        <div className="space-y-3 px-3 pb-3">
          {ready ? (
            <div className="space-y-2">
              <ReadinessSummary data={ready} />
              <ChecklistAnswers data={ready} />
            </div>
          ) : item.sub ? (
            <FormAnswersList submissionId={item.sub.id} formId={item.formId} />
          ) : null}
          {request && <RequestActions request={request} canResend={canSend && isWaiting(item)} />}
          {!request && item.sub && (
            <OpenInChatButton label="Open original conversation" size="sm" subRef={{
              source: "native", id: item.sub.id, clientId, formId: item.formId,
              submittedAt: item.sub.submitted_at, competitionId: item.sub.competition_id,
            }} />
          )}
          {item.sub && (
            <Button type="button" variant="outline" size="sm" className="h-10 w-full" onClick={() => setViewing(true)} data-client-form-responses>
              Open in responses{item.older ? ` · ${item.older + 1} from them` : ""}
            </Button>
          )}
        </div>
      )}
      {viewing && item.sub && (
        <FormResponsesSheet formId={item.formId} title={item.title} submissionId={item.sub.id} clientId={clientId} open onOpenChange={(o) => !o && setViewing(false)} />
      )}
    </li>
  );
}
