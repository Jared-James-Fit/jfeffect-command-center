import type { DirectoryRow } from "./clients-directory.functions";
import { DIRECTORY_FILTER_KEYS, emptyCounts, type DirectoryFilterKey } from "./clients-directory-filters";
import { SERVICE_NAMES, type ServiceFilter } from "./client-service-organization";
import type { DirectoryServiceClassification, HandlingDirectoryItem } from "./client-service-organization.server";
import type { HandlingStatus } from "./competition/handling";

export function directoryServiceLabel(result: DirectoryServiceClassification): string {
  const { organization: o } = result;
  const primaryEdited = o.primary && (o.primary !== o.detected[0] || o.preferences.primary === o.primary);
  let label = o.primary ? result.label : o.free ? "Free app" : o.detected.length ? "No service classifications" : o.membership;
  if (o.primary && (primaryEdited || o.primary === "handling" || o.primary === "competition_prep" ||
      (o.primary === "nutrition" && !result.package) || (o.primary === "personal_training" && !/personal training/i.test(label)))) {
    label = SERVICE_NAMES[o.primary];
  }
  if (o.primary && o.primary !== "handling" && o.services.includes("handling")) label += " + meet handling";
  return label;
}

export function applyDirectoryServices(r: DirectoryRow, result: DirectoryServiceClassification): DirectoryRow {
  const { organization: o, assignments } = result;
  const handles = o.services.includes("handling");
  const meet = result.handlingMeet;
  const handling = o.preferences.overrides.handling === false ? [] : handles
    ? [...assignments, ...(meet ? [{ ...meet, status: assignments.some((item) => item.active) ? null : meet.status }] : [])]
    : assignments.filter((item) => item.status === "completed" || item.status === "cancelled");
  const payment = result.paymentState;
  const row: DirectoryRow = {
    ...r,
    service_label: directoryServiceLabel(result),
    service_kind: result.nutritionOnly ? "nutrition" : undefined,
    directory_group: o.services.includes("nutrition") && o.services.every((k) => k === "nutrition" || k === "handling")
      && (result.nutritionOnly || Object.keys(o.preferences.overrides).length > 0) ? "nutrition" : undefined,
    program_expected: result.program,
    handling,
    handling_effective: handles,
    handling_setup_required: handles && !handling.some((item) => item.active && item.meet && item.date),
    f_needs_setup: r.f_needs_setup && !r.last_login_at && !["Account Created", "Active"].includes(r.account_status ?? ""),
    f_missing_program: result.program && r.f_missing_program,
    f_program_ending: result.program && r.f_program_ending,
    f_missed_workouts: result.program && r.f_missed_workouts,
    f_inactive: result.program && r.f_inactive,
    f_missing_nutrition: result.nutrition && r.f_missing_nutrition,
    f_missing_cardio: result.cardio && r.f_missing_cardio,
    f_needs_review: result.reviews && r.f_needs_review,
    f_no_contract: result.contract && r.f_no_contract,
    coaching_agreement_status: result.contract ? r.coaching_agreement_status : null,
    payment_state: payment,
    f_payment_issue: payment === "past_due",
    f_no_payment: payment === "not_set_up",
    f_payment_pending: payment === "pending",
  };

  const actions = [
    [row.f_payment_issue, "payment", "Resolve Payment"],
    [row.f_needs_setup, "setup", "Open Client"],
    [row.f_needs_review, "review", "Review Check-In"],
    [row.f_no_payment, "payment", "Set Up Payment"],
    [row.f_no_contract, "open", "Open Client"],
    [row.f_missing_program, "assign", "Assign Program"],
    [row.f_program_ending, "next_phase", "Build Next Phase"],
    [row.f_missing_nutrition || row.f_missing_cardio, row.f_missing_nutrition ? "nutrition" : "cardio",
      row.f_missing_nutrition ? "Update Nutrition" : "Update Cardio"],
  ] as const;
  const index = actions.findIndex(([needed]) => needed);
  row.priority = index < 0 ? 10 : index + 1;
  const action = actions[index];
  row.next_action = action ? { kind: action[1], label: action[2] } : { kind: "open", label: "Open Client" };
  return row;
}

export function rowDirectoryFlags(r: DirectoryRow): DirectoryFilterKey[] {
  const activated = r.account_status === "Account Created" || r.account_status === "Active" || !!r.last_login_at;
  const matches: Record<DirectoryFilterKey, boolean> = {
    needs_setup: !!r.f_needs_setup && !activated,
    needs_review: !!r.f_needs_review,
    program_ending: !!r.f_program_ending,
    payment_issues: !!r.f_payment_issue,
    no_payment: r.payment_state === "not_set_up",
    payment_pending: r.payment_state === "pending",
    new_clients: !!r.f_new_client,
    missed_workouts: !!r.f_missed_workouts,
    inactive: !!r.f_inactive,
    no_contract: !!r.f_no_contract,
    no_program: !!r.f_missing_program,
    no_nutrition: !!r.f_missing_nutrition,
    no_cardio: !!r.f_missing_cardio,
  };
  return DIRECTORY_FILTER_KEYS.filter((k) => matches[k]);
}

