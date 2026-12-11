import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/admin/coaching-agreements")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/forms", search: { tab: "coaching-agreements" }, replace: true });
  },
});
