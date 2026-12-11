import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, type MouseEvent } from "react";
import { captureClientDirectoryPlace } from "@/lib/client-directory-place";

export type ClientProfileTab =
  | "summary"
  | "coaching"
  | "info"
  | "account"
  | "messages"
  | "nutrition"
  | "training"
  | "sessions"
  | "billing"
  | "purchases"
  | "agreements"
  | "notes"
  | "documents"
  | "media"
  | "programs";

export function useOpenClientProfile() {
  const navigate = useNavigate();
  return useCallback(
    (clientId: string, opts?: { tab?: ClientProfileTab; event?: MouseEvent }) => {
      const ev = opts?.event;
      // Honor modifier keys / middle click for "open in new tab" on real anchors.
      if (ev && (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.button === 1)) return;
      ev?.preventDefault();
      captureClientDirectoryPlace();
      navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          teamUserId: undefined,
          teamCoachId: undefined,
          memberId: undefined,
          memberTab: undefined,
          clientId,
          clientTab: opts?.tab,
        }),
        replace: false,
        resetScroll: false,
      } as any);
    },
    [navigate],
  );
}

/** Staff share the same overlay, not the client's login or data row. */
export function useOpenTeamProfile() {
  const navigate = useNavigate();
  return useCallback((teamUserId: string) => {
    navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({
        ...prev, clientId: undefined, clientTab: undefined, memberId: undefined, memberTab: undefined, teamCoachId: undefined, teamUserId,
      }),
      replace: false,
      resetScroll: false,
    } as any);
  }, [navigate]);
}

/** A coach's profile in the same overlay, by their coach record (a coach without a login has no user id). */
export function useOpenTeamCoach() {
  const navigate = useNavigate();
  return useCallback((teamCoachId: string) => {
    captureClientDirectoryPlace();
    navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({
        ...prev, clientId: undefined, clientTab: undefined, memberId: undefined, memberTab: undefined, teamUserId: undefined, teamCoachId,
      }),
      replace: false,
      resetScroll: false,
    } as any);
  }, [navigate]);
}

export function useCloseClientProfile() {
  const navigate = useNavigate();
  return useCallback(() => {
    navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => {
        const { clientId: _c, clientTab: _t, teamUserId: _staff, teamCoachId: _coach, ...rest } = prev ?? {};
        return rest;
      },
      replace: false,
      resetScroll: false,
    } as any);
  }, [navigate]);
}

/** The open overlay's tab, kept in the address (replacing, so Back skips tab taps). */
export function useSetOverlayClientTab() {
  const navigate = useNavigate();
  return useCallback(
    (tab: string) => {
      navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, clientTab: tab }),
        replace: true,
        resetScroll: false,
      } as any);
    },
    [navigate],
  );
}

export function useOverlayClientId(): { clientId?: string; clientTab?: string; teamUserId?: string; teamCoachId?: string } {
  // Read raw location search to avoid depending on parent-route validateSearch typing.
  const search = useRouterState({
    select: (s) => s.location.search as Record<string, unknown>,
  });
  const clientId = typeof search?.clientId === "string" ? (search.clientId as string) : undefined;
  const clientTab = typeof search?.clientTab === "string" ? (search.clientTab as string) : undefined;
  const teamUserId = typeof search?.teamUserId === "string" ? search.teamUserId : undefined;
  const teamCoachId = typeof search?.teamCoachId === "string" ? search.teamCoachId : undefined;
  return { clientId, clientTab, teamUserId, teamCoachId };
}