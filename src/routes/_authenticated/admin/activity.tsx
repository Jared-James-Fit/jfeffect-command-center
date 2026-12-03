import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { PageHeader } from "@/components/app-shell";
import { ActivityFeed } from "@/components/activity/activity-feed";
import { useAuth } from "@/lib/auth";

/**
 * Activity history across every account (admin only): what changed, on whose
 * account, who did it (a person, a client, Cleo, an automation) and whether it
 * was checked, the last year, searchable. A client's own history is their
 * profile's ⋯ → Activity history. activity_feed() answers the admin only here.
 */
export const Route = createFileRoute("/_authenticated/admin/activity")({ component: ActivityPage });

function ActivityPage() {
  const { role, loading } = useAuth() as { role: string | null; loading?: boolean };
  const navigate = useNavigate();
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-10" data-activity-page>
      <PageHeader title="Activity history" subtitle="Every change across accounts, who made it and whether it was checked." backTo="/admin/team" />
      {loading ? null : role !== "admin" ? (
        <p className="rounded-xl border p-6 text-center text-sm text-muted-foreground">
          Only the admin sees every account's activity. A client's own history is on their profile (⋯ → Activity history).
        </p>
      ) : (
        <>
          <ActivityFeed clientId={null} showClient onOpen={(href) => void navigate({ href })} />
          <p className="mt-6 text-center text-xs text-muted-foreground">
            Who opened which account with View as is in <Link to="/admin/access-log" className="font-medium text-primary">Account access</Link>.
          </p>
        </>
      )}
    </div>
  );
}
