import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { usePortalUserId } from "@/lib/client-impersonation";
import { usePovAccess } from "@/lib/pov/use-pov-access";
import { useNativeShell } from "@/lib/native-purchases";
import { isFreeAccount } from "@/lib/member-setup-steps";
import { PREMIUM_KEY } from "@/lib/premium/premium";
import { useDigitalPaidAllowed } from "@/lib/service-tier";
import { getCurrentMember } from "@/lib/members.functions";
import { isSubscriptionActive, type AccountType } from "@/lib/membership";
import { isMemberAccessActive } from "@/lib/memberAccess";

export type MemberAccessSummary = {
  loading: boolean;
  error: boolean;
  retry: () => void;
  member: any | null;
  accountType: AccountType | null;
  status: string | null;
  subscriptionStatus: string | null;
  subscriptionActive: boolean;
  granted: Set<string>;
  hasAccess: (key: string) => boolean;
};

export function useMemberAccess(): MemberAccessSummary {
  const fn = useServerFn(getCurrentMember);
  // Per person: saved on the device, so another account here never opens on this one's access.
  const uid = usePortalUserId() ?? null;
  const pov = usePovAccess();
  const native = useNativeShell();
  const self = useQuery({
    queryKey: ["current-member-access", uid, native],
    enabled: !!uid && !pov.isPov,
    queryFn: () => fn(),
    staleTime: 60_000,
  });
  const result = pov.isPov ? pov : self;
  const data = result.data;
  const member = data?.member ?? null;
  const access = data?.access ?? [];
  const now = Date.now();
  const granted = new Set<string>(
    (access as any[])
      .filter((a) => a.active && (!a.expires_at || Date.parse(a.expires_at) > now))
      .map((a) => a.access_level_key as string),
  );

  // Use the canonical access helper as the single source of truth.
  // isMemberAccessActive respects: kill switch, manual override, grace period,
  // hard expiry date, and subscription status — in that priority order.
  const canonicalAccess = isMemberAccessActive(member);

  // subscriptionActive is kept for backwards-compat with components that read it,
  // but hasAccess now uses the canonical helper.
  const subscriptionActive = isSubscriptionActive(member?.status);

  return {
    loading: !uid || (pov.isPov && !pov.ready) || result.isLoading,
    error: result.isError,
    retry: () => { void result.refetch(); },
    member,
    accountType: (member?.account_type ?? null) as AccountType | null,
    status: member?.status ?? null,
    subscriptionStatus: member?.subscription_status ?? null,
    subscriptionActive,
    granted,
    // Canonical access: respects manual overrides, grace periods, hard expiry.
    // Manual override grants every key; otherwise require canonical access AND
    // a matching granted access level.
    hasAccess: (key: string) => {
      if (!canonicalAccess) return false;
      // If admin manually overrode access, grant all keys without checking rows.
      if (member?.manual_access_override === true && member?.manual_access_disabled !== true) return true;
      return granted.has(key);
    },
  };
}

/** The daily Free layout, including while access resolves and on the self-serve iPhone shell. */
export function useCompactMemberView(): boolean {
  const { member, loading, error, granted } = useMemberAccess();
  const paidAllowed = useDigitalPaidAllowed();
  return !paidAllowed || loading || error || !member || (isFreeAccount(member) && !granted.has(PREMIUM_KEY));
}
