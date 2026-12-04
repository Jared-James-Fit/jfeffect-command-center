import { createFileRoute } from "@tanstack/react-router";
import { readFormsSearch } from "@/route-pages/_authenticated/admin/forms-tabs";
import { FormsWorkspacePage } from "@/route-pages/_authenticated/admin/forms";

export const Route = createFileRoute("/_authenticated/admin/forms")({
  validateSearch: readFormsSearch,
  component: FormsWorkspacePage,
});
