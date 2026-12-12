import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/app-shell";
import { ImportStart } from "@/components/program-import/import-start";
import { ImportFlow } from "@/components/program-import/import-review";
import { ImportTargetProvider } from "@/components/program-import/import-target";

// A coach imports a program for a client: the member importer, saved as a hidden draft on the client's Training tab.
export const Route = createFileRoute("/_authenticated/admin/client-programs/$clientId/import")({
  validateSearch: z.object({
    id: z.string().uuid().optional(),
    paste: z.coerce.number().optional(),
  }),
  component: function ClientImportPage() {
    const { clientId } = Route.useParams();
    const { id, paste } = Route.useSearch();
    const client = useQuery({
      queryKey: ["client-name", clientId],
      staleTime: 5 * 60_000,
      queryFn: async () => {
        const { data } = await supabase.from("clients").select("full_name").eq("id", clientId).maybeSingle();
        return (data?.full_name as string | null) ?? null;
      },
    });
    const first = client.data?.trim().split(/\s+/)[0] ?? null;
    return (
      <ImportTargetProvider value={{ clientId, clientName: client.data ?? null }}>
        {id ? (
          <ImportFlow key={id} id={id} />
        ) : (
          <div className="mx-auto w-full max-w-2xl pb-28">
            <PageHeader title={first ? `Import a program for ${first}` : "Import a program"} backTo={`/admin/clients/${clientId}?tab=training`} />
            <ImportStart key={paste ? "paste" : "file"} startWithPaste={!!paste} />
          </div>
        )}
      </ImportTargetProvider>
    );
  },
});
