import { useState, type ReactNode } from "react";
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
import { ClientFormRenderer } from "@/components/forms/client-form-renderer";
import { Button } from "@/components/ui/button";

export function RequiredFormsGate({ clientId, children }: { clientId?: string | null; children: ReactNode }) {
  const { user, preview } = useAuth();
  const { isImpersonating } = useClientImpersonation();
  const { pathname } = useLocation();
  const load = useServerFn(getMyRequirements);
  const [selected, setSelected] = useState<string | null>(null);
  const enabled = !!user?.id && !!clientId && !preview && !isImpersonating;
  const requirements = useQuery({
    queryKey: ["my-requirements", user?.id], queryFn: () => load(),
    enabled, staleTime: 30_000, retry: 1,
  });
  const due = dueEntryForms(requirements.data ?? []);
  const available = useQuery({
    queryKey: ["nf-forms-for-client", clientId],
    queryFn: () => listFormsForClient(clientId!),
    enabled: enabled && due.length > 0, staleTime: 30_000, retry: 1,
  });
  if (!enabled || isAgreementAccountAccess(pathname)) return <>{children}</>;
  // Don't allow a late or unavailable lookup to trap people in a screen with no accessible form.
  if (!requirements.data || !due.length || !available.data) return <>{children}</>;
  const pending = accessibleEntryForms(requirements.data, available.data);
  if (!pending.length) return <>{children}</>;
  const current = pending.find(r => r.sourceId === selected);
  if (current) return (
    <AgreementAccessScreen title={current.title} description="Complete the required questions and submit to continue.">
      <Button variant="outline" size="sm" onClick={() => setSelected(null)}>Back to required items</Button>
      <ClientFormRenderer key={current.sourceId!} formId={current.sourceId!} embedded onClose={() => setSelected(null)} />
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
