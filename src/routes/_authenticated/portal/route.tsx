import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { AgreementAccessScreen } from "@/components/legal/agreement-access-screen";
import { AppShell } from "@/components/app-shell";
import { clientNav, clientBottomNav, selfServeNav, selfServeBottomNav } from "@/lib/admin-nav";
import { useServiceTier } from "@/lib/service-tier";
import { useGoalsServiceScope } from "@/lib/client-goals/use-goals-service-scope";
import { useMemberAccess } from "@/lib/member-access";
import { memberPortalDestination } from "@/lib/member-portal-route";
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
import { RequiredFormsGate } from "@/components/requirements/required-forms-gate";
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
  return <>
    {isImpersonating && <><PovFrame /><ClientPovBanner /></>}
    <PortalEntry />
  </>;
}

function PortalEntry() {
  const { client, isImpersonating } = useClientImpersonation();
  const { isSelfServe, loading, noAccount, tier, error, retry } = useServiceTier();
  if (error || loading || (!tier && !noAccount)) {
    return <AgreementAccessScreen title="Couldn't verify portal access" checking={loading && !error} retry={() => void retry()} />;
  }
  if (noAccount) {
    if (isImpersonating) return <AgreementAccessScreen title={client?.user_id ? "No membership found" : "No login linked"} description="This profile has no active portal account to preview." />;
    return <MembershipPendingGate />;
  }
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
  const { clientId } = useServiceTier();
  const key = JSON.stringify([user?.id, target, isImpersonating]);
  return <RequiredFormsGate key={key} clientId={clientId}><PortalAccountContent key={key} /></RequiredFormsGate>;
}

function PortalAccountContent() {
  useActivityHeartbeat();
  const { isImpersonating } = useClientImpersonation();
  // Coaching client or JF member: one portal, the coach's screens only for coaching.
  const { isSelfServe, loading: tierLoading, clientId } = useServiceTier();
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
  const portalBody = (
    <>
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
          {/* on-demand replays from Account → Help & Tutorials; page help never interrupts navigation */}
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
    </>
  );
  return (
    <PortalTabPositions.Provider value={tabPositions.current}>
      <VerifiedHomeScreenTracker userId={portalUserId} preview={isImpersonating} />
      {/* Crew draws its own top bar (+ · JF Effect · heart · you), for a coach viewing as a client too (under the banner) */}
      <AppShell items={navForShell(isSelfServe ? memberItems : clientNav, native)} bottomItems={bottomNav} title="JF Effect" moreInHeader simpleHeader ownTopBarOn={CREW_OWN_BAR} onBottomTabSwitch={tabs.switchTab}>
        {isSelfServe ? (
          <MemberGates hasHandling={hasHandling} hasHandlingAccess={hasHandlingAccess} scope={serviceScope}>
            {portalBody}
          </MemberGates>
        ) : portalBody}
      </AppShell>
    </PortalTabPositions.Provider>
  );
}

/**
 * A JF member in the portal: the coach's screens send them home; a lapsed
 * membership opens Membership (billing, account, support stay reachable),
 * with the status banner; first-time setup as before.
 */
function MemberGates({ hasHandling, hasHandlingAccess, scope, children }: {
  hasHandling: boolean;
  hasHandlingAccess: boolean;
  scope: ReturnType<typeof useGoalsServiceScope>;
  children: ReactNode;
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const access = useMemberAccess();
  const { loading, error, member, accountType, status, subscriptionStatus, hasAccess } = access;
  const lapsed = accountType === "jf_member" && !hasAccess("app_membership");
  const decision = memberPortalDestination({ pathname, lapsed, member, hasHandling, hasHandlingAccess, scopeReady: scope.ready });
  const redirect = decision === "billing" ? (isNative() ? "/portal/account" : "/portal/membership") : decision === "home" ? "/portal" : null;
  useEffect(() => {
    if (redirect && member && !error && !loading) void navigate({ to: redirect, replace: true });
  }, [redirect, navigate, member, error, loading]);

  if (error || (!loading && !member)) {
    return <AgreementAccessScreen title="Couldn't verify membership access" retry={() => void access.retry()} />;
  }
  if (decision === "scope" && scope.error) {
    return <AgreementAccessScreen title="Couldn't verify meet access" retry={() => void scope.retry()} />;
  }
  if (loading || decision === "scope" || redirect) return <AgreementAccessScreen checking />;
  return (
    <>
      {lapsed && (
        <div className="px-4 pt-4 md:px-6 md:pt-6">
          <SubscriptionRestrictedBanner status={status} subscriptionStatus={subscriptionStatus} />
        </div>
      )}
      <MemberSetupGate autoPrompt={false} />
      {children}
    </>
  );
}

export const Route = createFileRoute("/_authenticated/portal")({
  component: PortalLayout,
});
