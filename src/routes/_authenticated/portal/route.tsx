import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef } from "react";
import { AgreementAccessScreen } from "@/components/legal/agreement-access-screen";
import { AppShell } from "@/components/app-shell";
import { clientNav, clientBottomNav, selfServeNav, selfServeBottomNav } from "@/lib/admin-nav";
import { isCoachingOnlyPath, isLapsedMemberPath, useServiceTier } from "@/lib/service-tier";
import { useGoalsServiceScope } from "@/lib/client-goals/use-goals-service-scope";
import { useMemberAccess } from "@/lib/member-access";
import { SetupChecklistBanner } from "@/components/portal/setup-checklist-banner";
import { MemberSetupGate } from "@/components/member/member-setup-gate";
import { MemberAgreementGate } from "@/components/member/member-agreement";
import { SubscriptionRestrictedBanner } from "@/components/subscription-restricted-banner";
import { ClientPovBanner, PovFrame } from "@/components/client-pov-banner";
import { useActivityHeartbeat } from "@/hooks/use-activity-heartbeat";
import { ClientBirthdayCard } from "@/components/client-birthday-card";
import { VerifiedHomeScreenTracker } from "@/components/verified-home-screen-tracker";
import { HomeScreenSetupGate } from "@/components/home-screen-setup-gate";
import { FormPopupGate } from "@/components/form-popup-gate";
import { LegalAcceptanceGate } from "@/components/legal/legal-acceptance-gate";
import { LeagueRecapGate } from "@/components/portal/league-recap";
import { WeightUnitPrompt } from "@/components/portal/weight-unit-prompt";
import { useClientImpersonation, usePortalUserId } from "@/lib/client-impersonation";
import { useWarmClientPages } from "@/lib/portal-page-queries";
import { useCommunityActivity } from "@/lib/community.queries";
import { AiCreditsReturn } from "@/components/ai-credits/ai-credits";
import { MembershipPendingGate } from "@/components/member/membership-pending-gate";
import { TutorialGate } from "@/components/tutorials/tutorials";
import { navForShell, useNativeShell } from "@/lib/native-purchases";
import { isNative } from "@/platform";
import { useAuth } from "@/lib/auth";
import { PortalTabPositions } from "@/lib/portal-tab-scroll";
import { usePortalTabSession } from "@/components/portal/portal-tab-session";

const CREW_OWN_BAR = ["/portal/community"] as const;

function PortalLayout() {
  const { isImpersonating } = useClientImpersonation();
  const { isSelfServe, loading, noAccount, tier } = useServiceTier();
  if (isImpersonating) return <><PovFrame /><ClientPovBanner /><LegalAcceptanceGate><MemberAgreementGate><PortalContent /></MemberAgreementGate></LegalAcceptanceGate></>;
  if (loading || (!tier && !noAccount)) return <AgreementAccessScreen checking={loading} retry={() => window.location.reload()} />;
  if (noAccount) return <MembershipPendingGate />;
  return (
    <LegalAcceptanceGate>
      {isSelfServe ? <MemberAgreementGate><PortalContent /></MemberAgreementGate> : <PortalContent />}
    </LegalAcceptanceGate>
  );
}

function PortalContent() {
  const { user } = useAuth();
  const target = usePortalUserId();
  const { isImpersonating } = useClientImpersonation();
  return <PortalAccountContent key={JSON.stringify([user?.id, target, isImpersonating])} />;
}

