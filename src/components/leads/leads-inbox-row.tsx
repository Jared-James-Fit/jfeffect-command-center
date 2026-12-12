import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { UserPlus } from "lucide-react";
import { ChatListRow, CHAT_ROW_AVATAR } from "@/components/messages/chat-list-row";
import { ActionCount, ActionFilters, CoachingActionList, CoachingActionSheet, useActionViews } from "@/components/messages/coaching-action-inbox";
import { Button } from "@/components/ui/button";
import { LeadCard } from "@/components/leads/lead-card";
import { leadLine, leadNeeds, leadStage } from "@/lib/coaching-leads";
import { useLeads } from "@/components/leads/use-leads";

// "Applications": every application from the site (newest first), waiting or not, each opens its card.
const FILTERS = [["all", "All"], ["follow_up", "Follow-ups"], ["applications", "Applications"]] as const;
type Filter = (typeof FILTERS)[number][0];

export function LeadsInboxRow({ linkedWork = false }: { linkedWork?: boolean }) {
  const leads = useLeads(linkedWork);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<string | null>(null);
  const { viewed, markViewed } = useActionViews("leads", linkedWork);
  const now = Date.now();
  const items = leads.waiting.flatMap(({ app }) => {
    const needs = leadNeeds(app, now);
    if (!needs) return [];
    const urgent = needs === "follow_up";
    const at = urgent ? app.follow_up_at ?? null : app.created_at;
    return [{
      id: app.id, personId: app.id, person: app.full_name ?? app.first_name ?? "Applicant", at,
      issue: urgent ? "Follow-up due" : "New coaching application",
      action: urgent ? "Send follow-up" : "Review and contact applicant",
      context: leadLine(app), urgent, viewed: viewed.has(`${app.id}:${at}`),
    }];
  }).sort((a, b) => Number(b.urgent) - Number(a.urgent) || (a.at ?? "").localeCompare(b.at ?? ""));
  const applications = leads.leads.filter(({ app }) => !app.is_test)
    .sort((a, b) => b.app.created_at.localeCompare(a.app.created_at))
    .map(({ app }) => ({
      id: app.id, personId: app.id, person: app.full_name ?? app.first_name ?? "Applicant", at: app.created_at,
      issue: "Coaching application", action: leadStage(app).label, context: leadLine(app) || undefined,
    }));
  if (!leads.enabled) return null;
  const top = items[0];
  // nothing waiting: the newest application still shows, so the row is never a dead end
  const latest = applications[0];
  const active = leads.leads.find(({ app }) => app.id === selected);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) setSelected(null);
    else void leads.refetch();
  };

  return (
    <>
      <ChatListRow data-leads-row data-workspace-row data-workspace-urgent={top?.urgent || undefined}
        avatar={
          <span className="flex shrink-0 items-center justify-center rounded-full bg-muted text-foreground" style={{ width: CHAT_ROW_AVATAR, height: CHAT_ROW_AVATAR }}>
            <UserPlus className="h-6 w-6" />
          </span>
        }
        name="Coaching leads"
        preview={top ? `${top.person} · ${top.issue}` : latest ? `${latest.person} applied · ${latest.action}` : "Nothing waiting"}
        at={top?.at ?? latest?.at}
        unread={items.some((item) => !item.viewed)}
        unreadLabel="New lead actions"
        after={<ActionCount count={items.length} />}
        onClick={() => changeOpen(true)}
      />
      <CoachingActionSheet open={open} onOpenChange={changeOpen} title="Coaching leads" count={items.length}
        filter={filter} onFilter={<ActionFilters options={FILTERS} value={filter} onChange={setFilter} />}
        onBack={selected ? () => setSelected(null) : undefined}
        detail={selected && (active ? <LeadCard key={selected} {...active} linkedWork={linkedWork} /> :
          <p className="py-6 text-center text-sm text-muted-foreground">This application isn't in the list any more.</p>)}
        list={leads.isError && !leads.data ? (
          <Button className="m-4" variant="outline" size="sm" onClick={() => void leads.refetch()}>Retry coaching leads</Button>
        ) : leads.isPending ? <p className="p-4 text-sm text-muted-foreground">Loading coaching leads…</p> : (
          <>
          <CoachingActionList
            items={filter === "applications" ? applications : items.filter((item) => filter === "all" || item.urgent)}
            onOpen={(id) => {
              const item = items.find((item) => item.id === id);
              if (item) markViewed(`${id}:${item.at}`);
              setSelected(id);
            }}
            empty={filter === "follow_up" ? "No follow-ups due." : filter === "applications" ? "No applications yet." : undefined}
          />
          {!linkedWork && (items.length === 0 || filter === "applications") && (
            <div className="text-center">
              <Button asChild size="sm" variant="ghost">
                <Link to="/admin/leads" search={{ tab: "coaching" }}>All applications</Link>
              </Button>
            </div>
          )}
          </>
        )}
      />
    </>
  );
}
