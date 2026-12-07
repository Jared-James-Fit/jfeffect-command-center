import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { isAgreementAccountAccess } from "@/lib/requirements/entry-policy";
import { useServerFn } from "@tanstack/react-start";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { listMyLegalStatus, previewLegalStatus } from "@/lib/legal.functions";
import { ClientLegalSafety } from "./client-legal-safety";
import { useAuth } from "@/lib/auth";
import { SIGNUP_LEGAL_SLUGS } from "@/lib/legal-signup";
import { MEMBERSHIP_AGREEMENT_SLUG } from "@/lib/membership-agreement/acks";
import { AgreementAccessScreen } from "./agreement-access-screen";
import type { ReactNode } from "react";

/** Required account terms, explicitly enforced documents and documents a
 * requirement gates on (listMyLegalStatus `requirement_blocking`) are a
 * prerequisite, not a dialog over a live portal. The member-specific signature
 * uses its own flow. Optional consent, emergency-disabled and workflow-only
 * documents are not forced. */
export function LegalAcceptanceGate({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const fn = useServerFn(listMyLegalStatus);
  const preview = useServerFn(previewLegalStatus);
  const { client, isImpersonating } = useClientImpersonation();
  const q = useQuery({
    queryKey: isImpersonating ? ["legal-status", "pov", client?.pov?.id, client?.id] : ["legal-status", user?.id ?? "anon"],
    enabled: !!user?.id && (!isImpersonating || !!client?.pov?.id),
    queryFn: () => isImpersonating ? preview({ data: { clientId: client!.id } }) : fn(),
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  // Keep account management and support available even when required terms are outstanding.
  if (!isImpersonating && isAgreementAccountAccess(pathname)) return <>{children}</>;
  if (!q.data) return <AgreementAccessScreen checking={!q.isError} retry={() => void q.refetch()} />;
  const blocking = q.data.filter((d) =>
    !d.accepted_at && !d.satisfied_by_prior_version && !d.emergency_disabled && !d.is_optional_consent &&
    d.slug !== MEMBERSHIP_AGREEMENT_SLUG &&
    ((SIGNUP_LEGAL_SLUGS as readonly string[]).includes(d.slug) ||
      (d.is_required && d.effective_enforcement === "full_portal_gate") ||
      // a requirement (Forms → Agreements) asks for it before the app opens, and it's due now
      d.requirement_blocking === true),
  );
  if (blocking.length) return (
    <AgreementAccessScreen title="Complete your agreements" description={`${blocking.length} ${blocking.length === 1 ? "required document" : "required documents"} left. Review and accept to continue. Already completed agreements stay on file.`}>
      <ClientLegalSafety bare requiredOnly={blocking.map(d => d.document_id)} />
    </AgreementAccessScreen>
  );
  return <>{children}</>;
}
