import * as DialogPrimitive from "@radix-ui/react-dialog";
import { ChevronLeft } from "lucide-react";
import { Suspense, useEffect, useRef } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { restoreClientDirectoryPlace } from "@/lib/client-directory-place";
import { useOverlayClientId, useCloseClientProfile, useSetOverlayClientTab } from "@/lib/open-client-profile";
import { resolveClientWorkspaceTab } from "@/components/clients/client-workspace-tab-model";

// Lazy-load the heavy workspace so it only ships when a client is opened.
const ClientProfileWorkspace = lazyWithRetry(async () => {
  const mod = await import("@/route-pages/_authenticated/admin/clients.$id");
  return { default: mod.ClientProfileWorkspace };
});

const CoachWorkspace = lazyWithRetry(async () => {
  const mod = await import("@/components/account/coach-workspace");
  return { default: mod.CoachWorkspace };
});

const TeamAccountWorkspace = lazyWithRetry(async () => {
  const mod = await import("@/route-pages/_authenticated/admin/staff");
  return { default: mod.TeamAccountWorkspace };
});

function Skeleton() {
  return (
    <div className="space-y-4 p-6" aria-busy="true" aria-label="Loading client">
      <div className="flex items-center gap-3">
        <div className="h-12 w-12 jf-skeleton rounded-full bg-muted" />
        <div className="flex-1 space-y-2">
          <div className="h-5 w-1/3 jf-skeleton rounded bg-muted" />
          <div className="h-3 w-1/4 jf-skeleton rounded bg-muted" />
        </div>
      </div>
      <div className="grid gap-3 md:grid-cols-3">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="h-24 jf-skeleton rounded-lg bg-muted" />
        ))}
      </div>
      <div className="h-64 jf-skeleton rounded-lg bg-muted" />
    </div>
  );
}

export function ClientProfileOverlayMount() {
  const { clientId, clientTab, teamUserId, teamCoachId } = useOverlayClientId();
  const team = !!(teamUserId || teamCoachId);
  const close = useCloseClientProfile();
  const setTab = useSetOverlayClientTab();
  const triggerRef = useRef<Element | null>(null);

  const isOpen = !!(clientId || teamUserId || teamCoachId);
  // Capture the original trigger once, not when switching accounts inside the overlay.
  useEffect(() => {
    if (isOpen && typeof document !== "undefined") {
      triggerRef.current = document.activeElement;
    }
  }, [isOpen]);

  return (
    <DialogPrimitive.Root
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          data-client-profile-dialog=""
          className={[
            "fixed z-50 flex flex-col bg-background text-foreground shadow-2xl outline-none",
            // Mobile: full-screen sheet with safe-area padding.
            "inset-0 h-[100dvh] w-screen",
            "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]",
            // md+: centered large workspace.
            "md:inset-auto md:left-1/2 md:top-[4vh] md:h-[92vh] md:w-[95vw] md:max-w-[1400px] md:-translate-x-1/2 md:rounded-2xl md:border md:border-border",
            "lg:w-[90vw]",
            "overflow-hidden",
            "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=open]:slide-in-from-bottom-4",
          ].join(" ")}
          onOpenAutoFocus={(e) => {
            // Prevent the initial focus jump; let the workspace body receive focus naturally.
            e.preventDefault();
          }}
          onCloseAutoFocus={(e) => {
            e.preventDefault();
            const el = triggerRef.current;
            if (el instanceof HTMLElement && el.isConnected) el.focus({ preventScroll: true });
            restoreClientDirectoryPlace();
          }}
        >
          <DialogPrimitive.Title className="sr-only">{team ? "Team account workspace" : "Client workspace"}</DialogPrimitive.Title>

          {/* Dedicated mobile header keeps navigation out of the workspace content. */}
          <div className="shrink-0 border-b border-border bg-background/95 px-3 py-2 backdrop-blur md:hidden">
            <DialogPrimitive.Close
              aria-label={team ? "Back to team" : "Back to clients"}
              className="inline-flex h-11 min-w-[88px] items-center justify-start gap-1 rounded-lg px-2 text-sm font-semibold text-foreground hover:bg-secondary focus:outline-none focus:ring-2 focus:ring-ring"
            >
              <ChevronLeft className="h-5 w-5" />
              <span>Back</span>
            </DialogPrimitive.Close>
          </div>

          {/* Desktop close control remains outside the scrollable workspace. */}
          <DialogPrimitive.Close
            aria-label={team ? "Back to team" : "Back to clients"}
            className="absolute right-3 top-3 z-30 hidden h-10 min-w-[72px] items-center justify-center gap-1 rounded-full border border-border bg-background/95 px-3 text-sm font-semibold text-foreground shadow-sm backdrop-blur hover:bg-secondary focus:outline-none focus:ring-2 focus:ring-ring md:inline-flex"
          >
            <ChevronLeft className="h-4 w-4" />
            <span>Back</span>
          </DialogPrimitive.Close>

          <div className="min-h-0 flex-1 overflow-y-auto" data-scroll-restoration-id="client-profile-overlay">
            <Suspense fallback={<Skeleton />}>
              {teamCoachId ? (
                <CoachWorkspace key={teamCoachId} coachId={teamCoachId} onClose={close} />
              ) : teamUserId ? (
                <TeamAccountWorkspace key={teamUserId} userId={teamUserId} onClose={close} />
              ) : clientId ? (
                <ClientProfileWorkspace
                  key={clientId}
                  clientId={clientId}
                  initialTab={resolveClientWorkspaceTab(clientTab)}
                  embedded
                  onClose={close}
                  // the tab rides in the address, so coming back from the
                  // program editor (or any page opened from a tab) lands on it
                  onTabChange={setTab}
                />
              ) : null}
            </Suspense>
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
