import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { AddClientDialog } from "@/components/clients/add-client-dialog";
import { AddTeamAccountDialog } from "@/components/account/add-team-account-dialog";
import { MemberCreationForm } from "@/components/members/member-creation-form";
import { HandlingInviteSheet } from "@/components/competition/prep/handling-sheets";
import { listCoachingPackages } from "@/lib/coaching-packages/packages.functions";
import { STAFF_ROLE_INFO } from "@/lib/staff-roles";
import { packageResponsibilities } from "@/lib/entitlements/entitlements";
import { usePersonDraft } from "./person-draft";
import type { AccountKind } from "./accounts-switcher";
import type { AccountType } from "@/lib/membership";

const customOffers = [
  ["custom", "Coaching client (custom)"],
  ["personal-training", "Personal training (custom)"],
  ["hybrid", "Hybrid coaching (custom)"],
  ["prep", "Competition prep (custom)"],
] as const;
const defaultCoachingTypes: Record<string, string> = {
  "personal-training": "In-Person Coaching", hybrid: "Hybrid Coaching", prep: "Competition Prep",
};
const isNutrition = (p: {slug: string; name: string}) => p.slug === "nutrition" || /^nutrition(?: coaching| only)?$/i.test(p.name.trim());

function AccessSummary({ includes, note, excludes }: { includes: string[]; note?: string; excludes?: string[] }) {
  return <details className="rounded-lg border border-border p-3">
    <summary className="cursor-pointer text-sm font-medium">View access</summary>
    <div className="mt-2 space-y-2 text-xs">
      {includes.length > 0 ? <ul className="list-disc space-y-1 pl-4">{includes.map((item,i) => <li key={i}>{item}</li>)}</ul> : <p className="text-muted-foreground">No inclusions listed for this offer.</p>}
      {excludes?.length ? <div className="text-muted-foreground"><p className="font-medium">Not included</p><ul className="list-disc space-y-1 pl-4">{excludes.map((item,i) => <li key={i}>{item}</li>)}</ul></div> : null}
      {note && <p className="text-muted-foreground">{note}</p>}
    </div>
  </details>;
}

