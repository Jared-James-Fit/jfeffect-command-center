/** Restricted read transport shared by the server proxy and the browser. */
export const COACH_POV_HEADER = "x-jf-coach-pov";
export const COACH_POV_PROOF = "x-jf-coach-pov-scoped";
export const COACH_POV_REFUSAL = "This action is unavailable in read-only Coach POV.";
export const COACH_POV_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// These are the stable, read-only RPCs used by the core coach screens.
// Unknown RPCs fail closed; never infer safety from a read-sounding name.
const reads = new Set([
  "coach_pov_read_identity", "admin_clients_directory", "admin_dashboard_overview",
  "staff_inbox_state", "staff_support_threads", "coached_client_ids",
  "chat_direct_threads", "chat_crew_threads",
  "community_feed", "community_feed_ranked", "community_follow_state",
  "community_activity", "community_my_settings", "community_my_notifications",
  "community_profile", "has_role", "is_business_owner",
]);

// Only these handlers run while the browser is in Coach POV. They either
// manage the grant itself or explicitly use the scoped transport.
export const COACH_POV_SERVER_FNS = new Set([
  "checkCoachPovFn", "endCoachPovFn", "getCoachPovRosterFn", "readCoachPovRestFn",
  "listClientsDirectoryFn",
]);

export type CoachPovRestRequest = {
  path: string;
  method: "GET" | "HEAD" | "POST";
  headers: Record<string,string>;
  body?: string;
};

export function allowedCoachPovRequest(path: string, method: string): boolean {
  if (path.length > 24000 || !["GET","HEAD","POST"].includes(method)) return false;
  if (!path.startsWith("/rest/v1/") || path.includes("#") || path.includes("\\")) return false;
  const route = path.split("?")[0];
  const match = /^\/rest\/v1\/(rpc\/)?([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(route);
  if (!match) return false;
  if (match[1]) return reads.has(match[2]);
  return method !== "POST";
}

export function coachPovReadHeaders(input: Headers): Record<string,string> {
  const output: Record<string,string> = {};
  for (const key of ["accept","range","range-unit","content-type"]) {
    const value = input.get(key);
    if (value) output[key] = value;
  }
  const prefer = input.get("prefer")?.split(",").map(v=>v.trim()).find(v=>/^count=(exact|planned|estimated)$/.test(v));
  if (prefer) output.prefer = prefer;
  return output;
}
