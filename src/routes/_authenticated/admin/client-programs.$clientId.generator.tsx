import { createFileRoute } from "@tanstack/react-router";
import { CoachProgramBuilder } from "@/components/coach-builder/coach-program-builder";

export const Route = createFileRoute("/_authenticated/admin/client-programs/$clientId/generator")({
  component: GeneratorRoute,
});

function GeneratorRoute() {
  const { clientId } = Route.useParams();
  return <CoachProgramBuilder clientId={clientId} />;
}
