import { createFileRoute, redirect } from "@tanstack/react-router";

/**
 * Moved (Dec 2 2026): legal documents are written, published and read back in
 * Forms → Agreements → Documents (LegalDocumentsPanel,
 * src/route-pages/_authenticated/admin/legal-documents.tsx), beside the
 * requirements that ask people for them. This address only redirects, so old
 * links, bookmarks and "Admin → Legal" in Cleo's answers keep working.
 */
export const Route = createFileRoute("/_authenticated/admin/legal")({
  beforeLoad: () => {
    throw redirect({
      to: "/admin/forms",
      search: { tab: "requirements", view: "documents" } as any,
      replace: true,
    });
  },
});
