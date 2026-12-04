import {
  Activity,
  Trophy,
  Apple,
  CalendarCheck,
  DollarSign,
  Dumbbell,
  FileText,
  LayoutDashboard,
  MessagesSquare,
  TrendingUp,
} from "lucide-react";
import { TAB_VALUES, type TabValue } from "./client-tab-values";

export type WorkspaceTab =
  | "summary"
  | "training"
  | "nutrition"
  | "cardio"
  | "competition"
  | "meetings"
  | "metrics"
  | "documents"
  | "sessions"
  | "purchases"
  | "info"
  | "goals-setup"
  | "coaching"
  | "notes"
  | "files"
  | "account";

/**
 * Primary bar = the work you do with a client, in the order you do it.
 * Cardio is its own tab beside Nutrition (Nov 23 2026): its own plan, builder,
 * history and Cleo, connected to nutrition and training through one client read.
 * Competition follows it (Nov 24 2026): every meet's preparation, the field,
 * the strategy and the meet day, prepared on its own schedule. Meetings
 * (Nov 25 2026) is every coaching conversation: prepared, presented, remembered.
 * Training also holds program setup; Progress holds metrics, lift
 * analytics and lift videos; Forms holds agreements; Billing holds sales
 * and billing. Profile/setup pages live under More.
 */
export const CLIENT_WORKSPACE_PRIMARY_TABS = [
  { value: "summary", label: "Summary", icon: LayoutDashboard },
  { value: "training", label: "Training", icon: Dumbbell },
  { value: "nutrition", label: "Nutrition", icon: Apple },
  { value: "cardio", label: "Cardio", icon: Activity },
  { value: "competition", label: "Competition", icon: Trophy },
  { value: "meetings", label: "Meetings", icon: MessagesSquare },
  { value: "metrics", label: "Progress", icon: TrendingUp },
  { value: "documents", label: "Forms", icon: FileText },
  { value: "sessions", label: "Sessions", icon: CalendarCheck },
  { value: "purchases", label: "Billing", icon: DollarSign },
] satisfies { value: WorkspaceTab; label: string; icon: typeof LayoutDashboard }[];

export const CLIENT_WORKSPACE_MORE_TABS = [
  { value: "info", label: "Client details" },
  { value: "goals-setup", label: "Goals & intake" },
  { value: "coaching", label: "Coaching setup" },
  { value: "notes", label: "Coach notes" },
  { value: "files", label: "Documents" },
  { value: "account", label: "Login & access" },
] satisfies { value: WorkspaceTab; label: string }[];

/** Old tab ids → where that content lives now (links, notifications, bookmarks). */
export const LEGACY_WORKSPACE_TABS: Record<string, WorkspaceTab> = {
  "program-setup": "training",
  analytics: "metrics",
  "lift-videos": "metrics",
  agreements: "documents",
  forms: "documents",
  // Check-in pushes and the bell link here; the conversations live on Forms.
  "check-ins": "documents",
  billing: "purchases",
  profile: "info",
  messages: "summary",
};

/** Resolve links to the same workspace tab in the overlay and on the full page. */
export function resolveClientWorkspaceTab(value?: string): TabValue | undefined {
  if (!value) return undefined;
  const target = LEGACY_WORKSPACE_TABS[value] ?? value;
  return TAB_VALUES.find((tab) => tab === target);
}
