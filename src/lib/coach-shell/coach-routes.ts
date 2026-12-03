/**
 * Admin pages a coach never opens (platform administration, money, the team,
 * JF Effect's own business). Pure and tested; the layout sends a coach who
 * lands on one back to their dashboard. The database still decides what a
 * coach can read: this only keeps administration out of their app.
 */
const ADMIN_ONLY = [
  "/admin/settings", "/admin/test-accounts", "/admin/virtual-accounts", "/admin/access-log", "/admin/usage",
  "/admin/insights", "/admin/leads", "/admin/businesses", "/admin/plans", "/admin/team", "/admin/membership",
  "/admin/sales", "/admin/purchases", "/admin/finance", "/admin/books", "/admin/legal", "/admin/coaches",
  "/admin/challenges", "/admin/social", "/admin/media", "/admin/community",
];

export function coachMayOpen(pathname: string): boolean {
  const p = pathname.replace(/\/+$/, "") || "/";
  return !ADMIN_ONLY.some((a) => p === a || p.startsWith(a + "/"));
}
