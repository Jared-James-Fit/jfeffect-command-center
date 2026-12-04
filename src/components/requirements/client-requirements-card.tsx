/**
 * One person's agreements and requirements on their profile (a client's Forms
 * card, a JF member's page): what's asked of them and where each stands, with
 * the owner's actions (PersonRequirements: remind, ask with a due date, stop
 * asking, exempt, open the record), and their account file folded under it.
 *
 * Everything is read from the one requirements engine (src/lib/requirements)
 * through the caller's own access, decided on the server: the admin sees and
 * manages everything, a coach their own clients' client requirements, the
 * view-only login reads client requirements only. Nothing here writes except
 * through PersonRequirements' own server functions.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ChevronDown } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { ListSkeleton, QueryState } from "@/components/loading";
import { AccountRecordsList, PersonRequirements } from "@/components/requirements/requirement-ui";
import { FormResponsesSheet } from "@/components/forms/form-responses";
import { listPersonAccountRecords, listRequirementPeople } from "@/lib/requirements.functions";
import type { PersonRow, StaffRequirement } from "@/lib/requirements/views";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the app's usual untyped reads (nf_submissions embeds, clients.user_id)
const db = supabase as any;

/** Requirements that open somewhere other than a record: Goals & Setup, competition setup, the handling terms. */
const SETUP_KEYS = new Set(["setup_goals", "setup_competition", "handling_terms"]);

type Who = { clientId: string; userId?: null } | { clientId?: null; userId: string };

/** Live requirements still waiting, split the way the heading says them. */
function openCounts(row: PersonRow | undefined): { needed: number; review: number } {
  let needed = 0;
  let review = 0;
  for (const r of row?.items ?? []) {
    if (!r.live) continue;
    if (r.status === "outstanding") needed++;
    else if (r.status === "awaiting_review") review++;
  }
  return { needed, review };
}

function countWords({ needed, review }: { needed: number; review: number }): string | null {
  const parts: string[] = [];
  if (needed) parts.push(`${needed} needed`);
  if (review) parts.push(`${review} to review`);
  return parts.length ? parts.join(" · ") : null;
}

/** Shared by every requirements screen: they invalidate ["requirement-people"]. */
export function useRequirementPerson(who: Who, enabled: boolean) {
  const { user } = useAuth();
  const fn = useServerFn(listRequirementPeople);
  return useQuery({
    queryKey: who.clientId
      ? ["requirement-people", user?.id, who.clientId]
      : ["requirement-people", user?.id, "user", who.userId],
    enabled: enabled && !!user?.id,
    staleTime: 30_000,
    queryFn: async () => {
      const [res, login] = await Promise.all([
        fn({ data: who.clientId ? { clientId: who.clientId } : { userId: who.userId! } }),
        who.clientId
          ? db.from("clients").select("user_id").eq("id", who.clientId).maybeSingle()
          : Promise.resolve({ data: { user_id: who.userId }, error: null }),
      ]);
      // Whether they've signed in decides the empty words only; unknown says nothing about it.
      const hasLogin: boolean | null = login.error || !login.data ? null : !!login.data.user_id;
      const row =
        res.people.find((p) =>
          who.clientId ? p.clientId === who.clientId : p.userId === who.userId,
        ) ?? res.people[0];
      return { row, canManage: res.canManage, hasLogin };
    },
  });
}

