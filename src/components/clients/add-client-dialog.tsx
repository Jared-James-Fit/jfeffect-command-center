import { useAuth } from "@/lib/auth";
import { canEditCoachPov } from "@/lib/pov/coach-pov-browser";
import { prepareCoachPovClientFn } from "@/lib/pov/coach-pov-session.functions";
import { useState } from "react";
import type { PersonDraft, PersonFormHeader } from "@/components/accounts/person-draft";
import { useQuery } from "@tanstack/react-query";
import { listCoachingPackages, enrollClientInPackage } from "@/lib/coaching-packages/packages.functions";
import { PackageCard } from "@/components/sales/coaching-packages";
import { PACKAGES_PAGE_URL, toPublic } from "@/lib/coaching-packages/packages";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useServerFn } from "@tanstack/react-start";
import { prepareAccount, listAssignableCoachesFn } from '@/lib/account-onboarding.functions';
import { CREATE_ACCOUNT_LABEL, CREATE_AND_INVITE_LABEL, type AccountKind } from '@/lib/account-onboarding';
import { cleanInviteEmail } from '@/lib/setup-invite';
import { SendInvitationToggle, invitationContactError, useOpenPreparedAccount, useSendAfterCreation } from '@/components/account/account-onboarding';
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";

const TYPES = ["Online Coaching", "In-Person Coaching", "Hybrid Coaching", "Powerlifting", "Bodybuilding", "Fat Loss", "Muscle Gain", "Lifestyle"];