/** One entry point; the existing scoped forms still own validation, creation and invitations. */
export function AddPersonDialog({ initialTab, onClose }: { initialTab: AccountKind; onClose: () => void }) {
  const qc = useQueryClient();
  const list = useServerFn(listCoachingPackages);
  const catalogue = useQuery({ queryKey: ["coaching-packages-admin"], queryFn: () => list() });
  const active = (catalogue.data?.packages ?? []).filter(p => p.status === "active");
  const subscriptions = active.filter(p => p.kind === "subscription");
  const nutrition = subscriptions.find(isNutrition);
  const free = active.find(p => p.kind === "free");
  const [offer, setOffer] = useState(initialTab === "members" ? "free" : initialTab === "team" ? "coach" : "custom");
  const draft = usePersonDraft();
  const [memberBusy, setMemberBusy] = useState(false);
  const pkg = active.find(p => offer === "package:" + p.id);
  const team = offer === "coach" || offer === "finance";
  const membership = offer === "free" || offer === "app_member" || offer === "program_only" || pkg?.kind === "membership" || pkg?.kind === "one_time";
  const accountType: AccountType = offer === "app_member" || offer === "program_only" ? offer : "jf_member";
  const packageId = pkg?.kind === "subscription" ? pkg.id : offer.startsWith("package:") && !pkg ? offer.slice(8) : "";
  const coachingType = pkg?.kind === "subscription" ? isNutrition(pkg) ? "Nutrition Coaching" : pkg.name : defaultCoachingTypes[offer];
  const refresh = () => {
    for (const queryKey of [["clients-directory"], ["admin-account-directory"], ["team-access"], ["coaches"]]) {
      void qc.invalidateQueries({ queryKey });
    }
  };
  const closeOnChange = (open: boolean) => { if (!open && !memberBusy) onClose(); };
  const header = (busy: boolean) => <div className="space-y-2">
    <Label htmlFor="add-person-offer">Account type / offer</Label>
    <select id="add-person-offer" value={offer} onChange={e => setOffer(e.target.value)} disabled={busy}
      className="block h-11 w-full rounded-lg border border-input bg-background px-3 text-sm">
      <optgroup label="Coaching">
        {nutrition ? <option value={"package:" + nutrition.id}>Nutrition only</option> : <option value="nutrition-unavailable" disabled>Nutrition only — {catalogue.isPending ? "loading" : "unavailable"}</option>}
        {subscriptions.filter(p => !isNutrition(p)).map(p => <option key={p.id} value={"package:" + p.id}>{p.name}</option>)}
        <option value="handling">Competition handling</option>
        {customOffers.map(([value,label]) => <option key={value} value={value}>{label}</option>)}
      </optgroup>
      <optgroup label="Membership">
        <option value="free">Free membership</option>
        {active.filter(p => p.kind === "membership").map(p => <option key={p.id} value={"package:" + p.id}>{p.name} (upgrade separately)</option>)}
        <option value="program_only">Program-only</option>
        <option value="app_member">App member (custom access)</option>
      </optgroup>
      {active.some(p => p.kind === "one_time") && <optgroup label="One-time services">
        {active.filter(p => p.kind === "one_time").map(p => <option key={p.id} value={"package:" + p.id}>{p.name} (book separately)</option>)}
      </optgroup>}
      <optgroup label="Team">
        <option value="coach">Coach</option>
        <option value="finance">Staff — Finance</option>
      </optgroup>
      {offer.startsWith("package:") && !pkg && <option value={offer}>Selected offer unavailable</option>}
    </select>
    {catalogue.isError && <p className="text-xs text-muted-foreground">Offers unavailable. <button type="button" className="underline" onClick={() => void catalogue.refetch()}>Retry</button>. Existing account types are still available.</p>}
    {team ? <AccessSummary includes={STAFF_ROLE_INFO[offer === "coach" ? "coach" : "finance"].can} excludes={STAFF_ROLE_INFO[offer === "coach" ? "coach" : "finance"].cannot} />
      : offer === "handling" ? <AccessSummary includes={["Meet-specific game plan and handling setup", "Competition-related communication"]} note="Uses the existing handling workflow, not a full coaching subscription." />
      : !membership ? <AccessSummary includes={pkg ? (pkg.features.length ? pkg.features : packageResponsibilities(pkg.slug, pkg.included_calls)) : ["Coaching account and direct coach support", "Services configured in account management"]} note={pkg ? "Listed package inclusions. Assigning the package does not charge the client; billing is separate." : "Custom coaching: the coach configures services and access from the client's profile. No fixed package or charge is assigned."} />
      : null}
  </div>;

  if (team) return <AddTeamAccountDialog key={offer} kind={offer === "coach" ? "coach" : "staff"} open onOpenChange={closeOnChange} onCreated={refresh} personHeader={header} personDraft={draft} />;
  if (offer === "handling") return <HandlingInviteSheet open onClose={onClose} onCreated={refresh} personHeader={header}
    personDraft={draft} />;
  if (membership) {
    const futureOffer = pkg?.kind === "membership" || pkg?.kind === "one_time" ? pkg : undefined;
    const listed = futureOffer ?? (offer === "free" ? free : undefined);
    return <Dialog open onOpenChange={closeOnChange}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader><DialogTitle>Add person</DialogTitle></DialogHeader>
        <MemberCreationForm key={offer} personHeader={header} personDraft={draft} selectedAccountType={accountType} onBusyChange={setMemberBusy}
          onCancel={onClose} onCreated={() => { refresh(); onClose(); }}
          offerNote={futureOffer ? <p className="text-xs text-muted-foreground">{futureOffer.kind === "membership" ? "Creates a free membership. Paid access starts only after upgrade in Manage plan." : "Creates a free membership. Book or sell the one-time service separately; it is not assigned or charged here."}</p> : undefined}
          accessNote={listed ? <div className="space-y-1 text-xs"><p className="font-medium">{futureOffer ? "Selected offer (not granted at creation)" : "Free membership — listed inclusions"}</p><ul className="list-disc space-y-1 pl-4">{listed.features.map((f,i) => <li key={i}>{f}</li>)}</ul></div> : undefined}
        />
      </DialogContent>
    </Dialog>;
  }
  return <AddClientDialog key={offer} open onOpenChange={closeOnChange} onCreated={refresh} personDraft={draft} personHeader={header}
    offerPackageId={packageId} offerCoachingType={coachingType} />;
}
