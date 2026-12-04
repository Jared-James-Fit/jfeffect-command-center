import { ATTEMPT_CONFIRMATION_FORM } from "@/lib/competition/attempt-confirmation";
import { FINAL_MEET_PREP_FORM } from "@/lib/competition/final-meet-prep";
import { COMPETITION_FORM_TYPE } from "@/lib/competition-plan";
import { questionPrefill } from "@/lib/form-prefill";
import { formDeliveryLabel } from "@/lib/form-library";
import { MEET_CHECKLIST_FORM_TYPE } from "@/lib/meet-checklist";
import { NUTRITION_REQUEST_FORM_ID } from "@/lib/nutrition-request";

type FormIdentity = Parameters<typeof formDeliveryLabel>[0] & {
  id: string;
  kind?: string | null;
  archived?: boolean | null;
  external_url?: string | null;
};
type Question = { validation?: Record<string, unknown> | null };
export type FormConnectionEvidence = {
  questions?: Question[];
  meeting?: boolean;
  schedule?: string;
  competition?: boolean;
  fillout?: boolean;
  requirement?: "active" | "inactive";
  verified?: boolean;
};
type System = "Competition" | "Coaching" | "Client Profile" | "Account Setup" | "Training" | "Nutrition" | "Agreements" | "Forms";
type Connection = { system: System; label: string; purpose: string; updates?: string; triggers?: string; location?: string };
export type FormConnections = {
  status: "connected" | "inactive" | "unverified" | "standalone";
  connections: Connection[];
  reads: string[];
  delivery: string;
  review: string;
  provider?: string;
  protect: boolean;
};

const connection = (system: System, label: string, purpose: string, updates?: string, triggers?: string, location?: string): Connection =>
  ({ system, label, purpose, updates, triggers, location });
const prep = (purpose: string, updates: string) => connection("Competition", "Competition · Preparation", purpose, updates);
const PROFILE_FIELDS = new Set(["sex", "age_class", "weight_class"]);
const RECORD_READS: Record<string, string> = {
  sex: "Athlete profile", full_name: "Athlete profile", date_of_birth: "Athlete profile", height: "Athlete profile",
  age_class: "Competition profile", weight_class: "Competition profile", meet_name: "Competition details",
  meet_date: "Competition details", meet_weight_class: "Competition details", bodyweight: "Bodyweight logs",
  training_days: "Training schedule", training_time: "Workout history", goal: "Goals & Setup",
};
export const formConnectionLabel = (info: FormConnections) => info.status === "inactive" ? "Inactive connection"
  : info.status === "unverified" ? "Connection unverified" : info.connections[0]?.label ?? "Standalone";

