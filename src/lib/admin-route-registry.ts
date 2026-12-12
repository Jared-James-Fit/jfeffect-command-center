/**
 * Centralized admin route registry — single source of truth for the global
 * command palette / search. Includes pages that are NOT in the sidebar so
 * admins can reach every authorized surface from search.
 *
 * Every entry MUST have an existing route. Permissions are enforced by the
 * route loaders and DB RLS — this list just controls *visibility* in
 * search results.
 */
import {
  LayoutDashboard, Users, ClipboardList, Activity, ClipboardCheck,
  Dumbbell, Heart, Flame, ChefHat, BookOpen, FileEdit, HelpCircle,
  MessageCircle, Megaphone, Phone, LayoutTemplate, MessageSquareQuote, MessagesSquare,
  UserCheck, CreditCard, DollarSign, Ticket, Calendar, Film,
  Layers, Briefcase, Archive, UserPlus, UserCog, Settings, AlertCircle,
  FileSignature, ShoppingBag, Library, KeyRound, BarChart3, RefreshCw,
  Link as LinkIcon, Trophy, Tag, ShieldCheck, Home as HomeIcon, ListChecks,
  FileText, ExternalLink, Image as ImageIcon, PowerOff, Bell, Image,
  Mail, Smartphone, ListTodo, Database, GitBranch, Globe, Package,
  Wrench, Plus, Send, Mic, Music, Eye, Landmark, type LucideIcon,
  UsersRound, Swords, Video,
} from "lucide-react";

export type AdminRole = "admin" | "coach" | "media_manager";

export type RouteCategory =
  | "Quick Actions"
  | "Clients"
  | "Coaching"
  | "Programming"
  | "Workouts"
  | "Exercises"
  | "Nutrition"
  | "Forms & Check-Ins"
  | "Communication"
  | "Calendar"
  | "Membership"
  | "Sales & Payments"
  | "Content & Media"
  | "Team"
  | "Admin Pages"
  | "Settings"
  | "Legal & Compliance";

export type AdminRouteEntry = {
  id: string;
  label: string;
  to: string;
  category: RouteCategory;
  description?: string;
  /** Breadcrumb-style location e.g. "Admin → Membership → Notifications". */
  parent?: string;
  keywords?: string[];
  /** Roles allowed to see this in search. */
  roles: AdminRole[];
  icon: LucideIcon;
  /** Mark true for quick actions (Add Client, Create Program…). */
  isAction?: boolean;
  /** Mark hidden pages that don't appear in any sidebar. */
  hidden?: boolean;
};

const ADMIN: AdminRole[] = ["admin"];
const ADMIN_COACH: AdminRole[] = ["admin", "coach"];
const ALL: AdminRole[] = ["admin", "coach", "media_manager"];