export type HandlingView = HandlingStatus | "active";

export function belongsInHandling(r: DirectoryRow, view: HandlingView): boolean {
  return view === "active"
    ? r.handling_effective ?? !!r.handling?.some((h) => h.active)
    : !!r.handling?.some((h) => h.status === view);
}

export type UpcomingHandlingMeet = {
  name: string;
  meet_date: string | null;
  is_primary: boolean;
  prep: { status: string; archived: boolean; start_date: string | null; end_date: string | null } | null;
};

/** Existing meet preparation gives the directory a status without creating a handling assignment. */
export function handlingMeetFromCompetitions(meets: UpcomingHandlingMeet[], today: string): HandlingDirectoryItem | undefined {
  const upcoming = meets.filter((meet) => meet.meet_date && meet.meet_date >= today);
  const meet = upcoming.find((item) => item.is_primary) ?? upcoming[0];
  if (!meet) return;
  const prep = meet.prep;
  const preparing = prep && !prep.archived && prep.status.toLowerCase() === "active"
    && (!prep.start_date || prep.start_date <= today) && (!prep.end_date || prep.end_date >= today);
  return { status: preparing ? "preparing" : null, active: true, meet: meet.name, date: meet.meet_date };
}

export function sortDirectory(rows: DirectoryRow[], sort: string) {
  const name = (r: DirectoryRow) => r.full_name ?? "";
  const activity = (r: DirectoryRow) => r.last_active_at ?? r.last_login_at ?? r.updated_at ?? "";
  const bySort = (a: DirectoryRow, b: DirectoryRow) => {
    switch (sort) {
      case "attention": return a.priority - b.priority;
      case "recent": return b.created_at.localeCompare(a.created_at);
      case "ending": return (a.block_end ?? "9999").localeCompare(b.block_end ?? "9999");
      case "activity": return Date.parse(activity(b)) - Date.parse(activity(a));
      default: return 0;
    }
  };
  return rows.sort((a, b) => bySort(a, b) || name(a).localeCompare(name(b)) || a.id.localeCompare(b.id));
}

export function organizeDirectoryServices(
  rows: readonly DirectoryRow[],
  classifications: ReadonlyMap<string, DirectoryServiceClassification>,
  options: {
    service: ServiceFilter; flags: DirectoryFilterKey[]; match: "any" | "all"; sort: string;
    onlyHandling?: boolean; separateNutrition: boolean; handlingView: HandlingView; page: number; size: number; mainIds: ReadonlySet<string>;
  },
) {
  const counts = emptyCounts();
  const matching: DirectoryRow[] = [];
  const handlingRows: DirectoryRow[] = [];
  let matchingTotal = 0;
  const unique = new Map(rows.map((r) => [r.id, r]));
  for (const r of unique.values()) {
    const classification = classifications.get(r.id);
    const org = classification?.organization;
    if (options.onlyHandling && !org?.services.includes("handling")) continue;
    if (options.service !== "all" && (options.service === "free" ? !org?.free : !org?.services.includes(options.service))) continue;
    const row = classification ? applyDirectoryServices(r, classification) : r;
    const inHandling = belongsInHandling(row, options.handlingView);
    const isRegularCandidate = options.mainIds.has(r.id) || options.service !== "all";
    const hasOtherService = org?.services.some((service) => service !== "handling");
    const inRegular = isRegularCandidate && (!row.handling_effective || !!hasOtherService);
    const inRoster = inRegular || row.handling_effective || inHandling;
    const flags = rowDirectoryFlags(row);
    if (inRoster) {
      counts.all++;
      for (const flag of flags) counts[flag]++;
    }
    if (options.flags.length && !(options.match === "all"
      ? options.flags.every((f) => flags.includes(f))
      : options.flags.some((f) => flags.includes(f)))) continue;

    const placed = { ...row, in_regular_directory: inRegular };
    if (row.handling_effective || row.handling?.length) handlingRows.push(placed);
    if (inRegular || inHandling) matchingTotal++;
    // Starred mode reads the unique roster whole and sorts/slices its regular placement on the page.
    if (options.separateNutrition ? inRegular : inRoster) matching.push(placed);
  }

  sortDirectory(matching, options.sort);
  const nutritionRows = options.separateNutrition ? matching.filter((r) => r.directory_group === "nutrition") : [];
  const main = options.separateNutrition ? matching.filter((r) => r.directory_group !== "nutrition") : matching;
  const offset = (options.page - 1) * options.size;
  return { rows: main.slice(offset, offset + options.size), total: main.length, matchingTotal, counts, nutritionRows, handlingRows };
}
