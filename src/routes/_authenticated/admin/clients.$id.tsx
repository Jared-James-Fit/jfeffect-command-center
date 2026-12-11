import { createFileRoute } from "@tanstack/react-router";
import { z } from "zod";
import { resolveClientWorkspaceTab } from "@/components/clients/client-workspace-tab-model";
import type { TabValue } from "@/components/clients/client-tab-values";
import { ClientDetailRoute } from "@/route-pages/_authenticated/admin/clients.$id";
import { shareMeta } from "@/lib/share-meta";

export const Route = createFileRoute("/_authenticated/admin/clients/$id")({
  head: () => ({ meta: [
    { title: "Athlete workspace | JF Effect" },
    { name: "description", content: "Manage coaching, competition gameplans, itinerary and checklists in the athlete workspace." },
    ...shareMeta({ title: "JF Effect Athlete Workspace", description: "Coaching and competition preparation in one workspace." }),
  ] }),
  validateSearch: (s): { tab?: TabValue; competition?: string; assessment?: string; section?: string; form?: string } => {
    const parsed = z.object({ tab: z.string().optional(), competition: z.string().uuid().optional().catch(undefined), assessment: z.string().uuid().optional().catch(undefined), section: z.string().regex(/^[a-z]{3,12}$/).optional().catch(undefined), form: z.string().uuid().optional().catch(undefined) }).parse(s);
    return {
      tab: resolveClientWorkspaceTab(parsed.tab),
      // a competition push opens the exact assessment (competition-tab.tsx reads them)
      ...(parsed.competition ? { competition: parsed.competition } : {}),
      ...(parsed.assessment ? { assessment: parsed.assessment } : {}),
      // a competition section to open (Gameplan, Timeline, Checklist): competition-tab.tsx
      ...(parsed.section ? { section: parsed.section } : {}),
      ...(parsed.section === "forms" && parsed.form ? { form: parsed.form } : {}),
    };
  },
  component: ClientDetailRoute,
});
