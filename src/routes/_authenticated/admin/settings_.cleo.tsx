/**
 * Cleo's Control Center (Admin → Settings → Cleo). Admins only: the page says
 * so to anyone else, and every server function behind it checks again.
 */
import { createFileRoute } from "@tanstack/react-router";
import { Loader2 } from "lucide-react";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { useAuth } from "@/lib/auth";
import { CleoControlCenter } from "@/components/cleo/control/control-center";

export const Route = createFileRoute("/_authenticated/admin/settings_/cleo")({ component: CleoSettingsPage });

function CleoSettingsPage() {
  const { accountRole, loading } = useAuth();
  if (loading) return <Loader2 className="m-4 h-5 w-5 animate-spin" />;
  if (accountRole !== "admin") {
    return (
      <div className="mx-auto max-w-3xl space-y-4 p-4">
        <PageHeader title="Cleo" />
        <Card className="p-4 text-[13px] text-muted-foreground">Only an admin can manage Cleo's settings.</Card>
      </div>
    );
  }
  return <CleoControlCenter />;
}