function PortalAccountContent() {
  useActivityHeartbeat();
  const { isImpersonating } = useClientImpersonation();
  // Coaching client or JF member: one portal, the coach's screens only for coaching.
  const { isSelfServe, loading: tierLoading, noAccount, clientId } = useServiceTier();
  const serviceScope = useGoalsServiceScope(isSelfServe ? clientId : null);
  const hasHandling = serviceScope.handlingMeets.length > 0;
  const hasHandlingAccess = serviceScope.handlingMeets.some((meet) => meet.accessActive);
  const memberItems = hasHandling ? [...selfServeNav.slice(0, 2), ...clientNav.filter(i => i.to === "/portal/competition"), ...selfServeNav.slice(2)] : selfServeNav;
  // Workouts and Nutrition open from the cache: their data is fetched once the app has painted.
  const portalUserId = usePortalUserId();
  useWarmClientPages({ portalUserId, enabled: !isImpersonating && !tierLoading, nutrition: !isSelfServe });
  // No community for this account (not an active client): no centre button.
  const { data: community } = useCommunityActivity(true);
  // the iPhone app's menu has no billing or purchase pages (native-purchases.ts)
  const native = useNativeShell();
  const bottomNav = useMemo(() => {
    const base = isSelfServe ? selfServeBottomNav : clientBottomNav;
    return community?.enabled === false ? base.filter((i) => i.to !== "/portal/community") : base;
  }, [community?.enabled, isSelfServe]);
  const tabs = usePortalTabSession(bottomNav);
  const tabPositions = useRef(new Map<string, { key: string; value: unknown }>());
  // a login with no membership (not approved yet): where they stand, never empty screens
  if (noAccount) return <MembershipPendingGate />;
  return (
    <PortalTabPositions.Provider value={tabPositions.current}>
      <VerifiedHomeScreenTracker userId={portalUserId} preview={isImpersonating} />
      {/* Crew draws its own top bar (+ · JF Effect · heart · you), for a coach viewing as a client too (under the banner) */}
      <AppShell items={navForShell(isSelfServe ? memberItems : clientNav, native)} bottomItems={bottomNav} title="JF Effect" moreInHeader simpleHeader ownTopBarOn={CREW_OWN_BAR} onBottomTabSwitch={tabs.switchTab}>
        {isSelfServe && <MemberGates hasHandling={hasHandling} hasHandlingAccess={hasHandlingAccess} scopeReady={serviceScope.ready} />}
        {/* Onboarding requirements (profile photo, basic info, training schedule,
            Goals & Setup) are surfaced as a non-blocking checklist on the Home
            page — they must never lock the portal. See
            <SetupChecklistBanner /> in /portal/index.tsx. */}
        {tabs.outlet}
        {/* The setup reminder uses the target account and existing read-only POV steps.
            Keep session-owned popup gates below excluded from client previews. */}
        {clientId && portalUserId && !tierLoading && <SetupChecklistBanner key={`${isImpersonating ? "pov" : "self"}:${clientId}:${portalUserId}`} clientId={clientId} userId={portalUserId} reminderOnly />}
        {!isImpersonating && (
          <>
            <FormPopupGate />
            <HomeScreenSetupGate />
            {/* a screen's short tutorial on its first visit, once (server-side), and the hub's replays */}
            <TutorialGate />
            {/* lb or kg, asked until answered (lb meanwhile). */}
            <WeightUnitPrompt />
            {/* back from buying AI credits: add them now and say so */}
            <AiCreditsReturn />
          </>
        )}
        {/* Previous month's League Recap — first week of each month, once. */}
        <LeagueRecapGate />
        {/* Birthday card mounts LAST so its dialog stacks above other portal
            gates (setup prompts, event/form popups). */}
        <ClientBirthdayCard />
      </AppShell>
    </PortalTabPositions.Provider>
  );
}

/**
 * A JF member in the portal: the coach's screens send them home; a lapsed
 * membership opens Membership (billing, account, support stay reachable),
 * with the status banner; first-time setup as before.
 */
function MemberGates({ hasHandling, hasHandlingAccess, scopeReady }: { hasHandling: boolean; hasHandlingAccess: boolean; scopeReady: boolean }) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { isImpersonating } = useClientImpersonation();
  const { loading, hasAccess, accountType, status, subscriptionStatus, member } = useMemberAccess();
  const lapsed = !loading && accountType === "jf_member" && !hasAccess("app_membership");
  const canOpenWithoutGrant = isLapsedMemberPath(pathname, member, hasHandlingAccess);
  useEffect(() => {
    if (isCoachingOnlyPath(pathname) && !(pathname === "/portal/goals-setup" && hasHandling)) {
      if (pathname !== "/portal/goals-setup" || scopeReady) navigate({ to: "/portal", replace: true });
    }
    // the iPhone app opens no billing page: a lapsed member lands on Account there (native-purchases.ts)
    else if (scopeReady && lapsed && !isImpersonating && !canOpenWithoutGrant && !(hasHandling && (pathname === "/portal" || pathname === "/portal/competition" || pathname === "/portal/goals-setup")))
      navigate({ to: (isNative() ? "/portal/account" : "/portal/membership") as any, replace: true });
  }, [pathname, lapsed, isImpersonating, navigate, hasHandling, scopeReady, canOpenWithoutGrant]);
  return (
    <>
      {lapsed && (
        <div className="px-4 pt-4 md:px-6 md:pt-6">
          <SubscriptionRestrictedBanner status={status} subscriptionStatus={subscriptionStatus} />
        </div>
      )}
      {!isImpersonating && <MemberSetupGate autoPrompt={false} />}
    </>
  );
}

export const Route = createFileRoute("/_authenticated/portal")({
  component: PortalLayout,
});