export function ClientRequirementsCard({
  clientId,
  userId,
  onOpenSetup,
  className,
  coachingAgreement,
  replaceCoachingRequirement = false,
  documents,
  workspace = false,
}: {
  /** The client record (a client's Forms card). */
  clientId?: string | null;
  /** Or the login, for an account with no client record (a member's page). */
  userId?: string | null;
  /** Goals & Setup, competition setup or the handling terms ("setup_goals", "setup_competition", "handling_terms"). */
  onOpenSetup?: (key: string) => void;
  className?: string;
  coachingAgreement?: React.ReactNode;
  replaceCoachingRequirement?: boolean;
  documents?: React.ReactNode;
  workspace?: boolean;
}) {
  const { role } = useAuth();
  const qc = useQueryClient();
  // The finance login is shown the admin app (role "admin", view-only); the server decides the rest.
  const staff = role === "admin" || role === "coach";
  const who: Who | null = clientId ? { clientId } : userId ? { userId } : null;
  const people = useRequirementPerson(who ?? { userId: "" }, staff && !!who);
  const [submission, setSubmission] = useState<{
    id: string;
    formId: string;
    title: string;
  } | null>(null);

  if (!staff || !who) return null;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["requirement-people"] });
    void qc.invalidateQueries({ queryKey: ["requirement-people-records"] });
    // The Forms library's "N needed" reads the same engine.
    void qc.invalidateQueries({ queryKey: ["staff-form-requirements"] });
  };

  const openItem = (r: StaffRequirement) => {
    if (SETUP_KEYS.has(r.legacyKey)) {
      onOpenSetup?.(r.legacyKey);
      return;
    }
    // A form they sent opens its response (the coach's review lives there); a form not sent yet has nothing to open.
    if (r.recordKind === "form_submission" && r.recordId && r.sourceId) {
      setSubmission({ id: r.recordId, formId: r.sourceId, title: r.title });
    }
  };

  const words = countWords(openCounts(people.data?.row));

  return (
    <section className={cn("space-y-2", className)} data-client-requirements>
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold text-muted-foreground">Agreements and requirements</h4>
        {words && <span className="text-xs font-medium text-warning tabular-nums">{words}</span>}
      </div>
      <QueryState
        query={people}
        what="their agreements"
        errorSize="inline"
        skeleton={<ListSkeleton rows={2} avatar={false} />}
      >
        {(data) =>
          data.row ? (
            <PersonRequirements
              person={{ userId: data.row.userId, clientId: data.row.clientId, name: data.row.name }}
              items={replaceCoachingRequirement ? data.row.items.filter((r) => r.source !== "coaching_agreement") : data.row.items}
              canManage={data.canManage}
              onChanged={refresh}
              onOpenItem={openItem}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {data.hasLogin === false
                ? "No login yet: agreements apply once they sign in."
                : "Nothing is asked of them right now."}
            </p>
          )
        }
      </QueryState>
      {coachingAgreement}
      <AccountFile who={who} clientId={clientId ?? null} documents={documents} workspace={workspace} />
      {submission && (
        <FormResponsesSheet
          formId={submission.formId}
          title={submission.title}
          submissionId={submission.id}
          clientId={clientId ?? null}
          open
          onOpenChange={(o) => !o && setSubmission(null)}
        />
      )}
    </section>
  );
}

/** Everything on their record, read-only and folded away until it's opened (only then is it read). */
function AccountFile({ who, clientId, documents, workspace }: { who: Who; clientId: string | null; documents?: React.ReactNode; workspace: boolean }) {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [submissionId, setSubmissionId] = useState<string | null>(null);
  const fn = useServerFn(listPersonAccountRecords);
  const records = useQuery({
    // Under ["requirement-people-records"], so every requirements screen's refresh reaches it.
    queryKey: who.clientId
      ? ["requirement-people-records", user?.id, "client", who.clientId]
      : ["requirement-people-records", user?.id, "user", who.userId],
    queryFn: () =>
      fn({ data: who.clientId ? { clientId: who.clientId } : { userId: who.userId! } }),
    enabled: open && !!user?.id,
    staleTime: 60_000,
  });
  return (
    <div className="rounded-xl border border-border" data-account-file>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{workspace ? "Documents and history" : "Account file"}</span>
        </span>
        <ChevronDown
          className={cn(
            "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
        />
      </button>
      {open && (
        <div className="space-y-3 border-t border-border p-3">
          {documents}
          <QueryState
            query={records}
            what="their account file"
            errorSize="inline"
            skeleton={<ListSkeleton rows={3} avatar={false} />}
          >
            {(rows) => <AccountRecordsList records={workspace ? rows.filter((row) => row.kind !== "document" && row.kind !== "coaching_signature") : rows} onOpenForm={setSubmissionId} />}
          </QueryState>
        </div>
      )}
      {submissionId && (
        <SubmissionResponses
          submissionId={submissionId}
          clientId={clientId}
          onClose={() => setSubmissionId(null)}
        />
      )}
    </div>
  );
}

/** A form response on their file: which form it was, then the responses viewer on it. */
function SubmissionResponses({
  submissionId,
  clientId,
  onClose,
}: {
  submissionId: string;
  clientId: string | null;
  onClose: () => void;
}) {
  const q = useQuery({
    queryKey: ["account-file-submission", submissionId],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await db
        .from("nf_submissions")
        .select("form_id, form:form_id(title)")
        .eq("id", submissionId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      if (!data?.form_id) throw new Error("That response isn't available.");
      const form = Array.isArray(data.form) ? data.form[0] : data.form;
      return { formId: String(data.form_id), title: (form?.title as string | undefined) ?? "Form" };
    },
  });
  const failed = q.isError;
  useEffect(() => {
    if (!failed) return;
    toast.error("Couldn't open that response");
    onClose();
  }, [failed, onClose]);
  if (!q.data) return null;
  return (
    <FormResponsesSheet
      formId={q.data.formId}
      title={q.data.title}
      submissionId={submissionId}
      clientId={clientId}
      open
      onOpenChange={(o) => !o && onClose()}
    />
  );
}
