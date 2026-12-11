import { createFileRoute } from "@tanstack/react-router";
import { usePageBack } from "@/components/app-shell";
import { HeaderAction } from "@/components/ui/header-action";
import { NotificationPanel } from "@/components/notification-bell";
import { NOTIFICATIONS_PAGE_SHELL_CLASS } from "@/lib/notifications-page-layout";

export const Route = createFileRoute("/_authenticated/notifications")({
  head: () => ({
    meta: [
      { title: "Notifications" },
      { name: "description", content: "Your JF Effect notification center — messages, lift videos, agreements, appointments, and check-in reviews in one place." },
    ],
  }),
  component: NotificationsPage,
});

function NotificationsPage() {
  const back = usePageBack("/");
  return (
    <div className={NOTIFICATIONS_PAGE_SHELL_CLASS}>
      <header className="mb-3 flex min-w-0 items-center gap-2">
        <HeaderAction iconOnly onClick={back} />
        <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight sm:text-xl">Notifications</h1>
      </header>

      <div className="min-w-0 flex-1 overflow-visible rounded-xl border bg-card shadow-sm">
        <NotificationPanel fullPage />
      </div>
    </div>
  );
}
