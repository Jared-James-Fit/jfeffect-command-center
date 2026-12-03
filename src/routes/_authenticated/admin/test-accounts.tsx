import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/app-shell";
import { TestAccountsPage } from "@/components/admin/test-accounts/test-accounts-page";
import { useAuth } from "@/lib/auth";
import { Card } from "@/components/ui/card";

/** Team → Test accounts (platform admin only; the server checks too). */
export const Route = createFileRoute("/_authenticated/admin/test-accounts")({
  head: () => ({ meta: [{ title: "Test accounts · JF Effect" }] }),
  component: () => {
    const { accountRole } = useAuth();
    return (
      <>
        <PageHeader title="Test accounts" backTo="/admin" />
        {accountRole === "admin" ? <TestAccountsPage /> : <Card className="m-4 p-4 text-[13px] text-muted-foreground">Only the platform admin can see this page.</Card>}
      </>
    );
  },
});
