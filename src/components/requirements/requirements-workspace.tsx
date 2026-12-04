/**
 * Forms → Agreements: the owner's control centre for what people have to
 * accept or complete (src/lib/requirements). Three views:
 *   People        everyone who needs something, and their list (the owner acts on it)
 *   Requirements  the catalogue: who each is for, how it's asked, where it stands
 *   Documents     the legal documents themselves (the admin's only)
 * A coach sees their own clients and reads the catalogue; the view-only login
 * reads both. The server decides all of it (requirements.server.ts); these
 * screens only offer what the caller can do.
 */
import { Suspense } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { CardSkeleton, ListSkeleton, QueryState } from "@/components/loading";
import {
  RequirementPeopleView,
  type RequirementPeopleData,
} from "@/components/requirements/workspace-people";
import { RequirementRulesView } from "@/components/requirements/workspace-rules";
import { useAuth } from "@/lib/auth";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { listRequirementPeople } from "@/lib/requirements.functions";
import type { RequirementView } from "@/route-pages/_authenticated/admin/forms-tabs";

// The documents page is the admin's, and only opened now and then: loaded when it's picked.
const LegalDocumentsPanel = lazyWithRetry(() =>
  import("@/route-pages/_authenticated/admin/legal-documents").then((m) => ({
    default: m.LegalDocumentsPanel,
  })),
);

export function RequirementsWorkspace({ initialView }: { initialView?: RequirementView }) {
  const { user, accountRole } = useAuth();
  const isAdmin = accountRole === "admin";
  const qc = useQueryClient();
  const listFn = useServerFn(listRequirementPeople);

  const view = initialView === "documents" && !isAdmin ? "people" : initialView ?? "people";

  const people = useQuery({
    // Shared with every requirements screen: they invalidate ["requirement-people"].
    queryKey: ["requirement-people", user?.id],
    queryFn: (): Promise<RequirementPeopleData> => listFn({ data: {} }),
    enabled: !!user?.id && view !== "documents",
    staleTime: 30_000,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["requirement-people"] });

  return (
    <div data-requirements-workspace data-view={view}>
      {view === "documents" && isAdmin ? (
        <Suspense
          fallback={<CardSkeleton className="m-4 md:m-6" lines={4} label="Loading documents" />}
        >
          <LegalDocumentsPanel />
        </Suspense>
      ) : (
        <div className="mx-auto w-full max-w-3xl px-4 py-4 md:px-6 md:py-6">
          <QueryState
            query={people}
            what="who needs what"
            skeleton={<ListSkeleton rows={6} avatar={false} label="Loading people" />}
          >
            {(data) =>
              view === "rules" ? (
                <RequirementRulesView data={data} isAdmin={isAdmin} onChanged={refresh} />
              ) : (
                <RequirementPeopleView data={data} isAdmin={isAdmin} onChanged={refresh} />
              )
            }
          </QueryState>
        </div>
      )}
    </div>
  );
}
