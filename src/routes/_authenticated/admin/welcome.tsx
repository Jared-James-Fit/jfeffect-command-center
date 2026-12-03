import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/app-shell";
import { CoachWelcomePage } from "@/components/coach-shell/coach-welcome-page";

export const Route = createFileRoute("/_authenticated/admin/welcome")({
  head: () => ({ meta: [{ title: "Welcome · JF Effect" }] }),
  component: () => <CoachWelcomePage />,
});
