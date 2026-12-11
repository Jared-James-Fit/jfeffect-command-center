import { isLiveListing } from "@/lib/programs/library-view";
import type { TemplateType, TrainingStyle } from "@/lib/pl-programs";

export type CoachMembershipListing = {
  id: string;
  name: string;
  public_title?: string | null;
  description?: string | null;
  training_style?: string | null;
  goal?: string | null;
  weeks?: number | null;
  days_per_week?: number | null;
  est_minutes_per_workout?: number | null;
  tags?: string[] | null;
  updated_at?: string | null;
  status: string | null;
  membership_status: string | null;
  published_payload: any;
};
const STYLES = new Set(["powerlifting", "bodybuilding", "strength", "lifestyle", "hybrid", "rehab", "conditioning", "custom"]);

/** Convert only the member-visible snapshot, never the private source template or its clients. */
export function coachMembershipTemplate(plan: CoachMembershipListing) {
  if (!isLiveListing(plan)) return null;
  const payload = plan.published_payload;
  if (!payload || typeof payload !== "object") return null;
  const template_type: TemplateType | null =
    Array.isArray(payload.blocks_data) && payload.blocks_data.length ? "full_prep" :
    Array.isArray(payload.weeks_data) && payload.weeks_data.length ? "block" : null;
  if (!template_type) return null;
  const weeks = template_type === "full_prep"
    ? payload.blocks_data.flatMap((b: any) => b.weeks_data ?? [])
    : payload.weeks_data;
  if (!weeks.length) return null;
  // Membership listings count core days; coaching templates count all days.
  const days = Math.max(0, ...weeks.map((w: any) => Array.isArray(w?.days) ? w.days.length : 0));
  if (!days) return null;
  const training_style = STYLES.has(plan.training_style ?? "") ? plan.training_style as TrainingStyle : "custom";
  return {
    id: plan.id, name: plan.public_title?.trim() || plan.name, template_type,
    training_style, description: plan.description ?? undefined, goal: plan.goal ?? undefined,
    weeks: weeks.length, days_per_week: days,
    est_duration_min: plan.est_minutes_per_workout ?? undefined,
    tags: plan.tags ?? [], payload, updated_at: plan.updated_at ?? "",
    archived: false, visibility: "private" as const,
  };
}
export type CoachMembershipTemplate = NonNullable<ReturnType<typeof coachMembershipTemplate>>;

/** A private ordinary coaching program, not a new published listing. */
export function coachMembershipCopyInput(t: CoachMembershipTemplate) {
  const { id, archived, updated_at, ...input } = t;
  return {
    ...input,
    visibility: "private" as const,
    // JF Effect + category marks a membership-only master and prevents assignment.
    // Remove the master marker on the independent coach copy; retain other useful tags.
    tags: input.tags.filter((tag) => tag.trim().toLowerCase() !== "jf effect"),
  };
}
