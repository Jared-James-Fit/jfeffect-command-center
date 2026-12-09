import { Suspense, useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, LifeBuoy, Search, SquarePen, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { ChatListRow, CHAT_ROW_AVATAR } from "@/components/messages/chat-list-row";
import { ActionCount } from "@/components/messages/coaching-action-inbox";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { useVisualViewportBox } from "@/hooks/use-touch-viewport";
import { ListSkeleton } from "@/components/loading";
import { UserAvatar } from "@/components/user-avatar";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";
import {
  sortSupportChats, supportChat, supportMatches, type SupportChat, type SupportThreadRow,
} from "@/lib/member-support";
import {
  SUPPORT_QUEUE_DEFAULT, SUPPORT_QUEUE_FILTERS, SUPPORT_QUEUE_HELP, inSupportQueue, supportQueueCounts, supportStateLine,
  type SupportQueueFilter,
} from "@/lib/support-cleo/queue";

// The conversation (reply box, uploads, Cleo hand-off card) loads on the first tap or hover, not with Messages.
const MemberSupportPane = lazyWithRetry(() => import("@/components/support/member-support-pane").then((m) => ({ default: m.MemberSupportPane })));

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

type Person = { id: string; full_name: string | null; email: string | null; profile_picture_url: string | null; service_tier: string | null };

/** Anyone with an app account, by name or email (RLS: an admin sees everyone, a coach their own clients). */
function usePeopleSearch(term: string, enabled: boolean) {
  const q = term.trim();
  return useQuery({
    queryKey: ["support-people-search", q],
    enabled: enabled && q.length >= 2,
    staleTime: 30_000,
    queryFn: async () => {
      const safe = q.replace(/[%,()]/g, " ");
      const { data, error } = await (supabase as any)
        .from("clients")
        .select("id, full_name, email, profile_picture_url, service_tier")
        .not("user_id", "is", null)
        .or(`full_name.ilike.%${safe}%,email.ilike.%${safe}%`)
        .order("full_name", { ascending: true })
        .limit(25);
      if (error) throw error;
      return (data ?? []) as Person[];
    },
  });
}

/**
 * Support as a workspace in Messages (Dec 9 2026): every Support chat in one place
 * under the Coaching workspace, with its own queue (Needs Me first), conversations
 * that read like any message thread, and New message to write to anyone.
 */
export function SupportInboxRow({ rows }: { rows: SupportThreadRow[] }) {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<{ kind: "list" } | { kind: "new" } | { kind: "thread"; id: string } | { kind: "client"; id: string; name: string; avatar: string | null }>({ kind: "list" });
  const [queue, setQueue] = useState<SupportQueueFilter>(SUPPORT_QUEUE_DEFAULT);
  const [search, setSearch] = useState("");

  const chats = useMemo(() => sortSupportChats(rows.map(supportChat)), [rows]);
  const counts = useMemo(() => supportQueueCounts(chats), [chats]);
  const visible = useMemo(
    () => chats.filter((c) => (supportMatches(c, search) || c.preview.toLowerCase().includes(search.trim().toLowerCase()))
      && (search.trim() ? true : inSupportQueue(c, queue))),
    [chats, search, queue],
  );
  const top = chats.find((c) => inSupportQueue(c, "needs_me"));
  const people = usePeopleSearch(useDebounced(search, 250), open && view.kind === "new");
  const box = useVisualViewportBox(open);
  const keyboard = !!box?.keyboard;

  const toList = () => { setView({ kind: "list" }); setSearch(""); };
  const change = (next: boolean) => { setOpen(next); if (!next) toList(); };
  const openChat = (c: SupportChat) => setView({ kind: "thread", id: c.threadId });
  const messagePerson = (p: Person) => {
    const existing = chats.find((c) => c.clientId === p.id);
    if (existing) return openChat(existing);
    setView({ kind: "client", id: p.id, name: p.full_name ?? p.email ?? "Member", avatar: p.profile_picture_url });
  };

  const openThread = view.kind === "thread" ? chats.find((c) => c.threadId === view.id) : undefined;

  return (
    <>
      <ChatListRow data-support-workspace-row data-workspace-row data-workspace-urgent={counts.needs_me > 0 || undefined}
        avatar={
          <span className="flex shrink-0 items-center justify-center rounded-full bg-muted text-foreground" style={{ width: CHAT_ROW_AVATAR, height: CHAT_ROW_AVATAR }}>
            <LifeBuoy className="h-6 w-6" />
          </span>
        }
        name="Support"
        preview={top ? `${top.name} · ${top.preview || "New message"}` : chats.length ? "Nothing needs you" : "No support chats yet"}
        at={top?.at}
        unread={chats.some((c) => c.unread > 0 && !c.done)}
        unreadLabel="New support messages"
        after={<ActionCount count={counts.needs_me} />}
        onPointerDown={() => void MemberSupportPane.preload()}
        onClick={() => setOpen(true)}
      />
      <Sheet open={open} onOpenChange={change}>
        <SheetContent side="bottom" hideCloseButton
          className={cn("mx-auto flex w-full max-w-xl flex-col gap-0 overflow-hidden p-0", keyboard ? "rounded-none" : "h-[min(90svh,48rem)] rounded-t-3xl")}
          style={keyboard && box ? { height: box.height, top: box.top, bottom: "auto" } : undefined}
          data-support-workspace>
          <SheetDescription className="sr-only">Support conversations</SheetDescription>
          {view.kind === "thread" || view.kind === "client" ? (
            <>
            <SheetTitle className="sr-only">Support chat</SheetTitle>
            <Suspense fallback={<ListSkeleton rows={4} className="p-4" label="Loading conversation" />}>
            <MemberSupportPane
              key={view.kind === "thread" ? view.id : `client:${view.id}`}
              threadId={view.kind === "thread" ? view.id : undefined}
              clientId={view.kind === "client" ? view.id : undefined}
              fallback={view.kind === "client" ? { name: view.name, avatar: view.avatar }
                : openThread ? { name: openThread.name, avatar: openThread.avatar } : undefined}
              onBack={toList}
              embedded
            />
            </Suspense>
            </>
          ) : (
            <>
              <div className="shrink-0 border-b border-border px-4 pb-2 pt-4">
                <div className="flex items-center gap-2">
                  {view.kind === "new" && (
                    <Button type="button" variant="ghost" size="icon" onClick={toList} aria-label="Back to Support"><ArrowLeft className="h-5 w-5" /></Button>
                  )}
                  <SheetTitle className="min-w-0 flex-1 text-lg">{view.kind === "new" ? "New message" : "Support"}</SheetTitle>
                  {view.kind === "list" && (
                    <Button type="button" variant="ghost" size="icon" onClick={() => { setSearch(""); setView({ kind: "new" }); }} aria-label="New message" title="Message anyone" data-support-new>
                      <SquarePen className="h-5 w-5" />
                    </Button>
                  )}
                  <Button type="button" variant="ghost" size="icon" onClick={() => change(false)} aria-label="Close"><X className="h-5 w-5" /></Button>
                </div>
                <div className="relative mt-2">
                  <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <input value={search} onChange={(e) => setSearch(e.target.value)}
                    placeholder={view.kind === "new" ? "Search any member or client" : "Search support chats"}
                    aria-label={view.kind === "new" ? "Search people to message" : "Search support chats"}
                    className="h-10 w-full rounded-full border border-border bg-background pl-9 pr-4 text-[16px] outline-none focus:border-foreground/30" />
                </div>
                {view.kind === "list" && !search.trim() && (
                  <>
                    <div className="mt-2 flex gap-1.5 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist" aria-label="Support queue">
                      {SUPPORT_QUEUE_FILTERS.map(([key, label]) => {
                        const on = queue === key;
                        const n = key === "needs_me" || key === "unread" ? counts[key] : 0;
                        return (
                          <button key={key} type="button" role="tab" aria-selected={on} onClick={() => setQueue(key)} data-support-queue={key}
                            className={cn("min-h-9 shrink-0 rounded-full px-3 text-[13px] font-semibold", on ? "bg-secondary text-foreground" : "text-muted-foreground hover:text-foreground")}>
                            {label}{n > 0 ? ` · ${n}` : ""}
                          </button>
                        );
                      })}
                    </div>
                    <p className="pb-1 text-[12px] leading-4 text-muted-foreground">{SUPPORT_QUEUE_HELP[queue]}</p>
                  </>
                )}
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom))]" data-sheet-scroll>
                {view.kind === "new" ? (
                  search.trim().length < 2 ? (
                    <p className="p-6 text-center text-sm text-muted-foreground">Type a name or email to message any member or client in their Support chat. They get a push when you send.</p>
                  ) : people.isPending ? (
                    <p className="p-6 text-center text-sm text-muted-foreground">Searching…</p>
                  ) : people.isError ? (
                    <div className="p-6 text-center"><p className="text-sm text-muted-foreground">Couldn't search right now.</p>
                      <Button className="mt-2" size="sm" variant="outline" onClick={() => void people.refetch()}>Try again</Button></div>
                  ) : (people.data ?? []).length === 0 ? (
                    <p className="p-6 text-center text-sm text-muted-foreground">No one with an app account matches.</p>
                  ) : (people.data ?? []).map((p) => (
                    <ChatListRow key={p.id} onClick={() => messagePerson(p)} data-support-person={p.id}
                      avatar={<UserAvatar src={p.profile_picture_url} name={p.full_name ?? "Member"} size={CHAT_ROW_AVATAR} expandable={false} />}
                      name={p.full_name ?? p.email ?? "Member"}
                      preview={`${p.service_tier === "coaching" ? "Coaching client" : "JF member"}${p.email ? ` · ${p.email}` : ""}`} />
                  ))
                ) : visible.length === 0 ? (
                  <p className="p-6 text-center text-sm text-muted-foreground">
                    {search.trim() ? "No support chats match."
                      : queue === "needs_me" ? "Nothing needs you in Support. Cleo hands chats to you here."
                      : "Nothing here."}
                  </p>
                ) : visible.map((c) => (
                  <ChatListRow key={c.threadId} data-support-row={c.threadId} onClick={() => openChat(c)}
                    dim={c.done} unread={c.unread > 0}
                    unreadLabel={`${c.unread} new message${c.unread === 1 ? "" : "s"}`} at={c.at}
                    avatar={<UserAvatar src={c.avatar} name={c.name} size={CHAT_ROW_AVATAR} expandable={false} />}
                    name={c.name} preview={c.preview || "New message"}
                    extra={<span className="mt-0.5 block truncate text-[13px] leading-[18px] text-muted-foreground">{c.line} · {supportStateLine(c)}</span>}
                    label={`${c.name}, Support chat${c.unread > 0 ? ", new message" : ""}`} />
                ))}
              </div>
            </>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
