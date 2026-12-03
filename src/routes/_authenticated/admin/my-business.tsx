import { createFileRoute } from "@tanstack/react-router";
import { PageHeader } from "@/components/app-shell";
import { MyBusinessPage } from "@/components/coach-shell/my-business-page";

export const Route = createFileRoute("/_authenticated/admin/my-business")({
  head: () => ({ meta: [{ title: "My business · JF Effect" }] }),
  component: () => <><PageHeader title="My business" backTo="/admin" /><MyBusinessPage /></>,
});
