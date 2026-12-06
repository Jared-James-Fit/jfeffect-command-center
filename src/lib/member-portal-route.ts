import { isCoachingOnlyPath, isLapsedMemberPath } from "@/lib/service-tier";

type RouteAccess = {
  pathname: string;
  lapsed: boolean;
  member: Parameters<typeof isLapsedMemberPath>[1];
  hasHandling: boolean;
  hasHandlingAccess: boolean;
  scopeReady: boolean;
};

/** The same destination for a signed-in athlete and an authorized preview of that athlete. */
export function memberPortalDestination(input: RouteAccess): "show" | "scope" | "home" | "billing" {
  const path = input.pathname.replace(/\/+$/, "");
  if (isCoachingOnlyPath(path)) {
    if (path !== "/portal/goals-setup") return "home";
    if (!input.scopeReady) return "scope";
    return input.hasHandling ? "show" : "home";
  }
  if (!input.lapsed || isLapsedMemberPath(path, input.member, false)) return "show";
  if (path === "/portal" || path === "/portal/competition" || path === "/portal/messages") {
    if (!input.scopeReady) return "scope";
    if (path === "/portal/messages" ? isLapsedMemberPath(path, input.member, input.hasHandlingAccess) : input.hasHandling) return "show";
  }
  return "billing";
}
