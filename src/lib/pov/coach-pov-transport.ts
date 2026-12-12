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
  // Existing stable, staff/participant-authorized reads from the actual Crew,
  // Messages and Tasks screens; not new privileges or a write-name heuristic.
  "community_admin_pulse", "community_series_overview", "community_series_preview",
  "community_crew_goal", "community_birthdays_upcoming", "community_birthdays_next",
  "community_members", "community_recent_completions", "community_post_points_status",
  "community_completion_preview", "community_comments", "community_post_reactors",
  "community_post", "community_follow_list", "community_saved_albums",
  "community_saved_posts", "community_user_reposts", "community_my_archived",
  "community_suggestions", "community_people_search", "community_follow_back",
  "community_post_activity", "community_reports_open", "community_moderation_settings_get",
  "crew_people", "chat_blocked_people", "task_team_members", "has_permission", "books_labels", "books_open_sales",
  // The client workspace (directory row, profile tabs, workout quick view). Each is
  // STABLE in its latest migration and decides by auth.uid(), so it answers as the coach.
  "business_charges_tax", "filming_status", "nf_form_last_used", "nf_form_library_stats",
  "openipf_status", "pl_client_max_changes_since", "pl_logged_ids", "pl_upcoming_percent_rows",
  "program_gaps", "pt_session_sale_id", "session_balance",
  "activity_feed", "client_recent_records", "cleo_allowed", "cleo_my_capabilities",
  "is_assigned_coach", "is_assigned_coach_for_client", "is_client_owner",
]);

// Only these handlers run while the browser is in Coach POV. They either
// manage the grant itself or explicitly use the scoped transport.
export const COACH_POV_SERVER_FNS = new Set([
  "checkCoachPovFn", "endCoachPovFn", "getCoachPovRosterFn", "readCoachPovRestFn",
  "listClientsDirectoryFn", "listFormSubmissionsFn", "getStaffClientIntakeFn", "meetingsBoardFn",
  "getCompetitionOverviewFn", "listPainWatchFn", "listUpcomingUnified",
  "getGoogleConnectionStatus", "listGoogleEventsRange",
  "setCoachPovModeFn", "editCoachPovProfileFn", "setCoachPovTaskStatusFn", "prepareCoachPovClientFn", "getBooksData", "getReceivables",
  "writeCoachPovRestFn", "storageCoachPovFn", "signCoachPovUploadFn",
]);

// Reviewed read handlers that run as the selected coach. requireSupabaseAuth hands each
// of them the proof-checked, read-only, coach-scoped context (never the administrator's).
// Only handlers that read, send nothing, write nothing and hand out no sign-in, setup or invite
// links belong here (a short-lived link to a file the coach can already read is fine).
// Shared loaders skip their own bookkeeping writes in this mode (inCoachPovRequest,
// coach-pov-request.server.ts); handlers with a write of their own check context.povScoped.
// Left out on purpose: admin-only reads, Stripe/Google/AI calls, release-gated meetings.
export const COACH_POV_SCOPED_FNS = new Set<string>([
  // Profile: account, agreements, goals, context, cardio, intel
  "readAccountOnboarding", "getActivityFeed", "getSignedAgreementUrl", "getIntelFn", "getSourceFactsFn",
  "previewEndBlockEarlyFn", "getCardioWorkspaceFn", "getNutritionQualityFn", "getCleoAccessFn",
  "getLifestyleFn", "getPersonalContextFn", "getAccountSetupPrefillFn", "getGoalsServiceScopeFn",
  "getServiceOrganizationFn", "adminClientAgreementDetail", "getAgreementRecord", "listCoachingPackages",
  // Meetings home, competition and meet handling
  "listEnrollments", "getSessionsHomeFn", "nextMeetingFn", "getAssessmentFn", "getCompetitionWorkspaceFn",
  "getPlanEventsFn", "getRewriteProgressFn", "handlingOpportunitiesFn", "handlingRecapFn", "listHandlingFn",
  // Forms, documents, services, headshots, health, legal, lifecycle, nutrition
  "competitionFormsFn", "getDocumentFile", "getClientServicesFn", "listFormTrackerFn", "getClientGoalsFn",
  "getClientHeadshot", "listHeadshotQueue", "getHealthProfileFn", "previewAcceptanceHistory",
  "previewLegalStatus", "getAccountHistory", "getAccountReview", "previewMembershipAgreement",
  "getFoodHistoryFn", "getManualNutritionPromptFn", "listNutritionRequestsFn",
  // Roadmap, targets, pain, plan, training quality, recovery, schedule, weight
  "getClientRoadmapFn", "roadmapBoardFn", "getCoachAssignedMealPlan", "getMemberTargetsForUser",
  "getClientPainFn", "adminGetClientPlan", "getProgramQualityFn", "getPtSessionCreditEvents",
  "getClientRecoveryFn", "getClientSchedule", "getClientCalendarSyncStatus", "getClientFeedLink",
  "getWeightManagementFn",
  // Call prep, competition evidence, training pattern, program rules, schedule manager
  "getCallPrep", "getCompetitionPrepEvidenceFn", "getCompetitionPrepVideoFn", "readAttemptConfirmationFn",
  "getClientTrainingPatternFn", "listProgramRulesFn", "getMoveContext", "getScheduleHistory",
  "getSchedulableWorkouts", "listScheduledWorkouts", "listSessionSaleProducts",
]);

