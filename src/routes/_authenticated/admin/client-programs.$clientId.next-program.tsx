import { createFileRoute } from "@tanstack/react-router";
import { ProgramIntelAdminOnly } from "@/components/program-intel/admin-only";
import { NextProgramWorkstation } from "@/components/program-intel/generator/workstation";
import { MAX_PROGRAM_DIRECTION_CHARS } from "@/lib/program-intel/direction-limits";

type Prefill = { notes?: string; weeks?: number; days?: number; duration?: "goal" };

export const Route = createFileRoute("/_authenticated/admin/client-programs/$clientId/next-program")({
  component: NextProgramRoute,
  // Edit with AI hands a rebuild over with the coach's words (and the weeks / days it read from them)
  validateSearch: (s: Record<string, unknown>): Prefill => {
    const num = (v: unknown) => {
      const n = Number(v);
      return Number.isInteger(n) && n > 0 ? n : undefined;
    };
    return {
      notes: typeof s.notes === "string" && s.notes.trim() && s.notes.length <= MAX_PROGRAM_DIRECTION_CHARS ? s.notes : undefined,
      weeks: num(s.weeks),
      days: num(s.days),
      duration: s.duration === "goal" ? "goal" : undefined,
    };
  },
});

function NextProgramRoute() {
  const { clientId } = Route.useParams();
  const prefill = Route.useSearch();
  return (
    <ProgramIntelAdminOnly clientId={clientId}>
      <NextProgramWorkstation clientId={clientId} prefill={prefill.notes || prefill.weeks || prefill.days || prefill.duration ? prefill : undefined} />
    </ProgramIntelAdminOnly>
  );
}
