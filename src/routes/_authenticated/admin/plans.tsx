import { createFileRoute, redirect } from "@tanstack/react-router";

/** Plans lives in Sales (one place for money, plans and packages); old links and pushes land there. */
export const Route = createFileRoute("/_authenticated/admin/plans")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/sales", search: { tab: "plans" } as any, replace: true });
  },
});
