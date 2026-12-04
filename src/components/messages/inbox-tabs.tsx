import { MESSAGE_INBOXES, type MessageInbox } from "@/lib/message-inboxes";
import { cn } from "@/lib/utils";

export function MessageInboxTabs({ inbox, counts, onPick }: {
  inbox: MessageInbox;
  counts: Record<MessageInbox, number>;
  onPick: (inbox: MessageInbox) => void;
}) {
  return (
    <div role="group" aria-label="Inbox" className="mx-3 mb-2 flex gap-1 rounded-lg bg-muted p-1">
      {MESSAGE_INBOXES.map((name) => {
        const count = counts[name];
        return (
          <button key={name} type="button" aria-pressed={inbox === name}
            aria-label={count ? `${name}, ${count} unread conversations` : name}
            className={cn(
              "flex min-h-8 flex-1 items-center justify-center gap-1.5 rounded-md px-2 text-sm font-semibold focus-visible:outline focus-visible:outline-primary",
              inbox === name ? "bg-card text-foreground shadow-sm" : "text-muted-foreground",
            )}
            onClick={() => onPick(name)}>
            {name}
            {count > 0 && <span aria-hidden className="rounded-full bg-primary/10 px-1.5 text-[11px] tabular-nums text-primary">{count > 99 ? "99+" : count}</span>}
          </button>
        );
      })}
    </div>
  );
}
