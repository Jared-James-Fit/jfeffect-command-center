import { Suspense, useEffect, useState, type ReactNode } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useLocation } from "@tanstack/react-router";
import { ClipboardList } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { getMyRequirements } from "@/lib/requirements.functions";
import { listFormsForClient } from "@/lib/native-forms";
import { dueEntryForms, accessibleEntryForms, isAgreementAccountAccess } from "@/lib/requirements/entry-policy";
import { AgreementAccessScreen } from "@/components/legal/agreement-access-screen";
const ClientFormRenderer = lazyWithRetry(() => import("@/components/forms/client-form-renderer").then(m => ({default: m.ClientFormRenderer})));
import { Button } from "@/components/ui/button";

export function RequiredFormsGate({ clientId, children }: { clientId?: string | null; children: ReactNode }) {
  const { user, preview } = useAuth();
  const { isImpersonating } = useClientImpersonation();
  const { pathname } = useLocation();
  const load = useServerFn(getMyRequirements);
  const [selected, setSelected] = useState<string | null>(null);
  const [cleared, setCleared] = useState(false);
  const enabled = !!user?.id && !!clientId && !preview && !isImpersonating;
  const requirements = useQuery({
    queryKey: ["my-requirements", user?.id], queryFn: () => load(),
    enabled: enabled && !cleared, staleTime: 30_000, retry: 1,
  });
  const due = dueEntryForms(requirements.data ?? []);
  const available = useQuery({
    queryKey: ["nf-forms-for-client", clientId],
    queryFn: () => listFormsForClient(clientId!),
    enabled: enabled && !cleared && due.length > 0, staleTime: 30_000, retry: 1,
  });
  const safe = isAgreementAccountAccess(pathname);
  const pending = accessibleEntryForms(requirements.data ?? [], available.data ?? []);
  const waiting = (!requirements.data && !requirements.isError) ||
    (!!requirements.data && due.length > 0 && !available.data && !available.isError);
  const unableToVerify = (!requirements.data && requirements.isError) || (due.length > 0 && !available.data && available.isError);
  useEffect(() => {
    if (!enabled || safe || cleared) return;
    if (unableToVerify || (!waiting && pending.length === 0)) { setCleared(true); return; }
    // A failed or stalled status check must not become an account lockout or interrupt a workout later.
    if (!waiting) return;
    const timer = setTimeout(() => setCleared(true), 2500);
    return () => clearTimeout(timer);
  }, [enabled, safe, cleared, waiting, unableToVerify, pending.length]);
  if (!enabled || safe || cleared || unableToVerify) return <>{children}</>;
  if (waiting) return <AgreementAccessScreen checking />;
  if (!pending.length) return <>{children}</>;
  const current = pending.find(r => r.sourceId === selected);
  if (current) return (
    <AgreementAccessScreen title={current.title} description="Complete the required questions and submit to continue.">
      <Button variant="outline" size="sm" onClick={() => setSelected(null)}>Back to required items</Button>
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading form…</p>}>
        <ClientFormRenderer key={current.sourceId!} formId={current.sourceId!} embedded onClose={() => { setSelected(null); void available.refetch(); void requirements.refetch(); }} />
      </Suspense>
    </AgreementAccessScreen>
  );
  return (
    <AgreementAccessScreen title="Complete your account setup" description={pending.length === 1 ? "One required form left. Submit it to continue." : `${pending.length} required forms left. Submit them to continue.`}>
      <div className="divide-y rounded-xl border border-border" data-required-forms-gate>
        {pending.map(r => <button type="button" key={r.ruleId} className="flex min-h-14 w-full items-center gap-3 p-3 text-left" onClick={() => setSelected(r.sourceId!)}>
          <ClipboardList className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 text-sm font-medium">{r.title}</span>
          <span className="text-sm font-semibold text-primary">Complete</span>
        </button>)}
      </div>
    </AgreementAccessScreen>
  );
}