export const ADMIN_ROUTE_REGISTRY: AdminRouteEntry[] = [
  // ── QUICK ACTIONS ───────────────────────────────────────────────────
  { id: "qa-add-client", label: "Add Client", to: "/admin/clients?new=1",
    category: "Quick Actions", isAction: true, roles: ADMIN_COACH, icon: UserPlus,
    keywords: ["create client", "new client", "invite client"] },
  { id: "qa-add-coach", label: "Add Coach", to: "/admin/team?tab=coaches&new=1",
    category: "Quick Actions", isAction: true, roles: ADMIN, icon: UserPlus,
    keywords: ["create coach", "new coach", "invite coach"] },
  { id: "qa-add-member", label: "Add App Member", to: "/admin/members/new",
    category: "Quick Actions", isAction: true, roles: ADMIN, icon: UserPlus,
    keywords: ["create member", "new app member", "invite member"] },
  { id: "qa-new-program", label: "New Program", to: "/admin/program-library?new=1",
    category: "Quick Actions", isAction: true, roles: ADMIN_COACH, icon: Plus,
    keywords: ["new template", "create template", "new program", "create program"] },
  { id: "qa-assign-program", label: "Assign Program", to: "/admin/program-assign",
    category: "Quick Actions", isAction: true, roles: ADMIN_COACH, icon: Send,
    keywords: ["assign", "give program", "push program"] },
  { id: "qa-new-exercise", label: "Create Exercise", to: "/admin/exercises?new=1",
    category: "Quick Actions", isAction: true, roles: ADMIN_COACH, icon: Plus,
    keywords: ["new exercise", "add exercise"] },
  { id: "qa-send-message", label: "Send Message", to: "/admin/messages",
    category: "Quick Actions", isAction: true, roles: ADMIN_COACH, icon: Send,
    keywords: ["dm", "chat", "compose"] },
  { id: "qa-new-checkin", label: "Create form", to: "/admin/forms?tab=builder&new=1",
    category: "Quick Actions", isAction: true, roles: ADMIN_COACH, icon: ClipboardCheck,
    keywords: ["new form", "new check in"] },
  { id: "qa-new-plan", label: "Create Nutrition Plan", to: "/admin/nutrition-targets?new=1",
    category: "Quick Actions", isAction: true, roles: ADMIN_COACH, icon: ChefHat,
    keywords: ["macros", "diet", "nutrition plan"] },
  { id: "qa-open-settings", label: "Open App Settings", to: "/admin/settings",
    category: "Quick Actions", isAction: true, roles: ALL, icon: Settings },
  { id: "qa-open-notifications", label: "Open Notifications", to: "/admin/membership/notifications",
    category: "Quick Actions", isAction: true, roles: ADMIN, icon: Bell },

  // ── CLIENTS ─────────────────────────────────────────────────────────
  { id: "clients", label: "Clients", to: "/admin/clients", category: "Clients",
    parent: "Admin → Clients", roles: ADMIN_COACH, icon: Users,
    keywords: ["roster", "client list", "people"] },
  { id: "leads", label: "Leads & Contacts", to: "/admin/crm/contacts", category: "Clients",
    parent: "Admin → CRM", roles: ADMIN, icon: UserCheck,
    keywords: ["crm", "lead", "prospects", "contacts"] },
  { id: "members-list", label: "App Members", to: "/admin/members", category: "Clients",
    parent: "Admin → Members", roles: ADMIN, icon: Users,
    keywords: ["membership members", "self guided members"] },
  { id: "client-pov", label: "Client POV", to: "/admin/client-pov", category: "Clients",
    parent: "Admin → Clients", roles: ADMIN_COACH, icon: Eye,
    keywords: ["view as client", "impersonate client", "point of view"] },

  // ── COACHING ────────────────────────────────────────────────────────
  // The Coaching Hub is gone (Nov 19 2026): Training Intel and Management are
  // Clients sorted by attention, Progress is Forms → Submissions, Schedules is
  // Forms → More → Check-in schedules.
  { id: "checkin-schedules", label: "Check-in schedules", to: "/admin/forms?tab=schedules", category: "Forms & Check-Ins",
    parent: "Admin → Forms → More", roles: ADMIN_COACH, icon: ClipboardList,
    keywords: ["schedules", "check-in schedule", "task cadence", "per-client schedule", "action centre"] },
  { id: "progress-submissions", label: "Progress photos & videos", to: "/admin/forms?tab=submissions&kind=progress", category: "Forms & Check-Ins",
    parent: "Admin → Forms → Submissions", roles: ADMIN_COACH, icon: ClipboardList,
    keywords: ["progress queue", "progress photos", "progress videos", "physique"] },
  { id: "clients-attention", label: "Clients needing attention", to: "/admin/clients?sort=attention", category: "Clients",
    parent: "Admin → Clients", roles: ADMIN_COACH, icon: Activity,
    keywords: ["training intel", "training intelligence", "management", "missed workouts", "inactive", "attention", "coaching hub"] },
  { id: "checkin-reviews", label: "Check-In Reviews", to: "/admin/check-in-reviews",
    category: "Coaching", parent: "Admin → Coaching → Forms", roles: ADMIN_COACH, icon: ClipboardCheck,
    keywords: ["weekly check in", "reviews", "client check-ins", "submissions"] },
  { id: "nutrition-dashboard", label: "Nutrition Dashboard", to: "/admin/nutrition-dashboard",
    category: "Nutrition", parent: "Admin → Coaching", roles: ADMIN_COACH, icon: ChefHat,
    keywords: ["nutrition update", "nutri", "macros review"] },
  { id: "nutrition-targets", label: "Nutrition Targets", to: "/admin/nutrition-targets",
    category: "Nutrition", parent: "Admin → Coaching", roles: ADMIN_COACH, icon: Flame,
    keywords: ["macros", "calories", "nutrition plan", "diet"] },
  { id: "cardio", label: "Cardio Targets", to: "/admin/cardio-targets",
    category: "Coaching", parent: "Admin → Coaching", roles: ADMIN_COACH, icon: Heart,
    keywords: ["conditioning", "steps", "zone 2", "liss", "hiit"] },
  { id: "warmup", label: "Warmup Protocols", to: "/admin/warmup-protocols",
    category: "Coaching", parent: "Admin → Coaching", roles: ADMIN_COACH, icon: Activity,
    keywords: ["warm up", "mobility", "prep"], hidden: true },

  // ── PROGRAMMING / WORKOUTS / EXERCISES ──────────────────────────────
  { id: "programming", label: "Programming", to: "/admin/programming", category: "Programming",
    parent: "Admin → Programming", roles: ADMIN_COACH, icon: BookOpen },
  { id: "program-library", label: "Program Library", to: "/admin/program-library",
    category: "Programming", parent: "Admin → Programming", roles: ADMIN_COACH, icon: Library,
    keywords: ["templates", "program templates"] },
  { id: "exercises", label: "Exercise Library", to: "/admin/exercises",
    category: "Exercises", parent: "Admin → Programming", roles: ADMIN_COACH, icon: Dumbbell,
    keywords: ["exercises", "movements", "lift library"] },
  { id: "recipes", label: "Recipes", to: "/admin/recipes", category: "Nutrition",
    parent: "Admin → Programming", roles: ADMIN_COACH, icon: ChefHat,
    keywords: ["meal", "food", "cooking"] },

  // ── FORMS & CHECK-INS ───────────────────────────────────────────────
  { id: "forms", label: "Forms & Workflows", to: "/admin/forms", category: "Forms & Check-Ins",
    parent: "Admin → Forms", roles: ADMIN_COACH, icon: FileEdit,
    keywords: ["form", "questionnaire", "intake"] },
  { id: "check-ins", label: "Forms Inbox", to: "/admin/forms?tab=submissions",
    category: "Forms & Check-Ins", parent: "Admin → Forms", roles: ADMIN_COACH, icon: ClipboardCheck },
  { id: "fillout-submissions", label: "Fillout Submissions", to: "/admin/fillout-submissions",
    category: "Forms & Check-Ins", parent: "Admin → Forms", roles: ADMIN_COACH, icon: FileText, hidden: true },
  { id: "coaching-agreements", label: "Coaching Agreements", to: "/admin/coaching-agreements",
    category: "Legal & Compliance", parent: "Forms & Workflows → Agreements", roles: ADMIN, icon: FileSignature,
    keywords: ["agreement", "contract", "waiver", "liability", "signed", "unsigned", "e-sign", "remind", "resend"] },
  { id: "agreements", label: "SignNow Agreements (old)", to: "/admin/agreements",
    category: "Legal & Compliance", parent: "Admin → Forms", roles: ADMIN_COACH, icon: FileSignature,
    keywords: ["agreement", "contract", "signed", "signnow"] },
  { id: "agreements-signed", label: "Signed Agreements", to: "/admin/agreements/signed",
    category: "Legal & Compliance", parent: "Admin → Forms → Agreements", roles: ADMIN, icon: FileSignature, hidden: true },

  // ── COMMUNICATION ───────────────────────────────────────────────────
  { id: "communication", label: "Communication", to: "/admin/communication",
    category: "Communication", parent: "Admin → Communication", roles: ALL, icon: MessageCircle },
  { id: "messages", label: "Messages", to: "/admin/messages",
    category: "Communication", parent: "Admin → Communication", roles: ADMIN_COACH, icon: MessageCircle,
    keywords: ["inbox", "dm", "chat", "conversations"] },
  { id: "community", label: "Crew", to: "/admin/community",
    category: "Communication", parent: "Admin → Crew", roles: ADMIN_COACH, icon: UsersRound,
    keywords: ["community", "shared workouts", "feed", "posts", "photos", "reactions", "coach recognition", "post scores", "insights", "lessons", "birthday posts"] },
  { id: "league", label: "League", to: "/admin/league",
    category: "Communication", parent: "Admin → Crew", roles: ADMIN_COACH, icon: Trophy,
    keywords: ["league", "leaderboard", "standings", "crew goal", "hall of strength", "final-week boost"] },
  { id: "athlete-records", label: "Athlete Records", to: "/admin/athlete-records",
    category: "Communication", parent: "Admin → Crew → League", roles: ADMIN_COACH, icon: Trophy,
    keywords: ["rankings", "powerlifting", "meet results", "dots", "gl points", "competition", "athlete profiles", "records"] },
  { id: "challenges", label: "Challenges", to: "/admin/challenges",
    category: "Communication", parent: "Admin → Crew", roles: ADMIN, icon: Swords,
    keywords: ["challenge", "competition", "event", "bench 225", "winnipeg 225", "leaderboard", "judge", "registration", "prizes", "sponsors"] },
  { id: "support", label: "App alerts", to: "/admin/support-alerts",
    category: "Communication", parent: "Admin → Communication", roles: ADMIN_COACH, icon: AlertCircle, hidden: true },
  { id: "call-access", label: "Call Access", to: "/admin/call-access",
    category: "Communication", parent: "Admin → Communication", roles: ADMIN, icon: Phone, hidden: true },
  { id: "cleo-settings", label: "Cleo Control Center", to: "/admin/settings/cleo",
    category: "Settings", parent: "Admin → Settings", roles: ADMIN, icon: Settings,
    description: "Cleo's personality, knowledge, memory, capabilities, approvals, model, cost and activity.",
    keywords: ["cleo", "assistant", "ai", "personality", "tone", "knowledge", "instructions", "memory", "capabilities", "permissions", "approvals", "auto run", "model", "cost", "activity", "versions", "coaching philosophy", "business rules"] },
  { id: "sms-settings", label: "SMS Settings", to: "/admin/settings/sms",
    category: "Settings", parent: "Admin → Settings", roles: ADMIN, icon: Smartphone, hidden: true },
  { id: "velocity-diagnostics", label: "Bar speed from videos", to: "/admin/settings/velocity",
    category: "Settings", parent: "Admin → Settings", roles: ADMIN, icon: Activity, hidden: true },
  { id: "chat-gifs", label: "Chat GIFs", to: "/admin/chat-gifs",
    category: "Communication", parent: "Admin → Communication", roles: ADMIN, icon: Image, hidden: true },
  { id: "chat-sounds", label: "Chat Sounds", to: "/admin/chat-sounds",
    category: "Communication", parent: "Admin → Communication", roles: ADMIN, icon: Music, hidden: true },
  { id: "popups", label: "Popups", to: "/admin/popups",
    category: "Communication", parent: "Admin → Communication", roles: ADMIN, icon: Bell, hidden: true,
    keywords: ["modal", "popup", "alert"] },

  // ── CALENDAR ────────────────────────────────────────────────────────
  { id: "calendar", label: "Calendar", to: "/admin/calendar",
    category: "Calendar", parent: "Admin → Calendar", roles: ALL, icon: Calendar,
    keywords: ["schedule", "events", "agenda"] },
  { id: "meetings", label: "Calls & Meetings", to: "/admin/meetings",
    category: "Calendar", parent: "Admin → Calendar", roles: ADMIN_COACH, icon: Video,
    keywords: ["calls", "meetings", "presentations", "slides", "suggested meetings", "book a call", "log a meeting", "meeting history"] },
  { id: "appointments", label: "Appointments", to: "/admin/appointments",
    category: "Calendar", parent: "Admin → Calendar", roles: ADMIN_COACH, icon: Calendar, hidden: true },
  { id: "booking-links", label: "Booking Links", to: "/admin/booking-links",
    category: "Calendar", parent: "Admin → Calendar", roles: ADMIN, icon: LinkIcon, hidden: true },
  { id: "pt-calendar", label: "PT Calendar", to: "/admin/pt-calendar",
    category: "Calendar", parent: "Admin → Calendar", roles: ADMIN_COACH, icon: Calendar, hidden: true,
    keywords: ["personal training"] },
  { id: "google-calendar", label: "Google Calendar", to: "/admin/google-calendar",
    category: "Calendar", parent: "Admin → Calendar", roles: ADMIN_COACH, icon: Calendar, hidden: true,
    keywords: ["calendar setup", "booking", "sync", "availability"] },

  // ── SALES & PAYMENTS ────────────────────────────────────────────────
  { id: "sales", label: "Sales Dashboard", to: "/admin/sales", category: "Sales & Payments",
    parent: "Admin → Sales", roles: ADMIN, icon: BarChart3, keywords: ["revenue", "pipeline"] },
  { id: "taxes-books", label: "Money overview", to: "/admin/sales?tab=overview", category: "Sales & Payments",
    parent: "Admin → Sales", roles: ADMIN, icon: Landmark,
    keywords: ["books", "bookkeeping", "profit", "revenue", "expenses", "spending", "owed", "receivables", "taxes & books", "dashboard", "finances"] },
  { id: "money-transactions", label: "Money in and out", to: "/admin/sales?tab=transactions", category: "Sales & Payments",
    parent: "Admin → Sales", roles: ADMIN, icon: Landmark,
    keywords: ["transactions", "ledger", "expenses", "receipts", "payments", "bookkeeping"] },
  { id: "money-taxes", label: "Taxes", to: "/admin/sales?tab=taxes", category: "Sales & Payments",
    parent: "Admin → Sales", roles: ADMIN, icon: Landmark,
    keywords: ["tax", "gst", "hst", "cra", "income tax", "cpp", "t2125", "cca", "year end", "accountant"] },
  { id: "money-reports", label: "Money reports", to: "/admin/sales?tab=reports", category: "Sales & Payments",
    parent: "Admin → Sales", roles: ADMIN, icon: Landmark,
    keywords: ["reports", "profit and loss", "p&l", "export", "csv", "pdf", "accountant", "year end package"] },
  { id: "plans", label: "Plans", to: "/admin/plans", category: "Sales & Payments",
    parent: "Admin → Sales", roles: ADMIN, icon: Layers,
    keywords: ["subscriptions", "upgrade", "downgrade", "cancel", "grandfathered", "approve coaching", "reactivation", "failed payments"] },
  { id: "payments", label: "Payments", to: "/admin/payments", category: "Sales & Payments",
    parent: "Admin → Sales", roles: ADMIN, icon: CreditCard, keywords: ["billing", "charges"] },
  { id: "purchases", label: "Purchases", to: "/admin/purchases", category: "Sales & Payments",
    parent: "Admin → Sales", roles: ADMIN, icon: ShoppingBag,
    keywords: ["orders", "transactions", "purchase records"] },
  { id: "payment-links", label: "Payment Links", to: "/admin/payment-links",
    category: "Sales & Payments", parent: "Admin → Sales", roles: ADMIN, icon: LinkIcon, hidden: true,
    keywords: ["checkout link", "billing"] },
  { id: "offers", label: "Offers / Products", to: "/admin/offers",
    category: "Sales & Payments", parent: "Admin → Sales", roles: ADMIN, icon: Tag,
    keywords: ["products", "packages", "offers"] },
  { id: "promo-codes", label: "Promo Codes", to: "/admin/promo-codes",
    category: "Sales & Payments", parent: "Admin → Sales", roles: ADMIN, icon: Ticket,
    keywords: ["discount", "coupon", "promo"] },
  { id: "sales-coaching-page", label: "Coaching Sales Page", to: "/admin/sales/coaching",
    category: "Sales & Payments", parent: "Admin → Sales", roles: ADMIN, icon: LayoutTemplate, hidden: true },
  { id: "sales-membership-page", label: "Membership Sales Page", to: "/admin/sales/membership",
    category: "Sales & Payments", parent: "Admin → Sales", roles: ADMIN, icon: LayoutTemplate, hidden: true },
  { id: "coaching-apps", label: "Coaching Applications", to: "/admin/sales/coaching-applications",
    category: "Sales & Payments", parent: "Admin → Sales", roles: ADMIN_COACH, icon: ClipboardList, hidden: true,
    keywords: ["applications", "leads", "website form"] },
  { id: "coaching-leads", label: "Applications", to: "/admin/leads",
    category: "Sales & Payments", parent: "Admin → Messages", roles: ADMIN, icon: UserPlus,
    keywords: ["leads", "applications", "members", "approve", "join", "funnel", "prospects", "text to send", "follow up"] },
  { id: "program-gaps", label: "Missing program data", to: "/admin/program-gaps",
    category: "Coaching", parent: "Admin → Messages", roles: ADMIN_COACH, icon: Dumbbell,
    keywords: ["program gaps", "missing", "rpe", "rir", "prescription", "maxes", "incomplete program"] },

  // ── MEMBERSHIP ──────────────────────────────────────────────────────
  { id: "app-insights", label: "Analytics", to: "/admin/insights",
    category: "Admin Pages", parent: "Admin → Insights", roles: ADMIN, icon: BarChart3,
    keywords: ["analytics", "app & website", "business intelligence", "active users", "live", "sessions", "retention", "cohorts", "feature adoption", "devices", "map", "geography", "website traffic", "funnel", "acquisition", "attribution", "campaigns", "mrr", "revenue", "web vitals", "errors", "cleo insights"] },
  { id: "usage-spend", label: "Usage & spend", to: "/admin/usage",
    category: "Admin Pages", parent: "Admin → Insights", roles: ADMIN, icon: BarChart3,
    keywords: ["ai cost", "openai", "sms cost", "twilio", "budget", "spend", "models", "credits"] },
  { id: "system-health", label: "System Health", to: "/admin/system-health",
    category: "Admin Pages", parent: "Admin → Insights", roles: ADMIN, icon: BarChart3,
    keywords: ["system health", "status", "uptime", "performance", "speed", "database", "storage", "backups", "errors", "failed saves", "monitoring", "alerts", "jobs", "outage", "slow"] },
  { id: "membership-home", label: "Membership Home", to: "/admin/membership",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: CreditCard },
  { id: "membership-billing", label: "Membership Billing", to: "/admin/membership/billing",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: CreditCard,
    keywords: ["subscriptions", "recurring billing", "stripe"] },
  { id: "billing-events", label: "Billing Events", to: "/admin/membership/billing-events",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: CreditCard, hidden: true },
  { id: "signup-stats", label: "Signup Stats", to: "/admin/membership/signup-stats",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: BarChart3, hidden: true },
  { id: "signup-link", label: "Signup Link", to: "/admin/membership/signup-link",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: LinkIcon, hidden: true },
  { id: "setup-links", label: "Setup Links", to: "/admin/membership/setup-links",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: LinkIcon, hidden: true },
  { id: "reset-links", label: "Password Reset Links", to: "/admin/membership/reset-links",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: KeyRound, hidden: true,
    keywords: ["reset password"] },
  { id: "membership-notifications", label: "Notifications Log", to: "/admin/membership/notifications",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: Bell, hidden: true },
  { id: "membership-action-needed", label: "Action Needed", to: "/admin/membership/action-needed",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: AlertCircle, hidden: true },
  { id: "membership-access", label: "Access Checklist", to: "/admin/membership/access-checklist",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: ListChecks, hidden: true },
  { id: "checkout-killswitch", label: "Checkout Kill-Switch", to: "/admin/membership/checkout-settings",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: PowerOff, hidden: true,
    keywords: ["pause checkout", "disable signups"] },
  { id: "membership-support", label: "Membership Support", to: "/admin/membership/support",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: MessagesSquare, hidden: true },
  { id: "membership-calendar", label: "Membership Calendar", to: "/admin/membership/calendar",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: Calendar, hidden: true },
  { id: "sms-email", label: "Membership SMS & Email", to: "/admin/membership/sms-email",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: Mail, hidden: true },
  { id: "onboarding-email", label: "Onboarding Email", to: "/admin/membership/onboarding-email",
    category: "Membership", parent: "Admin → Membership", roles: ADMIN, icon: Mail, hidden: true },
  { id: "member-plans", label: "Membership Programs", to: "/admin/member-plans",
    category: "Programming", parent: "Admin → Programming", roles: ADMIN, icon: Library,
    keywords: ["membership library", "member plans", "membership workouts", "self guided workouts", "plan library"] },

  // ── CONTENT & MEDIA ─────────────────────────────────────────────────
  // /admin/content is the Task Manager now (listed as "Tasks" below).
  { id: "content", label: "Task Manager", to: "/admin/content",
    category: "Content & Media", parent: "Admin → Content", roles: ALL, icon: Film, hidden: true },
  { id: "archives", label: "Archives", to: "/admin/archives",
    category: "Content & Media", parent: "Admin → Content", roles: ALL, icon: Archive, hidden: true },

  // ── TEAM ────────────────────────────────────────────────────────────
  { id: "team", label: "Team", to: "/admin/team", category: "Team",
    parent: "Admin → Team", roles: ADMIN, icon: Users,
    keywords: ["coaches", "staff", "people"] },
  { id: "coaches", label: "Coaches", to: "/admin/coaches", category: "Team",
    parent: "Admin → Team", roles: ADMIN, icon: UserCog },
  { id: "staff", label: "Staff", to: "/admin/staff", category: "Team",
    parent: "Admin → Team", roles: ADMIN, icon: UserCog, hidden: true },
  { id: "access-log", label: "Account access log", to: "/admin/access-log", category: "Team",
    parent: "Admin → Team", roles: ADMIN, icon: UserCog,
    keywords: ["view as", "pov", "audit", "who opened", "security", "access"] },
  { id: "activity", label: "Activity history", to: "/admin/activity", category: "Team",
    parent: "Admin → Team", roles: ADMIN, icon: UserCog,
    keywords: ["activity", "history", "audit", "changes", "cleo tasks", "who changed", "undo"] },

  // ── SETTINGS ────────────────────────────────────────────────────────
  { id: "settings", label: "Settings", to: "/admin/settings", category: "Settings",
    parent: "Admin → Settings", roles: ALL, icon: Settings },
  { id: "documents", label: "My Documents", to: "/admin/documents", category: "Settings",
    parent: "Admin → Settings", roles: ALL, icon: FileText,
    keywords: ["documents", "files", "uploads", "pdf", "templates"] },
  { id: "account", label: "My Account", to: "/admin/account", category: "Settings",
    parent: "Admin → Settings", roles: ALL, icon: UserCog },
  { id: "apps", label: "Connected Apps", to: "/admin/apps", category: "Settings",
    parent: "Admin → Settings", roles: ADMIN, icon: Package, hidden: true,
    keywords: ["integrations", "apps"] },
  { id: "automations", label: "Automations", to: "/admin/forms?tab=automations",
    category: "Forms & Check-Ins", parent: "Forms & Workflows", roles: ADMIN_COACH, icon: GitBranch,
    keywords: ["sms", "texts", "reminders", "automated messages", "daily posts", "check-in requests", "auto"] },
  { id: "faqs", label: "FAQs", to: "/admin/faqs", category: "Settings",
    parent: "Admin → Settings", roles: ADMIN_COACH, icon: HelpCircle, hidden: true },
  { id: "settings-chat", label: "Chat Settings", to: "/admin/settings/chat",
    category: "Settings", parent: "Admin → Settings", roles: ADMIN, icon: MessageCircle, hidden: true },
  { id: "settings-nutrition-auto", label: "Nutrition Automation", to: "/admin/settings/nutrition-automation",
    category: "Settings", parent: "Admin → Settings", roles: ADMIN, icon: ChefHat, hidden: true },
  { id: "coach-voice", label: "My Voice (how the app texts as you)", to: "/admin/voice",
    category: "Settings", parent: "Admin → Settings", roles: ADMIN_COACH, icon: MessageSquareQuote,
    keywords: ["voice", "tone", "slang", "emoji", "ai replies", "suggested response", "nickname"] },
  { id: "floating-bar", label: "Floating Bar Settings", to: "/admin/floating-bar",
    category: "Settings", parent: "Admin → Settings", roles: ADMIN_COACH, icon: Wrench, hidden: true },
  { id: "tasks", label: "Tasks", to: "/admin/tasks", category: "Admin Pages",
    parent: "Admin", roles: ADMIN_COACH, icon: ListTodo },

  // ── LEGAL & COMPLIANCE ──────────────────────────────────────────────
  // A view of Forms → Agreements since Dec 2 2026 (/admin/legal only redirects there).
  { id: "legal", label: "Legal documents", to: "/admin/forms?tab=requirements&view=documents",
    category: "Legal & Compliance", parent: "Admin → Forms → Agreements", roles: ADMIN, icon: FileSignature,
    keywords: ["terms", "privacy", "policy", "tos", "legal", "disclaimers", "waiver", "team agreement", "contractor agreement", "publish", "versions", "acceptances"] },
];

/** Return the entries visible to the given role. */
export function getRegistryForRole(role: AdminRole | null | undefined): AdminRouteEntry[] {
  if (!role) return [];
  return ADMIN_ROUTE_REGISTRY.filter((e) => e.roles.includes(role));
}