export function formConnections(form: FormIdentity, evidence: FormConnectionEvidence = {}): FormConnections {
  const settings = form.settings ?? {};
  const related: Connection[] = [];
  let protect = false;
  let review = "Responses are available for coach review in Coaching Forms.";
  const type = form.form_type;
  const keys = new Set((evidence.questions ?? []).map(questionPrefill).filter(Boolean));
  const reads = new Set([...keys].flatMap(key => key && RECORD_READS[key] ? [RECORD_READS[key]] : []));
  if (form.id === ATTEMPT_CONFIRMATION_FORM) {
    related.push(connection("Competition", "Competition · Gameplan", "Collects an athlete review of the exact strategy shared for a meet.",
      "Stores the athlete’s agreement and exact-item feedback with the original strategy.",
      "Send from Gameplan or automatically within a week of the meet when competition reminders are enabled."));
    reads.add("Versioned gameplan and competition details");
    protect = true;
    review = "Agreement is recorded. Requested changes and unresolved essentials are available for coach review.";
  } else if (type === MEET_CHECKLIST_FORM_TYPE) {
    related.push(connection("Competition", "Competition · Meet Day", "Collects meet readiness and packing confirmations.",
      "Checklist answers feed readiness for the linked meet.", "Meet reminders can use the checklist when enabled."));
    reads.add("Competition details");
    protect = true;
  } else if (type === COMPETITION_FORM_TYPE) {
    related.push(prep("Collects the athlete’s competition season and strategy goals.", "Creates a structured season plan for coach review and updates applicable competition profile fields."));
    related.push(connection("Training", "Training", "Program Intelligence can read the athlete’s competition strategy."));
    protect = true;
  } else if (form.id === FINAL_MEET_PREP_FORM || settings.final_meet_prep === true) {
    related.push(prep("Collects recent lifts, readiness, goals and logistics near the meet.", "Supplies evidence for the selected competition’s preparation and gameplan refresh."));
    protect = true;
  } else if (settings.competition_cue_profile === true) {
    related.push(prep("Collects the athlete’s cue preferences for the meet.", "The coach can use reviewed cues when preparing the gameplan."));
    protect = true;
  } else if (settings.lift_request === true) {
    related.push(prep("Collects sets and linked or uploaded video for review.", "Meet-scoped responses feed preparation evidence and reference lifts."));
    protect = true;
  } else if (form.id === NUTRITION_REQUEST_FORM_ID) {
    related.push(connection("Nutrition", "Nutrition", "Collects the athlete’s nutrition update.", "Starts the nutrition planning workflow when eligible.", "Notifies the coach and can start one automatic plan per day."));
    protect = true;
  } else if (settings.system_setup === true && (type === "setup_goals" || type === "setup_competition")) {
    related.push(connection("Account Setup", "Account Setup", type === "setup_competition"
      ? "Collects competition onboarding information for eligible services." : "Collects onboarding goals and setup information.",
      "Feeds the client’s setup requirements."));
    if (type === "setup_competition") related.push(prep("Collects information used to set up a competition.", "Supplies the competition onboarding record."));
    protect = true;
  } else if (form.id === "7e57a6e1-0d0c-4e0a-8f00-00000000f001" && settings.requirement === "health_screening") {
    related.push(connection("Account Setup", "Account Setup · Health screening",
      "Collects pre-activity screening for eligible in-person clients.", "The existing requirements engine reads the screening result.",
      "A flagged answer can require staff review before the requirement counts."));
    protect = true;
  } else if (type === "pre_call") {
    related.push(connection("Coaching", "Coaching · Meetings", "Collects selected questions before a coaching meeting.", "Updates the meeting’s linked form when assigned there.",
      "A linked meeting response can notify the meeting’s coach.", "/admin/meetings"));
    protect = true;
  }
  if (evidence.schedule) {
    related.push(connection("Forms", "Check-in schedules",
      `The ${evidence.schedule} schedule references this form.`,
      "The schedule controls timing and client overrides.", undefined, "/admin/forms?tab=schedules"));
  }
  if (evidence.requirement && !related.some(item => item.system === "Account Setup")) {
    related.push(connection("Account Setup", "Account Setup · Requirements",
      "An existing requirement rule references this form.", "Responses feed the requirement status when that rule is active."));
  }
  if (evidence.competition && !related.some(item => item.system === "Competition")) {
    related.push(prep("This form has been assigned for a specific competition.", "Responses stay with the athlete and meet that requested the form."));
  }
  if (evidence.meeting && !related.some(item => item.label === "Coaching · Meetings")) {
    related.push(connection("Coaching", "Coaching · Meetings", "This form has been linked to a coaching meeting.", "A response updates the meeting’s form status.",
      "May notify the meeting’s coach.", "/admin/meetings"));
  }
  if (keys.has("sex") || (type === COMPETITION_FORM_TYPE && [...keys].some(key => key && PROFILE_FIELDS.has(key)))) {
    related.push(connection("Client Profile", "Client Profile", "Uses profile fields in the form.", "A submitted answer can update an applicable profile field."));
  } else if (reads.size && !related.some(item => item.system === "Client Profile")) {
    related.push(connection("Client Profile", "Client Profile", "Prefills configured questions from information already on file."));
  }
  let provider: string | undefined;
  if (form.kind === "external") {
    provider = evidence.fillout || /^https:\/\/[^/]*\bfillout\.com(?:\/|$)/i.test(form.external_url ?? "") ? "Fillout" : undefined;
    if (evidence.fillout) {
      related.push(connection("Forms", "Forms · Fillout", "A Fillout submission has been matched to this form.", "Matched responses are recorded in Coaching Forms."));
    }
  }
  const unverified = form.kind === "external" && !evidence.fillout || !related.length && !evidence.verified;
  return { connections: related, reads: [...reads], delivery: formDeliveryLabel(form), review, provider,
    status: related.length ? form.active === false || form.archived || evidence.requirement === "inactive" && related.length === 1 ? "inactive" : "connected" : unverified ? "unverified" : "standalone",
    protect: protect || !!evidence.meeting || !!evidence.competition || !!evidence.fillout || !!evidence.requirement || !!evidence.schedule };
}

export const matchesFormConnection = (info: FormConnections, filter: string) => filter === "all" ||
  filter === info.status || filter.startsWith("system:") && info.connections.some(row => row.system === filter.slice(7));

export function agreementConnections(source: string, archived: boolean): FormConnections {
  return {
    status: archived ? "inactive" : "connected", provider: source === "external" ? "SignNow" : undefined,
    connections: [connection("Agreements", "Agreements", "Keeps signed agreements and their original evidence available in the client’s agreement record.",
      "Stores applicable signature and acknowledgement evidence.", undefined, "/admin/agreements/signed")],
    reads: ["Agreement version and client identity"], delivery: "Agreement workflow", review: "Staff can review signing status and the original evidence.", protect: true,
  };
}

export function copyFormBehavior(form: FormIdentity) {
  // Integration identity and automation are granted by the owning workflow.
  const settings = { ...form.settings };
  for (const key of ["system_setup", "lift_request", "dynamic_final_prep", "competition_cue_profile", "final_meet_prep",
    "attempt_confirmation", "reminders", "ready_by", "auto_send", "readiness", "requirement", "needs_review"]) delete settings[key];
  const reserved = new Set([COMPETITION_FORM_TYPE, MEET_CHECKLIST_FORM_TYPE, "setup_goals", "setup_competition", "pre_call", "nutrition_update", "health_screening"]);
  return { form_type: reserved.has(form.form_type ?? "") ? "check_in" : form.form_type ?? "check_in", settings };
}

export function hasProtectedMapping(question: Question) {
  const validation = question.validation ?? {};
  return ["meet_prep", "lift_request", "competition_cue", "competition_profile", "plan_key", "session_key", "attempt_confirmation"]
    .some(key => Object.hasOwn(validation, key)) || Array.isArray(validation.items) ||
    ["sex", "age_class", "weight_class"].includes(questionPrefill(question) ?? "");
}
