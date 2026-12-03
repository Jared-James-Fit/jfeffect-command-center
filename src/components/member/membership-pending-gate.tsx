/**
 * A login with no athlete record (no member, no coaching client): someone
 * who isn't approved yet, or made a login some other way. Free membership is
 * by application (membership-apply.ts), so the app says where they stand
 * instead of opening empty screens. The database is the real gate
 * (`_member_free_join` makes nothing until Jared approves them).
 */
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "@tanstack/react-router";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { AuthShell, AuthLogo } from "@/components/auth/auth-shell";
import { useAuth } from "@/lib/auth";
import { freeJoinMessage } from "@/lib/free-signup";
import { SOCIAL } from "@/lib/social-links";
import { useDirectThreads } from "@/lib/direct-chats";
import { DirectChatView, DirectRow } from "@/components/direct-chat";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";

export function MembershipPendingGate() {
  const { user, signOut } = useAuth();
  const hash = useLocation({ select: (location) => location.hash });
  const linkedChat = /^group=([0-9a-f-]{36})$/i.exec(hash.replace(/^#/, ""))?.[1];
  const [selection, setSelection] = useState<{ link?: string; open: boolean; thread?: string }>();
  const current = selection?.link === linkedChat ? selection : undefined;
  const { data: threads = [] } = useDirectThreads();
  const thread = threads.find((item) => item.group_id === (current ? current.thread : linkedChat));
  const messagesOpen = current?.open ?? !!thread;
  const openMessages = (open: boolean, thread?: string) => setSelection({ link: linkedChat, open, thread });
  const q = useQuery({
    queryKey: ["member-join-status", user?.id ?? null],
    enabled: !!user?.id,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await (supabase as any).rpc("member_free_join");
      if (error) return "unknown";
      return String(data?.status ?? "unknown");
    },
  });
  const status = q.data;
  // made a member just now (approved since the last look): the app picks it up on reload
  if ((status === "member" || status === "athlete") && typeof window !== "undefined") {
    try {
      if (!window.sessionStorage.getItem("jf_member_join_reload")) {
        window.sessionStorage.setItem("jf_member_join_reload", "1");
        window.setTimeout(() => window.location.reload(), 300);
      }
    } catch {
      /* storage blocked: they can pull to refresh */
    }
  }
  const msg = freeJoinMessage(status) ?? {
    title: "We couldn't find your membership",
    body: "Your login works, but there's no JF Effect membership on it yet. Message me and I'll sort it out.",
  };
  return (
    <AuthShell>
      <div className="text-center" data-membership-pending={status ?? "loading"}>
        <AuthLogo size={64} />
        {q.isLoading || status === "member" || status === "athlete" ? (
          <Loader2
            className="mx-auto mt-8 h-6 w-6 animate-spin text-muted-foreground"
            aria-label="Checking your membership"
          />
        ) : (
          <>
            <h1 className="mt-6 text-[24px] font-semibold leading-tight tracking-[-0.02em]">
              {msg.title}
            </h1>
            <p className="mx-auto mt-2 max-w-[320px] text-[15px] leading-relaxed text-muted-foreground">
              {msg.body}
            </p>
            <div className="mt-7 space-y-2">
              {threads.length > 0 && (
                <button type="button" onClick={() => openMessages(true)} className="h-[54px] w-full rounded-2xl bg-secondary text-[17px] font-semibold">
                  Messages
                </button>
              )}
              {status === "not_approved" ? (
                <Link
                  to="/join"
                  className="flex h-[54px] w-full items-center justify-center rounded-2xl bg-primary text-[17px] font-semibold text-primary-foreground"
                >
                  Apply free
                </Link>
              ) : (
                <a
                  href={SOCIAL.instagram.url}
                  className="flex h-[54px] w-full items-center justify-center rounded-2xl bg-secondary text-[17px] font-semibold"
                >
                  Message me
                </a>
              )}
              <button
                type="button"
                onClick={() => void signOut()}
                className="h-12 w-full rounded-2xl text-[15px] font-medium text-muted-foreground"
              >
                Sign out
              </button>
            </div>
          </>
        )}
      </div>
      <Dialog open={messagesOpen} onOpenChange={(open) => openMessages(open)}>
        <DialogContent className="flex h-[85dvh] max-h-[48rem] flex-col gap-0 overflow-hidden p-0 sm:p-0" showBackButton={false} aria-describedby={undefined}>
          <DialogTitle className="sr-only">Messages</DialogTitle>
          <div className="flex shrink-0 items-center justify-between border-b px-4 py-2">
            {thread ? <button type="button" className="h-10 text-sm" onClick={() => openMessages(true)}>All chats</button> : <span className="font-semibold">Messages</span>}
            <button type="button" className="h-10 px-2 text-sm" onClick={() => openMessages(false)}>Close</button>
          </div>
          {thread ? <DirectChatView key={thread.group_id} thread={thread} onBack={() => openMessages(true)} /> : (
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {threads.map((item) => <DirectRow key={item.group_id} thread={item} me={user?.id} selected={false} onClick={() => openMessages(true, item.group_id)} />)}
            </div>
          )}
        </DialogContent>
      </Dialog>
    </AuthShell>
  );
}
