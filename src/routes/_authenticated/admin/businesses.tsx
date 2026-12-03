import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/app-shell";
import { BusinessesAdminPage } from "@/components/coach-shell/businesses-admin-page";
import { useAuth } from "@/lib/auth";
import { Card } from "@/components/ui/card";

/** Team → Businesses (platform admin only; the server checks too). */
export const Route = createFileRoute("/_authenticated/admin/businesses")({
  head: () => ({ meta: [{ title: "Businesses · JF Effect" }] }),
  component: () => {
    const { accountRole } = useAuth();
    return (
      <>
        <PageHeader title="Businesses" backTo="/admin" />
        {accountRole === "admin" ? <BusinessesAdminPage /> : <Card className="m-4 p-4 text-[13px] text-muted-foreground">Only the platform admin can see this page.</Card>}
      </>
    );
  },
});