export type CoachPovRestRequest = {
  path: string;
  method: "GET" | "HEAD" | "POST";
  headers: Record<string,string>;
  body?: string;
  adminView?: boolean;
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

/**
 * Edit mode (Dec 2026): the admin can change anything in the coach's workspace. A change the
 * read transport refuses (a write, or an RPC not on the read list) is sent by writeCoachPovRestFn
 * with the admin's OWN sign-in and RLS, never the coach's, and only while the server confirms an
 * active edit grant. Reads stay coach-scoped. Finance POV never writes.
 */
export const COACH_POV_WRITE_METHODS = ["POST", "PATCH", "PUT", "DELETE"] as const;
export type CoachPovWriteMethod = (typeof COACH_POV_WRITE_METHODS)[number];

export function allowedCoachPovWrite(path: string, method: string): method is CoachPovWriteMethod {
  if (path.length > 24000 || !(COACH_POV_WRITE_METHODS as readonly string[]).includes(method)) return false;
  if (!path.startsWith("/rest/v1/") || path.includes("#") || path.includes("\\")) return false;
  const match = /^\/rest\/v1\/(rpc\/)?([a-zA-Z_][a-zA-Z0-9_]*)$/.exec(path.split("?")[0]);
  if (!match) return false;
  return match[1] ? method === "POST" : true;
}

/** Headers a forwarded change keeps: what PostgREST needs to shape the write and its reply. */
export function coachPovWriteHeaders(input: Headers): Record<string,string> {
  const output: Record<string,string> = {};
  for (const key of ["accept","range","range-unit","content-type","prefer"]) {
    const value = input.get(key);
    if (value) output[key] = value.slice(0, 500);
  }
  return output;
}

export const COACH_POV_EDIT_OFF = "Turn on Edit in the coach view banner to make changes.";

/**
 * Edit mode file storage: uploads, signed links, downloads and removals of stored files
 * (photos, documents) go the same way as other changes, as the admin themselves while Edit is on.
 */
export const COACH_POV_STORAGE_METHODS = ["GET", "HEAD", "POST", "PUT", "DELETE"] as const;
export const COACH_POV_UPLOAD_MAX = 25 * 1024 * 1024;

export function allowedCoachPovStorage(path: string, method: string): boolean {
  if (path.length > 4000 || !(COACH_POV_STORAGE_METHODS as readonly string[]).includes(method)) return false;
  const route = path.split("?")[0];
  if (!route.startsWith("/storage/v1/object/") || path.includes("#") || route.includes("\\")) return false;
  // no dot segments, written out or percent-encoded
  return !route.split("/").some((seg) => /^(\.|%2e){1,2}$/i.test(seg));
}

export function coachPovStorageHeaders(input: Headers): Record<string,string> {
  const output: Record<string,string> = {};
  for (const key of ["accept","content-type","x-upsert","cache-control","range","if-none-match"]) {
    const value = input.get(key);
    if (value) output[key] = value.slice(0, 500);
  }
  return output;
}

/** Storage words that come right after /object/ and aren't bucket names. */
const STORAGE_OPS = new Set(["sign", "upload", "list", "move", "copy", "public", "authenticated", "info", "render"]);

/**
 * A file upload (supabase-js storage.upload / update): any size, videos included. The server
 * mints a one-time upload link for exactly this file (signCoachPovUploadFn, Edit checked, as the
 * admin) and the browser sends the bytes straight to storage, never through a server function.
 */
export function coachPovUploadTarget(path: string, method: string): { bucket: string; object: string } | null {
  if ((method !== "POST" && method !== "PUT") || !allowedCoachPovStorage(path, method)) return null;
  const m = /^\/storage\/v1\/object\/([^/?]+)\/([^?]+)$/.exec(path.split("?")[0]);
  if (!m || STORAGE_OPS.has(m[1])) return null;
  return { bucket: m[1], object: m[2] };
}

/** An upload to a one-time link the server already made: the link's token is the permission. */
export function isSignedUploadPut(path: string, method: string): boolean {
  if (method !== "PUT" || !allowedCoachPovStorage(path, method)) return false;
  const [route, query = ""] = path.split("?");
  return route.startsWith("/storage/v1/object/upload/sign/") && new URLSearchParams(query).has("token");
}
