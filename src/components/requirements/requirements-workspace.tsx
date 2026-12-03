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
import { Suspense, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { CardSkeleton, ListSkeleton, QueryState } from "@/components/loading";
import { Segmented } from "@/components/requirements/workspace-chips";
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
  const navigate = useNavigate();
  const qc = useQueryClient();
  const listFn = useServerFn(listRequirementPeople);

  const allowed = (v: RequirementView | undefined): RequirementView =>
    v === "documents" && !isAdmin ? "people" : (v ?? "people");
  const [view, setView] = useState<RequirementView>(() => allowed(initialView));
  // Back and forward (or a link) change the address: follow it.
  useEffect(() => {
    setView(allowed(initialView));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialView, isAdmin]);

  const changeView = (next: RequirementView) => {
    setView(next);
    void navigate({
      to: "/admin/forms",
      search: { tab: "requirements", view: next === "people" ? undefined : next },
      replace: true,
    });
  };

  const people = useQuery({
    // Shared with every requirements screen: they invalidate ["requirement-people"].
    queryKey: ["requirement-people", user?.id],
    queryFn: (): Promise<RequirementPeopleData> => listFn({ data: {} }),
    enabled: !!user?.id,
    staleTime: 30_000,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["requirement-people"] });

  const options = [
    { value: "people" as const, label: "People" },
    { value: "rules" as const, label: "Requirements" },
    ...(isAdmin ? [{ value: "documents" as const, label: "Documents" }] : []),
  ];

  return (
    <div data-requirements-workspace data-view={view}>
      <div className="border-b border-border bg-background/30 px-2 py-2 md:px-4">
        <Segmented label="Agreements" value={view} onChange={changeView} options={options} />
      </div>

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
