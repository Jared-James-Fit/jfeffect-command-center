import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { UserPlus } from "lucide-react";
import { ChatListRow, CHAT_ROW_AVATAR } from "@/components/messages/chat-list-row";
import { ActionCount, ActionFilters, CoachingActionList, CoachingActionSheet, useActionViews } from "@/components/messages/coaching-action-inbox";
import { Button } from "@/components/ui/button";
import { LeadCard } from "@/components/leads/lead-card";
import { leadLine, leadNeeds } from "@/lib/coaching-leads";
import { useLeads } from "@/components/leads/use-leads";

const FILTERS = [["all", "All"], ["follow_up", "Follow-ups"]] as const;

export function LeadsInboxRow({ linkedWork = false }: { linkedWork?: boolean }) {
  const leads = useLeads(linkedWork);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<"all" | "follow_up">("all");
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
  if (!leads.enabled) return null;
  const top = items[0];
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
        preview={top ? `${top.person} · ${top.issue}` : "Nothing waiting"}
        at={top?.at}
        unread={items.some((item) => !item.viewed)}
        unreadLabel="New lead actions"
        after={<ActionCount count={items.length} />}
        onClick={() => changeOpen(true)}
      />
      <CoachingActionSheet open={open} onOpenChange={changeOpen} title="Coaching leads" count={items.length}
        filter={filter} onFilter={<ActionFilters options={FILTERS} value={filter} onChange={setFilter} />}
        onBack={selected ? () => setSelected(null) : undefined}
        detail={selected && (active ? <LeadCard key={selected} {...active} linkedWork={linkedWork} /> :
          <p className="py-6 text-center text-sm text-muted-foreground">This lead is no longer waiting.</p>)}
        list={leads.isError && !leads.data ? (
          <Button className="m-4" variant="outline" size="sm" onClick={() => void leads.refetch()}>Retry coaching leads</Button>
        ) : leads.isPending ? <p className="p-4 text-sm text-muted-foreground">Loading coaching leads…</p> : (
          <>
          <CoachingActionList
            items={items.filter((item) => filter === "all" || item.urgent)}
            onOpen={(id) => {
              const item = items.find((item) => item.id === id);
              if (item) markViewed(`${id}:${item.at}`);
              setSelected(id);
            }}
            empty={filter === "follow_up" ? "No follow-ups due." : undefined}
          />
          {!linkedWork && items.length === 0 && (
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
