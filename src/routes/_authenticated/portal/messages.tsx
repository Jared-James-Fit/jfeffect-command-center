import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { coachLabel } from "@/lib/push/notification-payload";
import { ErrorState, OfflineState, ThreadSkeleton } from "@/components/loading";
import { queryView } from "@/lib/loading/load-state";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { listenChannel } from "@/lib/realtime-channel";
import { usePortalUserId, useViewingAsClient } from "@/lib/client-impersonation";
import { Card } from "@/components/ui/card";
import { MessageThread } from "@/components/message-thread";
import { useChatPresence } from "@/hooks/use-chat-presence";
import { LiveAvatar, LiveMark } from "@/components/live-indicator";
import { GroupChatsPane, type PinnedChat } from "@/components/group-chats-pane";
import { useCleoPin } from "@/components/premium/premium-ui";
import { GroupChatErrorBoundary } from "@/components/group-chat-error-boundary";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Phone, MessageSquare, AlertTriangle, Mail, ChevronLeft, MoreHorizontal } from "lucide-react";
import { UserAvatar } from "@/components/user-avatar";
import { markRead, markUnread } from "@/lib/messages";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { messagePreviewText } from "@/lib/message-preview";
import { useServiceTier } from "@/lib/service-tier";
import { useServerFn } from "@tanstack/react-start";
import { markMyThreadRead } from "@/lib/member-support.functions";
import { SUPPORT_CHAT_NAME, SUPPORT_PIN_ID, supportRowFor, wantsSupportChat } from "@/lib/member-support";
import { SupportConversation, useSupportConversation } from "@/components/support/support-conversation";

export const Route = createFileRoute("/_authenticated/portal/messages")({
  validateSearch: (search) => z.object({
    msg: z.string().uuid().optional().catch(undefined),
    chat: z.literal("support").optional().catch(undefined),
    tab: z.literal("groups").optional().catch(undefined),
    cleo: z.union([z.literal("1"), z.literal(1)]).optional().catch(undefined),
  }).parse(search),
  component: ClientMessages,
});

type MyCoach = { id: string; user_id: string | null; full_name: string | null; photo: string | null; phone: string | null };
type CoachLast = { body: string | null; sender_role: string; created_at: string; read_by_client_at: string | null; attachments: any[] | null };

/** The JF logo as a full link (the avatar reads a bare path as a stored photo). */
const supportFace = () => (typeof window !== "undefined" ? new URL("/icon-192.png", window.location.origin).href : null);

/**
 * Everyone's inbox: a coaching client's coach chat pinned first, then
 * JF Effect Support (members and clients alike; a member has no coach chat,
 * so Support is their first), then their own pins, groups and 1:1s.
 * `?chat=support` (the Support push, Help, old Support links) opens Support.
 */
