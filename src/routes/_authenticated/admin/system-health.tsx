import { createFileRoute } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { useAuth } from "@/lib/auth";
import { SystemHealthPage } from "@/components/admin/system-health/system-health-page";

/**
 * System Health (Dec 12 2026): is the app working, how fast, what's failing, are backups current.
 * Admin only (the server checks again). The monitor behind it raises Support alerts.
 */
export const Route = createFileRoute("/_authenticated/admin/system-health")({
  head: () => ({ meta: [{ title: "System Health · JF Effect" }] }),
  component: SystemHealthRoute,
});

function SystemHealthRoute() {
  const { accountRole, loading } = useAuth();
  if (loading) return <Loader2 className="m-4 h-5 w-5 animate-spin" />;
  if (accountRole !== "admin") {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-4">
        <PageHeader title="System Health" />
        <Card className="p-4 text-[13px] text-muted-foreground">Only an admin can see this page.</Card>
      </div>
    );
  }
  return (
    <>
      <PageHeader title="System Health" />
      <SystemHealthPage />
    </>
  );
}
