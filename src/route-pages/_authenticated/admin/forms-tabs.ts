export const WORKFLOW_SECTIONS = [
  { label: "Library", tab: "builder" },
  { label: "Inbox", tab: "submissions" },
  { label: "Automations", tab: "automations" },
  { label: "Agreements", tab: "requirements" },
] as const;

export const TABS = {
  builder: "Library",
  submissions: "Inbox",
  requests: "Inbox",
  reviews: "Inbox",
  fillout: "Inbox",
  applications: "Inbox",
  automations: "Automations",
  schedules: "Automations",
  scheduler: "Automations",
  "ai-settings": "Automations",
  integrations: "Automations",
  requirements: "Agreements",
  "coaching-agreements": "Agreements",
  "agreement-records": "Agreements",
  agreements: "Agreements",
} as const;

export type TabKey = keyof typeof TABS;
export const DEFAULT_TAB: TabKey = "builder";

export const LEGACY_TAB_ALIAS: Record<string, TabKey> = {
  native: "builder",
  "native-forms": "builder",
  "document-forms": "builder",
  "website-forms": "builder",
  "fillout-submissions": "fillout",
  "coaching-applications": "applications",
};

export const LEGACY_SUB: Record<string, string> = {
  "document-forms": "document-forms",
  "website-forms": "website",
};

export function isTab(value: unknown): value is TabKey {
  return typeof value === "string" && Object.hasOwn(TABS, value);
}

export const REQUIREMENT_VIEWS = ["people", "rules", "documents"] as const;
export type RequirementView = (typeof REQUIREMENT_VIEWS)[number];

export function isRequirementView(value: unknown): value is RequirementView {
  return REQUIREMENT_VIEWS.some((view) => view === value);
}

const KINDS = ["weekly_checkin", "nutrition_update", "form", "progress"] as const;
type Kind = (typeof KINDS)[number];

export type FormsSearch = {
  tab: TabKey;
  sub?: string;
  kind?: Kind;
  status?: "to_review";
  view?: RequirementView;
  form?: string;
  new?: 1;
};

export function readFormsSearch(raw: Record<string, unknown>): FormsSearch {
  const requested = typeof raw.tab === "string" ? raw.tab : "";
  const alias = Object.hasOwn(LEGACY_TAB_ALIAS, requested) ? LEGACY_TAB_ALIAS[requested] : undefined;
  const tab = alias ?? (isTab(requested) ? requested : DEFAULT_TAB);
  const sub = (alias ? LEGACY_SUB[requested] : undefined) ?? (typeof raw.sub === "string" ? raw.sub : undefined);
  const kind = KINDS.find((value) => value === raw.kind);
  if (tab === "submissions" && sub === "fillout" && raw.status !== "to_review") return { tab: "fillout" };
  if (tab === "submissions") return { tab, kind, status: raw.status === "to_review" ? raw.status : undefined };
  if (tab === "requests") return { tab, kind };
  if (tab === "requirements") return { tab, view: isRequirementView(raw.view) ? raw.view : undefined };
  if (tab === "builder") return {
    tab, sub, form: typeof raw.form === "string" ? raw.form : undefined,
    new: raw.new === 1 || raw.new === "1" ? 1 : undefined,
  };
  return { tab };
}
