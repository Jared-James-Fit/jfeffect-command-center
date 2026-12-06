/**
 * What each side is shown of a resolved requirement (engine.ts). Pure types,
 * shared by the server (requirements.server.ts) and the screens.
 */
import type { ResolvedRequirement } from "./engine";
import type { RequirementRule } from "./model";

/** What a person sees of their own (never the owner's notes). */
export type MyRequirement = Omit<ResolvedRequirement, "exemption"> & {
  description: string | null;
  exempt: boolean;
};

/** What staff see: the owner's exemption and assignment notes included. */
export type StaffRequirement = ResolvedRequirement & {
  description: string | null;
  assignmentNote: string | null;
};

export type PersonRow = {
  userId: string;
  clientId: string | null;
  name: string;
  kind: "client" | "team";
  roles: string[];
  items: StaffRequirement[];
  open: number;
};

export type RuleRow = RequirementRule & { kind: "team" | "client"; audienceText: string };

export type AccountRecord = {
  id: string;
  kind: "legal_acceptance" | "coaching_signature" | "form_submission" | "consent" | "document" | "ai_consent" | "monthly_reminder";
  title: string;
  detail: string;
  at: string;
  /** Team documents are only ever the person's and the admin's. */
  team: boolean;
  revoked: boolean;
};
