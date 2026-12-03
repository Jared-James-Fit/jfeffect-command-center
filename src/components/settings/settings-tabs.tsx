import { Link, useRouterState } from "@tanstack/react-router";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";

/**
 * Shared header for the consolidated Admin/Coach Settings workspace.
 *
 * Tabs are real routes (not query params) so OAuth callbacks, deep links,
 * and existing settings forms keep working. Visibility is role-aware.
 */
type Tab = {
  to: string;
  label: string;
  roles: Array<"admin" | "coach">;
  also?: string[];
  /** A tab that lives on another page's tab (Legal documents: Forms → Agreements → Documents). */
  search?: Record<string, string>;
};

const TABS: Tab[] = [
  { to: "/admin/account",       label: "Account",      roles: ["admin", "coach"] },
  { to: "/admin/voice",         label: "My Voice",     roles: ["admin", "coach"] },
  { to: "/admin/automations",   label: "Automations",  roles: ["admin", "coach"] },
  { to: "/admin/settings",      label: "Workspace",    roles: ["admin"] },
  { to: "/admin/apps",          label: "Integrations", roles: ["admin"] },
  // Legal documents are edited in Forms → Agreements → Documents (Dec 2 2026); /admin/legal redirects there.
  { to: "/admin/forms",         label: "Legal documents", roles: ["admin"], search: { tab: "requirements", view: "documents" } },
  { to: "/admin/floating-bar",  label: "Floating Bar", roles: ["admin", "coach"] },
  { to: "/admin/faqs",          label: "FAQ",          roles: ["admin", "coach"] },
  { to: "/admin/archives",      label: "Archive",      roles: ["admin"] },
  { to: "/admin/popups",        label: "Popups",       roles: ["admin"] },
  { to: "/admin/chat-gifs",     label: "Chat media",   roles: ["admin"], also: ["/admin/chat-sounds"] },
];

export function SettingsTabs() {
  const { role } = useAuth();
  const pathname = useRouterState({ select: (r) => r.location.pathname });
  const search = useRouterState({ select: (r) => r.location.search as Record<string, unknown> });
  const r = role === "coach" ? "coach" : "admin";
  const visible = TABS.filter((t) => t.roles.includes(r));
  return (
    <div className="border-b border-border bg-card/50">
      <div className="mx-auto max-w-7xl flex items-center gap-1 overflow-x-auto px-4 md:px-6">
        {visible.map((t) => {
          const active = t.search
            ? pathname === t.to && Object.entries(t.search).every(([k, v]) => search?.[k] === v)
            : [t.to, ...(t.also ?? [])].some((p) => pathname === p || pathname.startsWith(p + "/"));
          return (
            <Link
              key={t.label}
              to={t.to}
              search={t.search as any}
              className={cn(
                "shrink-0 border-b-2 px-3 py-3 text-sm transition-colors",
                active
                  ? "border-primary text-foreground font-medium"
                  : "border-transparent text-muted-foreground hover:text-foreground hover:border-border",
              )}
            >
              {t.label}
            </Link>
          );
        })}
      </div>
    </div>
  );
}