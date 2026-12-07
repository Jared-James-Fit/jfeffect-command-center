/**
 * Competitions across every athlete, on the coach's dashboard and pinned in
 * Messages (Nov 24 2026): what needs the coach first (approvals, unread
 * assessments, interventions, unacknowledged game plans, a strategy call
 * worth booking, a meet in the next two days), then everyone by phase. Hidden
 * when nobody's preparing for a meet; read with the coach's own login, so a
 * coach only ever sees their own athletes.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronRight, FileDown } from "lucide-react";
import { getCompetitionOverviewFn, getCompetitionRosterFn } from "@/lib/competition/competition.functions";
import { competitionOverview, type OverviewItem } from "@/lib/competition/overview";
import { countdownWords } from "@/lib/competition/milestones";
import { useDocumentDownload } from "@/lib/documents/documents-queries";
import { pdfDate } from "@/lib/pdf/text";
import { Button } from "@/components/ui/button";
import { CleoAvatar } from "@/components/summer/cleo-avatar";
import { CHAT_ROW_AVATAR, ChatListRow } from "@/components/messages/chat-list-row";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { ActionCount, ActionFilters, CoachingActionList, CoachingActionSheet, useActionViews } from "@/components/messages/coaching-action-inbox";
import { AssessmentSheet } from "./assessment-sheet";

export function useCompetitionOverview(linkedWork = false, enabled = true) {
  const { user } = useAuth();
  const read = useServerFn(getCompetitionOverviewFn);
  const q = useQuery({
    queryKey: ["competition-overview", user?.id, linkedWork],
    queryFn: () => read({ data: { linkedWork } }),
    enabled: enabled && !!user,
    staleTime: 60_000,
    refetchInterval: 60_000,
  });
  const view = q.data
    ? competitionOverview({
        today: q.data.today,
        competitions: q.data.competitions as any,
        assessments: q.data.assessments as any,
        roster: q.data.roster,
      })
    : null;
  return { q, view };
}

const href = (i: {
  clientId: string;
  competitionId: string;
  assessmentId: string | null;
  kind: string;
}) =>
  i.kind === "meet_day"
    ? {
        to: "/admin/competition/$competitionId" as const,
        params: { competitionId: i.competitionId },
      }
    : {
        to: "/admin/clients/$id" as const,
        params: { id: i.clientId },
        search: {
          tab: "competition",
          competition: i.competitionId,
          ...(i.assessmentId ? { assessment: i.assessmentId } : {}),
          ...(i.kind === "prep" ? { section: "preparation" } : i.kind === "gameplan" ? { section: "gameplan" } : {}),
        },
      };

export function CompetitionsCard() {
  const { view } = useCompetitionOverview();
  const read = useServerFn(getCompetitionRosterFn);
  const downloadDocument = useDocumentDownload();
  const [downloading, setDownloading] = useState<string | null>(null);
  const roster = useQuery({
    queryKey: ["competition-roster"],
    queryFn: () => read(),
    enabled: !!view?.byPhase.length,
    staleTime: 60_000,
  });
  if (!view || !view.byPhase.length) return null;
  const groups = new Map<string, NonNullable<typeof roster.data>>();
  for (const row of roster.data ?? []) {
    const key = [row.meet, row.date, row.location ?? ""].join("|").toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  async function download(id: string) {
    if (downloading) return;
    setDownloading(id);
    try {
      await downloadDocument({ id });
    } finally {
      setDownloading(null);
    }
  }
  return (
    <section className="rounded-2xl border border-border bg-card p-4" data-competitions-card>
      <h2 className="mb-2 font-semibold">Competitions</h2>
      {roster.isLoading ? <p className="py-2 text-sm text-muted-foreground">Loading athletes…</p> : null}
      {roster.isError ? <Button size="sm" variant="outline" onClick={() => void roster.refetch()}>Retry athlete list</Button> : null}
      {[...groups.values()].map(group => {
        const [meet] = group;
        const rows = [...group].sort((a, b) => b.due - a.due ||
          Number(b.form === "Submitted") - Number(a.form === "Submitted") ||
          b.essentials - a.essentials || a.athlete.localeCompare(b.athlete));
        return (
          <section className="border-t border-border py-2" key={meet.id}>
            <h3 className="text-sm font-medium">{meet.meet} <span className="font-normal text-muted-foreground">· {pdfDate(meet.date)}</span></h3>
            <ul className="divide-y divide-border">
              {rows.map(row => {
                const preparation = row.form === "Submitted" || row.due > 0 || row.form === "Not sent" && !row.approved;
                const next = row.form === "Submitted" ? "Review form" : row.due ? "Open essentials" : preparation ? "Send prep form" : row.draft || !row.approved ? "Review gameplan" : "Open gameplan";
                return (
                  <li className="flex flex-wrap items-center gap-2 py-2" key={row.id}>
                    <div className="min-w-0 flex-1">
                      <Link to="/admin/clients/$id" params={{ id: row.clientId }} search={{ tab: "competition", competition: row.id } as any}
                        className="text-sm font-medium hover:underline">{row.athlete}</Link>
                      <p className="text-xs text-muted-foreground">{[
                        row.session, row.flight ? `Flight ${row.flight}` : null,
                        row.essentials ? `${row.essentials} essential${row.essentials === 1 ? "" : "s"} open` : null,
                        `Form ${row.form.toLowerCase()}`,
                        row.draft ? `Draft v${row.draft}` : row.approved ? `Approved v${row.approved}` : "Gameplan pending",
                      ].filter(Boolean).join(" · ")}</p>
                    </div>
                    <Button size="sm" variant="ghost" asChild>
                      <Link to="/admin/clients/$id" params={{ id: row.clientId }} search={{ tab: "competition", competition: row.id, section: preparation ? "preparation" : "gameplan" } as any}>{next}</Link>
                    </Button>
                    {row.documentId ? <Button size="icon" variant="ghost" disabled={!!downloading} aria-label={`Download ${row.athlete} gameplan`} onClick={() => void download(row.documentId!)}><FileDown className="h-4 w-4" /></Button> : null}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {view.items.length ? (
        <details className="mt-2 border-t border-border pt-2 text-sm">
          <summary className="cursor-pointer text-muted-foreground">Meet priorities</summary>
          <ul className="divide-y divide-border">
          {view.items.slice(0, 6).map((i, n) => (
            <li key={`${i.kind}:${i.assessmentId ?? i.competitionId}:${n}`}>
              <Link
                {...(href(i) as any)}
                className="flex items-center gap-2 py-2 text-[14px] hover:opacity-80"
              >
                <span
                  className={cn(
                    "h-2 w-2 shrink-0 rounded-full",
                    i.urgent
                      ? "bg-destructive"
                      : i.unread
                        ? "bg-[#0095f6]"
                        : "bg-muted-foreground/40",
                  )}
                />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{i.athlete}</span>
                  <span className="text-muted-foreground"> · {i.title}</span>
                  {i.detail ? (
                    <span className="block truncate text-[12px] text-muted-foreground">
                      {i.detail}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 text-[12px] text-muted-foreground">
                  {countdownWords(i.daysOut)}
                </span>
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

const COMPETITION_FILTERS = [["all", "All"], ["urgent", "Urgent"]] as const;

export function CompetitionsInboxRow({ linkedWork = false, onChat }: {
  linkedWork?: boolean;
  onChat?: (clientId: string) => void;
}) {
  const navigate = useNavigate();
  const { q, view } = useCompetitionOverview(linkedWork);
  const [open, setOpen] = useState(false);
  const { viewed, markViewed } = useActionViews("competitions", linkedWork);
  const [filter, setFilter] = useState<"all" | "urgent">("all");
  const [selected, setSelected] = useState<OverviewItem | null>(null);
  const items = view?.actions ?? [];
  const top = items[0];
  const concern = selected?.kind === "intervene" ? selected : null;
  const workflow = selected?.kind === "prep" || selected?.kind === "gameplan" ? selected : null;
  const matchingConcern = concern && items.find((item) => item.id === concern.id);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setSelected(null);
    else void q.refetch();
  };
  const messageAthlete = (id: string) => {
    changeOpen(false);
    if (onChat) onChat(id);
    else void navigate({ to: "/admin/communication", search: { tab: "messages", client: id } });
  };
  return (
    <>
      <ChatListRow
        data-competitions-row
        data-workspace-row
        data-workspace-urgent={items.some((i) => i.urgent) || undefined}
        avatar={
          <span className="flex shrink-0 items-center justify-center" style={{ width: CHAT_ROW_AVATAR, height: CHAT_ROW_AVATAR }}>
            <CleoAvatar size="lg" />
          </span>
        }
        name="Competitions"
        preview={top ? `${top.athlete} · ${top.title}` : "Nothing waiting"}
        at={top?.at}
        unread={items.some((i) => i.assessmentId ? i.unread : !viewed.has(`${i.id}:${i.title}`))}
        unreadLabel="New competition actions"
        after={<ActionCount count={items.length} />}
        onClick={() => changeOpen(true)}
      />
      <CoachingActionSheet open={open} onOpenChange={changeOpen} title="Competitions" count={items.length}
        filter={filter} onFilter={<ActionFilters options={COMPETITION_FILTERS} value={filter} onChange={setFilter} />}
        onBack={concern || workflow ? () => setSelected(null) : undefined}
        detail={workflow ? (
          <section className="space-y-3">
            <h3 className="font-semibold">{workflow.athlete} · {workflow.meet}</h3>
            <p className="text-sm text-muted-foreground">{workflow.title}</p>
            {items.some((item) => item.id === workflow.id) ? linkedWork ? (
              <p className="text-sm">Open the athlete’s competition in your staff account to make this decision.</p>
            ) : (
              <Button size="sm" onClick={() => { changeOpen(false); void navigate(href(workflow) as any); }}>{workflow.action}</Button>
            ) : <p className="text-sm text-muted-foreground">This decision has already been resolved.</p>}
          </section>
        ) : concern && (
          <section className="space-y-3" data-competition-concern>
            <h3 className="font-semibold">{concern.athlete} · {concern.meet}</h3>
            <p className="text-sm text-muted-foreground">{countdownWords(concern.daysOut)}</p>
            <p className="rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">{concern.title}</p>
            {matchingConcern ? <Button size="sm" onClick={() => messageAthlete(concern.clientId)}>Message athlete</Button> :
              <p className="text-sm text-muted-foreground">This concern has cleared.</p>}
          </section>
        )}
        list={q.isError && !q.data ? (
          <Button className="m-4" variant="outline" size="sm" onClick={() => void q.refetch()}>Retry competitions</Button>
        ) : q.isPending ? <p className="p-4 text-sm text-muted-foreground">Loading competitions…</p> : (
          <CoachingActionList
            items={items.filter((i) => filter === "all" || i.urgent).map((i) => ({
              id: i.id, personId: i.clientId, person: i.athlete, issue: i.title, action: i.action, at: i.at, urgent: i.urgent,
              viewed: i.assessmentId ? !i.unread : viewed.has(`${i.id}:${i.title}`), priority: i.daysOut > 3 ? 1 : 0, context: `${i.meet} · ${countdownWords(i.daysOut)}`,
            }))}
            onOpen={(id) => {
              const item = items.find((item) => item.id === id);
              if (!item) return;
              if (!item.assessmentId) markViewed(`${item.id}:${item.title}`);
              setSelected(item);
            }}
            empty={filter === "urgent" ? "No urgent competition actions." : undefined}
          />
        )}
      />
      {open && selected?.assessmentId && (
        <AssessmentSheet assessmentId={selected.assessmentId} clientId={selected.clientId}
          linkedWork={linkedWork} onClose={() => setSelected(null)}
          onFollowUp={selected.kind === "unacknowledged" ? () => messageAthlete(selected.clientId) : undefined}
        />
      )}
    </>
  );
}
