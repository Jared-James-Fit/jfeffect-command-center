import { createFileRoute, redirect } from "@tanstack/react-router";

/** The virtual Crew accounts became test accounts (Team → Test accounts). */
export const Route = createFileRoute("/_authenticated/admin/virtual-accounts")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/test-accounts" });
  },
});