function ClientMessages() {
  const { msg } = Route.useSearch();
  const portalUserId = usePortalUserId();
  const { isSelfServe, loading: tierLoading } = useServiceTier();
  const support = useSupportConversation();
  const markSupportRead = useServerFn(markMyThreadRead);
  const [openSupport] = useState(() => typeof window !== "undefined" && wantsSupportChat(window.location.search));
  const [confirm, setConfirm] = useState<null | "call" | "sms">(null);
  const qc = useQueryClient();

  const clientQ = useQuery({
    // Its own key: ["my-client-id"] holds only the id elsewhere (Purchases, the
    // Nutrition Update), and sharing it left this page without the call / text
    // switches or the coach when it was opened after one of them.
    queryKey: ["my-client-messaging", portalUserId],
    enabled: !!portalUserId,
    // A person's client row id doesn't change: don't make every open wait on this lookup.
    staleTime: 30 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select(
          "id, full_name, coach_call_access_enabled, coach_sms_access_enabled, assigned_coach_id",
        )
        .eq("user_id", portalUserId!)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const client = clientQ.data;
  // Waiting, offline or failed is never "Your coach hasn't set up your profile yet"
  const clientState = queryView(clientQ as any).kind;

  // Viewing as the client must not show them as online in the coach's inbox.
  const viewingAsClient = useViewingAsClient();
  // The coach sees me "live" only while I have our chat open (not the list).
  const [coachChatOpen, setCoachChatOpen] = useState(false);
  const { peerLive: coachLive } = useChatPresence(viewingAsClient ? null : client?.id ?? null, "client", coachChatOpen);

  // The coach's name, photo and (when call / text is on) phone. Clients can't
  // read `coaches`, so this is the database's own lookup for their coach
  // (my_coach, 20270531090000_client_reads_own_coach.sql); reading the table
  // came back empty for every client: initials and no Call / Text.
  const { data: coach } = useQuery({
    queryKey: ["my-coach", client?.id, client?.assigned_coach_id],
    enabled: !!client?.id && !!client?.assigned_coach_id,
    staleTime: 10 * 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("my_coach", { _client_id: client!.id });
      if (error) throw error;
      const row = (Array.isArray(data) ? data[0] : data) as MyCoach | undefined;
      return row ?? null;
    },
  });

  // Coach row preview: latest message + whether it's unread for me (the
  // coach's latest, so "Mark as Unread" shows even after my own reply).
  const { data: coachLast } = useQuery({
    queryKey: ["coach-chat-last", client?.id],
    enabled: !!client?.id,
    refetchInterval: 30_000,
    queryFn: async () => {
      const base = () => (supabase.from("messages") as any)
        .select("body, sender_role, created_at, read_by_client_at, attachments")
        .eq("client_id", client!.id)
        .eq("is_internal_note", false)
        .in("delivery_status", ["sent", "sending"])
        .is("deleted_at", null)
        .order("created_at", { ascending: false })
        .limit(1);
      const [{ data: last }, { data: fromCoach }] = await Promise.all([
        base().maybeSingle(),
        base().neq("sender_role", "client").maybeSingle(),
      ]);
      if (!last) return null;
      const coach = fromCoach as CoachLast | null;
      return {
        ...(last as CoachLast),
        coachUnread: !!coach && !coach.read_by_client_at,
        coachText: coach ? messagePreviewText(coach.body, coach.attachments) : "",
      };
    },
  });
  useEffect(() => {
    if (!client?.id) return;
    const ch = listenChannel(`coach-chat-row-${client.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "messages", filter: `client_id=eq.${client.id}` }, () => {
        qc.invalidateQueries({ queryKey: ["coach-chat-last", client.id] });
      })
      .subscribe();
    return () => { supabase.removeChannel(ch); };
  }, [client?.id, qc]);

  // the same label a client sees on their lockscreen: Coach + first name (notification-payload.ts)
  const coachName = coachLabel(coach?.full_name);
  const coachTel = coach?.phone ? String(coach.phone).replace(/[^+\d]/g, "") : "";
  const callEnabled = !!client?.coach_call_access_enabled && !!coachTel;
  const smsEnabled = !!client?.coach_sms_access_enabled && !!coachTel;

  const coachUnread = !!coachLast?.coachUnread;
  const coachPreview = coachLast
    ? `${coachLast.sender_role === "client" ? "You: " : ""}${messagePreviewText(coachLast.body, coachLast.attachments)}`
    : "Message your coach";

  const markCoachUnread = async () => {
    if (viewingAsClient || !client?.id) return;
    await markUnread(client.id, "client");
    qc.invalidateQueries({ queryKey: ["client-nav-badges"] });
    qc.invalidateQueries({ queryKey: ["coach-chat-last", client.id] });
    toast.success("Marked as unread");
  };

  // Always first in the list, iMessage style: it can be marked unread, never
  // unpinned, muted or deleted.
  const pinned: PinnedChat = {
    id: "coach",
    name: coachName,
    avatarUrl: coach?.photo ?? null,
    storyUserId: coach?.user_id ?? null,
    live: coachLive,
    preview: coachPreview,
    at: coachLast?.created_at ?? null,
    searchText: `${coachName} coach ${coachLast?.body ?? ""}`,
    unread: coachUnread,
    markUnread: markCoachUnread,
    onOpenChange: setCoachChatOpen,
    openOnArrival: !!msg,
    markRead: async () => {
      if (viewingAsClient || !client?.id) return;
      await markRead(client.id, "client");
      qc.invalidateQueries({ queryKey: ["client-nav-badges"] });
      qc.invalidateQueries({ queryKey: ["coach-chat-last", client.id] });
    },
    renderThread: ({ onBack }) => (
      <>
      <header
        className="flex items-center gap-2.5 border-b border-border bg-card/80 px-3 py-2 backdrop-blur supports-[backdrop-filter]:bg-card/60 md:px-6"
      >
        <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0 md:hidden" onClick={onBack} aria-label="All chats">
          <ChevronLeft className="h-5 w-5" />
        </Button>
        <LiveAvatar live={coachLive} size={40} tag={false}>
          <UserAvatar
            src={coach?.photo ?? null}
            name={coachName}
            size={40}
          />
        </LiveAvatar>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-bold tracking-tight">{coachName}</div>
          <div className="truncate text-[11px] text-muted-foreground">
            {coachLive ? (
              <LiveMark className="font-semibold" size={6}>Live in chat</LiveMark>
            ) : (
              "Direct line · usually replies within a day"
            )}
          </div>
        </div>
        {/* Call stays one tap (urgent only, behind its own confirm); Text and
            Mark as unread are rarer, so they share one ⋯. All neutral: the chat
            is the main thing on this screen. */}
        {callEnabled && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-10 w-10 shrink-0"
            title={`Call ${coachName}`}
            disabled={viewingAsClient}
            aria-label={`Call ${coachName}`}
            onClick={() => setConfirm("call")}
          >
            <Phone className="h-5 w-5" />
          </Button>
        )}
        {(smsEnabled || client?.id) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label="More options">
                <MoreHorizontal className="h-5 w-5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              {smsEnabled && (
                // after the menu has closed, so the confirm takes focus cleanly
                <DropdownMenuItem disabled={viewingAsClient} className="min-h-10" onSelect={() => window.setTimeout(() => setConfirm("sms"), 0)}>
                  <MessageSquare className="mr-2 h-4 w-4" /> Text {coachName}
                </DropdownMenuItem>
              )}
              {client?.id && (
                <DropdownMenuItem disabled={viewingAsClient} className="min-h-10" onSelect={() => void markCoachUnread()}>
                  <Mail className="mr-2 h-4 w-4" /> Mark as unread
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>
        {!client && clientState === "loading" ? (
          <ThreadSkeleton />
        ) : !client && clientState === "offline" ? (
          <div className="p-6"><OfflineState what="your messages" /></div>
        ) : !client && clientState === "error" ? (
          <div className="p-6"><ErrorState error={clientQ.error} what="your messages" onRetry={() => clientQ.refetch()} retrying={clientQ.isFetching} /></div>
        ) : !client ? (
          <div className="p-6">
            <Card className="border-border bg-card p-6 text-sm text-muted-foreground">
              Your coach hasn't set up your profile yet. Messaging will be available once they do.
            </Card>
          </div>
        ) : (
          <MessageThread clientId={client.id} role="client" retainedMemberChat={isSelfServe && !viewingAsClient} fullBleed peerAvatarPath={coach?.photo ?? null} focusMessageId={msg ?? null} />
        )}
      </>
    ),
  };

  const supportRow = supportRowFor(support.messages, support.thread?.unread_for_member);
  const supportPin: PinnedChat = {
    id: SUPPORT_PIN_ID,
    name: SUPPORT_CHAT_NAME,
    avatarUrl: supportFace(),
    preview: supportRow.preview,
    at: supportRow.at,
    unread: supportRow.unread,
    searchText: `${SUPPORT_CHAT_NAME} help support app account question bug ${support.messages[support.messages.length - 1]?.body ?? ""}`,
    openOnArrival: openSupport,
    markRead: async () => {
      if (support.previewing) return;
      await markSupportRead();
      qc.invalidateQueries({ queryKey: support.key });
      qc.invalidateQueries({ queryKey: ["client-nav-badges"] });
    },
    renderThread: ({ onBack }) => <SupportConversation onBack={onBack} />,
  };
  // a member has no coach chat; wait for the tier rather than flash the coach's row
  // a Premium member's Cleo (weekly recaps) after them; nobody else has it
  const cleoPin = useCleoPin();
  // The coach chat belongs to the person: a self-serve account (handling only, downgraded) keeps any
  // conversation it already has; one with no history has just Support.
  const coachChatLoading = isSelfServe && !!client?.id && coachLast === undefined;
  const hasCoachChat = !isSelfServe || !!coachLast;
  const basePins: PinnedChat[] = tierLoading || coachChatLoading ? [] : hasCoachChat ? [pinned, supportPin] : [supportPin];
  const pins: PinnedChat[] = cleoPin && !tierLoading ? [...basePins, cleoPin] : basePins;

  return (
    <div
      className="phone-column fixed inset-x-0 z-30 flex flex-col bg-background md:static md:inset-auto md:z-auto md:h-full md:flex-1"
      style={{
        // Anchor the chat to the iOS Visual Viewport. --vv-h / --vv-top are
        // updated live by useKeyboardOpen() so the container shrinks and
        // re-positions when the on-screen keyboard opens (100dvh alone does
        // NOT shrink on iOS Safari, which is what creates the dead black
        // gap above the keyboard). Falls back to 100dvh on browsers without
        // the Visual Viewport API.
        // --app-top-chrome is the whole bar above it: the notch the bar is
        // padded for plus its row (styles.css), so the chat starts BELOW the
        // top bar instead of covering it on a notched iPhone.
        top: "calc(var(--vv-top, 0px) + var(--app-top-chrome, 0px))",
        height:
          "calc(var(--vv-h, 100dvh) - var(--app-top-chrome, 0px) - var(--bottom-nav-clearance, 0px))",
      }}
    >
      {/* One inbox, like iMessage: the coach chat a normal row pinned first,
          then your own pins, then groups and 1:1 chats by most recent. Only
          chat? It opens straight into it, and back still shows the list. */}
      <div className="min-h-0 flex-1">
        <GroupChatErrorBoundary>
          <GroupChatsPane pinned={pins} />
        </GroupChatErrorBoundary>
      </div>

      <AlertDialog open={confirm !== null} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-warning" />
              For urgent or important matters only
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === "call"
                ? `Calling ${coachName} directly should only be used when something is urgent or important. For everything else, please use the chat above so your coach can reply when available.`
                : `Texting ${coachName} directly should only be used when something is urgent or important. For everything else, please use the chat above so your coach can reply when available.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction asChild>
              <a
                href={confirm === "call" ? `tel:${coachTel}` : `sms:${coachTel}`}
                onClick={() => setConfirm(null)}
              >
                {confirm === "call" ? "Call now" : "Text now"}
              </a>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
