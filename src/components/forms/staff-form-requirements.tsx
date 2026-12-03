import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useAuth } from "@/lib/auth";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ClientNameLink } from "@/components/clients/client-name-link";
import { StatusChip } from "@/components/requirements/requirement-ui";
import { ClientRequirementsCard } from "@/components/requirements/client-requirements-card";
import {
  listStaffFormRequirements,
  type StaffFormRequirement,
} from "@/lib/staff-form-requirements.functions";

/**
 * The Forms library's view of account requirements (its "N needed" per
 * agreement), read from the one requirements engine (src/lib/requirements)
 * through listStaffFormRequirements, so every screen agrees.
 */
export function useStaffFormRequirements(clientId?: string) {
  const { user, accountRole } = useAuth();
  const read = useServerFn(listStaffFormRequirements);
  return useQuery({
    queryKey: ["staff-form-requirements", user?.id, clientId ?? "all"],
    queryFn: () => read({ data: { clientId } }),
    enabled: !!user && (accountRole === "admin" || accountRole === "coach"),
    staleTime: 15000,
    refetchOnWindowFocus: true,
  });
}

/** How many accounts still need something (sent in and waiting on a review counts: someone has to act). */
export function RequirementCount({
  title,
  requirements,
}: {
  title: string;
  requirements: StaffFormRequirement[];
}) {
  const [open, setOpen] = useState(false);
  const missing = requirements.filter((r) => !r.complete);
  if (!missing.length) return null;
  const people = new Set(missing.map((r) => r.clientId)).size;
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-10 shrink-0 px-2 text-warning tabular-nums"
        aria-label={`${people} ${people === 1 ? "account needs" : "accounts need"} ${title}`}
        onClick={() => setOpen(true)}
      >
        {people} needed
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{title}: still needed</DialogTitle>
          </DialogHeader>
          <p className="text-xs text-muted-foreground">
            {people} {people === 1 ? "account" : "accounts"} · {missing.length}{" "}
            {missing.length === 1 ? "requirement" : "requirements"}
          </p>
          <ul className="divide-y divide-border">
            {missing.map((r, i) => (
              <li
                key={r.clientId + ":" + r.key + ":" + i}
                className="flex min-h-10 items-center justify-between gap-2 py-2 text-sm"
              >
                <ClientNameLink
                  clientId={r.clientId}
                  tab="agreements"
                  className="min-w-0 font-medium hover:underline"
                >
                  {r.name}
                  {r.occurrence && (
                    <span className="block text-xs font-normal text-muted-foreground">
                      {r.occurrence}
                    </span>
                  )}
                </ClientNameLink>
                <StatusChip
                  r={{
                    status: r.status ?? "outstanding",
                    versionLabel: null,
                    blocking: false,
                    dueAt: null,
                  }}
                />
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * A client's agreements and requirements on their Forms card, with the owner's
 * actions and their account file (ClientRequirementsCard). The name and props
 * stay for the screens that already render it.
 */
export function AccountFormRequirements({
  clientId,
  onOpenSetup,
}: {
  clientId: string;
  onOpenSetup?: (key: string) => void;
}) {
  return <ClientRequirementsCard clientId={clientId} onOpenSetup={onOpenSetup} />;
}