export function AddClientDialog({
  open,
  onOpenChange,
  onCreated,
  coaches,
  contactOnly = false,
  personDraft, personHeader, offerPackageId, offerCoachingType,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated?: () => void;
  coaches?: { id: string; full_name: string }[];
  contactOnly?: boolean;
  personDraft?: PersonDraft;
  personHeader?: PersonFormHeader;
  offerPackageId?: string;
  offerCoachingType?: string;
}) {
  const { role, coachPov } = useAuth();
  const coachCreating = role === "coach";
  const inCoachPov = !!coachPov;
  const povCreate = useServerFn(prepareCoachPovClientFn);
  const openAccount = useOpenPreparedAccount();
  const sendInvitation = useSendAfterCreation();
  const createAccount = useServerFn(prepareAccount);
  const [localName, setLocalName] = useState("");
  const [localPhone, setLocalPhone] = useState("");
  const [localEmail, setLocalEmail] = useState("");
  const { name, setName, phone, setPhone, email, setEmail } = personDraft ?? {
    name: localName, setName: setLocalName, phone: localPhone, setPhone: setLocalPhone, email: localEmail, setEmail: setLocalEmail,
  };
  const [customCoachingType, setCoachingType] = useState("Online Coaching");
  const coachingType = offerCoachingType ?? customCoachingType;
  const [sendNow, setSendNow] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [coachId, setCoachId] = useState("auto");
  const listCoaches = useServerFn(listAssignableCoachesFn);
  const coachList = useQuery({ queryKey: ["assignable-coaches"], queryFn: () => listCoaches(), enabled: open && !coachPov && !contactOnly, staleTime: 60_000 });
  const handedOff = coachCreating && coachId !== "auto" && coachId !== coachList.data?.selfId;
  const [callAccess, setCallAccess] = useState(true);
  const [localPackageId, setPackageId] = useState("");
  const packageId = offerPackageId ?? localPackageId;
  const listPackages = useServerFn(listCoachingPackages);
  const enroll = useServerFn(enrollClientInPackage);
  const packages = useQuery({ queryKey: ["coaching-packages-admin"], queryFn: () => listPackages(), enabled: open && !contactOnly && !coachCreating });
  const activePackages = (packages.data?.packages ?? []).filter((p) => p.status === "active" && p.kind === "subscription");
  const selectedPackage = activePackages.find((p) => p.id === packageId);
  const [busy, setBusy] = useState(false);
  const [match, setMatch] = useState<{ kind: AccountKind | "team"; id: string } | null>(null);
  const [separateLogin, setSeparateLogin] = useState(false);
  const teamMatch = match && ["coach", "staff", "team"].includes(match.kind);
  function resetConflict() { setMatch(null); setSeparateLogin(false); }
  function useSeparateLogin() {
    // Preserve the name and coaching choices, but never reuse a staff login or
    // shared recovery contact. The server still checks all contact conflicts.
    setEmail(""); setPhone(""); setMatch(null); setSeparateLogin(true);
  }
  function finish() {
    onOpenChange(false);
    setName(""); setEmail(""); setPhone(""); setPackageId(""); setSendNow(false); resetConflict();
    setCoachId("auto"); setCallAccess(true); setRequestId(crypto.randomUUID());
    onCreated?.();
  }

  const submit = async () => {
    if (!name.trim()) return toast.error("Name is required.");
    if (separateLogin && !cleanInviteEmail(email)) return toast.error("Enter a different, valid personal email for the coaching login.");
    if (packageId && !selectedPackage) return toast.error("That package is no longer available. Select it again.");
    const contactError = sendNow && invitationContactError("client", email, phone);
    if (contactError) return toast.error(contactError);
    setBusy(true);
    try {
      if (coachPov) {
        if (!canEditCoachPov(coachPov)) throw new Error("Switch on Edit in the account banner first.");
        const result = await povCreate({data:{sessionId:coachPov.id,id:requestId,name,email,phone,coachingType}});
        toast.success(result.existing ? "Client is already in this roster." : "Client added to this coach’s roster.");
        finish();
        return;
      }
      const result = await createAccount({ data: {
        kind: "client", id: requestId, name, email, phone, coachingType: contactOnly ? undefined : coachingType,
        coachId: coachId === "auto" || coachId === coachList.data?.selfId ? undefined : coachId,
        callAccess: !coachCreating && coaches ? callAccess : undefined,
      } });
      if (result.existing) {
        if (coachCreating || contactOnly) {
          toast.message("This person already has an account. Opening it for you.");
        } else {
          // A staff profile is not a coaching client. Keep the form open so the
          // admin chooses the intended account rather than navigating silently.
          setMatch({ kind: result.kind, id: result.id });
          return;
        }
      } else {
        let configured = true;
        if (selectedPackage) {
          try {
            await enroll({ data: { clientId: result.id, packageId: selectedPackage.id, startsOn: new Date().toLocaleDateString("en-CA", { timeZone: "America/Winnipeg" }) } });
          } catch (error) {
            configured = false;
            toast.warning(error instanceof Error ? error.message : "The package could not be set. Review it in account management.");
          }
        }
        if (handedOff) {
          const name = coachList.data?.coaches.find((c) => c.id === coachId)?.full_name ?? "that coach";
          toast.success(`Client added and assigned to ${name}.`);
          finish();
          return;
        }
        await sendInvitation({ kind: "client", id: result.id }, sendNow && configured && !handedOff);
      }
      finish();
      void openAccount(result);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create account.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) { if (!next) { setSendNow(false); resetConflict(); } onOpenChange(next); } }}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{personHeader ? "Add person" : contactOnly ? "Add SMS contact" : "Add coaching client"}</DialogTitle>
        </DialogHeader>
        {coachCreating && <p className="text-xs text-muted-foreground">{inCoachPov ? `Added directly to ${coachPov?.name ?? "this coach"}’s roster. Invitations can be sent from the admin account management screen.` : "Added directly to your coaching roster. You can prepare their program before inviting them."}</p>}
        <div className="space-y-3">
          {personHeader?.(busy || !!match)}
          <div>
            <Label>Full name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Jane Doe" autoFocus />
          </div>
          <div>
            <Label>Mobile <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => { setPhone(e.target.value); setMatch(null); }} placeholder="204 555 0123" />
          </div>
          <div>
            <Label>{separateLogin ? "Personal email" : "Email"} {!separateLogin && <span className="font-normal text-muted-foreground">(optional)</span>}</Label>
            <Input type="text" inputMode="email" autoCapitalize="none" value={email} onChange={(e) => { setEmail(e.target.value); setMatch(null); }} placeholder="jane@example.com" />
            {separateLogin && <p className="mt-1 text-xs text-muted-foreground">Use a different email from their work login. Leave mobile blank if it is already used on another account. Their staff access stays unchanged.</p>}
          </div>
          {!contactOnly && <>
          {offerCoachingType === undefined && <div>
            <Label>Coaching type</Label>
            <Select value={coachingType} onValueChange={setCoachingType}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>}
          {!personHeader && !coachCreating && <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <Label>Service package <span className="font-normal text-muted-foreground">(optional)</span></Label>
              <a href={PACKAGES_PAGE_URL} target="_blank" rel="noopener noreferrer" className="text-xs text-muted-foreground underline">Compare</a>
            </div>
            <Select value={packageId || "none"} onValueChange={(v) => setPackageId(v === "none" ? "" : v)}>
              <SelectTrigger><SelectValue placeholder="Choose a package" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Set later / custom</SelectItem>
                {activePackages.map((p) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {packages.isError && <p className="text-xs text-muted-foreground">Catalogue unavailable. You can set the package from their profile later.</p>}
            {selectedPackage && <PackageCard pkg={toPublic(selectedPackage)} preview compact />}
            <p className="text-xs text-muted-foreground">Setting a package does not charge the client. Billing is confirmed separately.</p>
          </div>}
          </>}
          {!inCoachPov && !contactOnly && coachList.data && <div>
            <Label>Assigned coach</Label>
            <Select value={coachId} onValueChange={setCoachId}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">{coachCreating ? "Me" : `${coachList.data.coaches.find((c) => c.id === coachList.data!.defaultId)?.full_name ?? "Default coach"} (default)`}</SelectItem>
                {coachList.data.coaches.filter((c) => c.id !== (coachCreating ? coachList.data!.selfId : coachList.data!.defaultId)).map((coach) => <SelectItem key={coach.id} value={coach.id}>{coach.full_name}</SelectItem>)}
              </SelectContent>
            </Select>
            {handedOff && <p className="mt-1 text-xs text-muted-foreground">They will own this client. You will not see it in your roster.</p>}
          </div>}
          {!coachCreating && coaches && <Label className="flex items-center gap-2"><Switch checked={callAccess} onCheckedChange={setCallAccess} />Enable call access</Label>}
          {!inCoachPov && !handedOff && <SendInvitationToggle checked={sendNow} onChange={setSendNow} />}
          {match && !contactOnly && <div role="status" className="space-y-2 rounded-lg border p-3 text-sm">
            <p className="font-medium">{teamMatch ? "A team account uses these contact details" : match.kind === "member" ? "A membership already exists" : "A client profile already exists"}</p>
            <p className="text-xs text-muted-foreground">{teamMatch
              ? "Create a separate personal coaching login without changing their team account."
              : match.kind === "member"
                ? "Use the existing membership’s Move to coaching action to keep their history. No new login is needed."
                : "Open the existing client and manage coaching services there. No duplicate is needed. Selected package and invitation have not been applied."}</p>
            {teamMatch ? <Button type="button" size="sm" variant="outline" disabled={busy} onClick={useSeparateLogin}>Use separate coaching login</Button>
              : <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => { const existing = match; finish(); void openAccount(existing); }}>{match.kind === "member" ? "Open membership" : "Open client profile"}</Button>}
          </div>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { setSendNow(false); resetConflict(); onOpenChange(false); }} disabled={busy}>Cancel</Button>
          <Button onClick={submit} disabled={busy || !!match || (inCoachPov && !canEditCoachPov(coachPov))}>{busy ? "Creating…" : inCoachPov ? "Add client" : contactOnly ? (sendNow ? CREATE_AND_INVITE_LABEL : CREATE_ACCOUNT_LABEL) : sendNow ? "Create coaching & invite" : "Create coaching account"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}