import { createFileRoute, Outlet, useNavigate, useRouterState } from "@tanstack/react-router";
import { CLIENT_VIEW_HOME } from "@/lib/launch-home";
import { useEffect, useMemo } from "react";
import { useAuth } from "@/lib/auth";
import { AppShell } from "@/components/app-shell";
import { FINANCE_BAR, STAFF_BAR, buildFinanceNav, buildInternalNav, buildInternalNavCollapsed, resolveStaffRoleTag } from "@/lib/internal-nav";
import { AdminTopBar } from "@/components/admin-top-bar";
import { TaskPopupGate } from "@/components/tasks/task-popup-gate";
import { SummerAssistant } from "@/components/summer/summer-assistant";
import { useCleoAccess } from "@/hooks/use-cleo-access";
import { ReturnToDashboardPill } from "@/components/return-to-dashboard";
import { useIsBusinessOwner, withoutOwnerOnly } from "@/lib/business-owner";
import { useBarLayout, resolveLayout, withBarActionItems, mergeNavSources } from "@/lib/floating-bar";
import { FullPageLoader } from "@/components/full-page-loader";
import { ViewOnlyStrip } from "@/components/view-only-strip";
import { TeamPreviewBanner } from "@/components/team-preview-banner";
import { CoachPovChrome } from "@/components/pov/coach-pov-chrome";
import { canEditCoachPov } from "@/lib/pov/coach-pov-browser";
import { useClientViewHandoff } from "@/components/clients/use-enter-client-pov";
import { TeamRequirementGate } from "@/components/requirements/team-requirements";

/**
 * Crew draws its own phone top bar (+ · Manage · JF Effect · heart · you), the
 * clients' bar, so the shell's steps aside there; not for the finance login,
 * whose Crew is the feed alone under the shell's bar.
 */
const CREW_OWN_BAR = ["/admin/community"] as const;

/**
 * A meeting's shared screen and the coach's script window: their own full
 * windows. Nothing of the admin's may float over them (Cleo's panel and its
 * answer toasts, task pop-ups, the return pill), since the slides window is
 * the one the coach shares.
 */
const SHARED_WINDOW_PATH = /^\/admin\/meetings\/[^/]+\/(present|script)\/?$/;

export const Route = createFileRoute("/_authenticated/admin")({
  component: AdminLayout,
});

function AdminLayout() {
  const { role, viewOnly, preview, coachPov, loading } = useAuth();
  const financeView = viewOnly && (!coachPov || coachPov.targetRole==="finance");
  const sharedWindow = useRouterState({ select: (st) => SHARED_WINDOW_PATH.test(st.location.pathname) });
  // Cleo is the admin's, and the finance login's or coaches' only while switched on (Settings → AI & Cleo).
  const cleoAccess = useCleoAccess();
  // In a coach view with Edit on, Cleo is the admin's own (it runs as them, like every change there).
  const cleoOn = coachPov ? coachPov.targetRole !== "finance" && canEditCoachPov(coachPov) : cleoAccess;
  const navigate = useNavigate();
  // "View as" a client from inside a coach view: opened here, back in the admin's own app.
  useClientViewHandoff();
  useEffect(() => {
    if (loading || !role) return;
    if (role === "admin" || role === "coach") return;
    // Members, clients and any other role (unknown / the retired media_manager): the client app, on Crew
    navigate({ to: CLIENT_VIEW_HOME, replace: true });
  }, [role, loading, navigate]);

  const isCoach = role === "coach";
  // One menu for every staff role, from the shared role-aware internal-nav
  // registry (this layout only renders for admins and coaches).
  // Membership is a section of this one menu; there is no separate mode.
  const roleTag = resolveStaffRoleTag(role) ?? (isCoach ? "coach" : "admin");
  const isOwner = useIsBusinessOwner();
  const fullNav = buildInternalNavCollapsed(roleTag);
  // Owner-only pages (Taxes & Books) stay out of other admins' menus. The
  // finance login keeps them, with its money pages first and the whole admin
  // menu after.
  const nav = financeView
    ? [...buildFinanceNav(), ...fullNav]
    : isOwner === false ? withoutOwnerOnly(fullNav) : fullNav;
  const title = coachPov ? (coachPov.targetRole==="finance"?"Finance":"Coach") : preview ? `${preview.name.split(" ")[0]} · Finance` : financeView ? "Finance" : isCoach ? "Coach" : "Admin";
  const barScope = isCoach ? "coach" : "admin";
  const savedLayout = useBarLayout(barScope);
  const customLayout = coachPov ? null : savedLayout;

  // Every staff phone bar is five plain tabs with Crew first, where the app
  // opens; More opens from the header (AppShell `moreInHeader`), the same as
  // the client app.
  // The finance login's bar starts on its home (snap, record, collect, Cleo).
  const defaultBottom = financeView ? FINANCE_BAR : STAFF_BAR;

  const bottomItems = useMemo(() => {
    if (customLayout && customLayout.slots.length > 0) {
      // Resolve against the FULL flat registry merged with the collapsed
      // shell nav. The customizer picks from the full registry, so resolving
      // against the collapsed nav alone dropped slots whose route is folded
      // into a workspace group (the real cause of the "5th slot won't save").
      const source = withBarActionItems(
        mergeNavSources(nav, buildInternalNav(roleTag)),
      );
      const resolved = resolveLayout(customLayout, source);
      if (resolved.length) return resolved;
    }
    return defaultBottom;
  }, [customLayout, nav, defaultBottom, roleTag]);

  if (loading || !role) {
    return <FullPageLoader />;
  }

  // While the effect-driven redirect is in flight, render nothing for non-admin/coach
  // so admin UI never flashes to members/clients.
  if (role !== "admin" && role !== "coach") {
    return <FullPageLoader label="Redirecting…" />;
  }

  return (
    // A team agreement marked "Required to continue" (src/lib/requirements): signed before the
    // admin app opens. It fails open (loading, an error, View as, a team preview, the owner).
    <TeamRequirementGate>
      {coachPov && <CoachPovChrome />}
      <AppShell items={nav} bottomItems={bottomItems} title={title} moreInHeader ownTopBarOn={financeView ? undefined : CREW_OWN_BAR} cleo={cleoOn}>
        <AdminTopBar />
        {!coachPov && <TeamPreviewBanner />}
        {financeView && !preview && !coachPov && <ViewOnlyStrip />}
        <Outlet />
        {!viewOnly && !sharedWindow && <TaskPopupGate />}
        {!sharedWindow && <ReturnToDashboardPill />}
        {!sharedWindow && <>{cleoOn && <SummerAssistant />}</>}
      </AppShell>
    </TeamRequirementGate>
  );
}
