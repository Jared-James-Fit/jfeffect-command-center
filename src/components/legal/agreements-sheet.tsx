import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AiConsentDetails, AiConsentPanel } from "@/components/ai-consent/ai-consent";
import { AgreementAccountCard } from "@/components/coaching-agreement/agreement-account-card";
import { useCoachingAgreement } from "@/components/coaching-agreement/agreement-context";
import { MemberAgreementCard } from "@/components/member/member-agreement";
import { TeamAgreementsCard } from "@/components/requirements/team-requirements";
import { AccountRecordsList } from "@/components/requirements/requirement-ui";
import { QueryState, ListSkeleton } from "@/components/loading";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { getMyAgreementRecords } from "@/lib/requirements.functions";
import { ClientLegalSafety } from "./client-legal-safety";

export function AgreementsSheet({ open, onOpenChange }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { user, accountRole, preview } = useAuth();
  const { isImpersonating } = useClientImpersonation();
  if (!open || !user || !accountRole || preview || isImpersonating) return null;
  const athlete = accountRole === "member" || accountRole === "client";
  return (
    <Sheet open onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
        <SheetHeader className="shrink-0 border-b px-5 py-4 text-left">
          <SheetTitle>My agreements</SheetTitle>
          <SheetDescription>Review your documents, permissions and dated records.</SheetDescription>
        </SheetHeader>
        <Tabs key={user.id} defaultValue="current" className="flex min-h-0 flex-1 flex-col">
          <TabsList className="mx-5 my-3 grid shrink-0 grid-cols-2">
            <TabsTrigger value="current">Documents</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>
          <TabsContent value="current" className="m-0 min-h-0 flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
            <CurrentAgreements athlete={athlete} />
          </TabsContent>
          <TabsContent value="history" className="m-0 min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-[calc(env(safe-area-inset-bottom)+1.5rem)]">
            <AgreementHistory userId={user.id} />
          </TabsContent>
        </Tabs>
      </SheetContent>
    </Sheet>
  );
}

function CurrentAgreements({ athlete }: { athlete: boolean }) {
  const coaching = useCoachingAgreement();
  return (
    <>
      {athlete && <MemberAgreementCard />}
      {coaching.state?.applicable && <section className="space-y-2">
        <h3 className="text-sm font-semibold">Coaching agreement and training risks</h3>
        <AgreementAccountCard bare />
      </section>}
      {!athlete && <TeamAgreementsCard />}
      <ClientLegalSafety bare documentsOnly />
      <details className="rounded-xl border px-3">
        <summary className="cursor-pointer py-3 text-sm font-semibold">{athlete ? "AI data permission" : "AI data disclosure"}</summary>
        <div className="pb-4">{athlete ? <AiConsentPanel /> : <AiConsentDetails />}</div>
      </details>
    </>
  );
}

function AgreementHistory({ userId }: { userId: string }) {
  const records = useServerFn(getMyAgreementRecords);
  const agreements = useQuery({
    queryKey: ["legal-history", "account-records", userId],
    queryFn: () => records(),
    staleTime: 0,
  });
  return (
    <QueryState query={agreements} what="your agreement history" errorSize="inline" skeleton={<ListSkeleton rows={3} />}>
      {(rows) => <AccountRecordsList records={rows} mine />}
    </QueryState>
  );
}
