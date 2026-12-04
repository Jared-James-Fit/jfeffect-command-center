import { useState } from "react";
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
import { prepareAccount } from '@/lib/account-onboarding.functions';
import { CREATE_ACCOUNT_LABEL, CREATE_AND_INVITE_LABEL } from '@/lib/account-onboarding';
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
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated?: () => void;
  coaches?: { id: string; full_name: string }[];
  contactOnly?: boolean;
}) {
  const openAccount = useOpenPreparedAccount();
  const sendInvitation = useSendAfterCreation();
  const createAccount = useServerFn(prepareAccount);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [coachingType, setCoachingType] = useState("Online Coaching");
  const [sendNow, setSendNow] = useState(false);
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [coachId, setCoachId] = useState("none");
  const [callAccess, setCallAccess] = useState(true);
  const [packageId, setPackageId] = useState("");
  const listPackages = useServerFn(listCoachingPackages);
  const enroll = useServerFn(enrollClientInPackage);
  const packages = useQuery({ queryKey: ["coaching-packages-admin"], queryFn: () => listPackages(), enabled: open && !contactOnly });
  const activePackages = (packages.data?.packages ?? []).filter((p) => p.status === "active" && p.kind === "subscription");
  const selectedPackage = activePackages.find((p) => p.id === packageId);
  const [busy, setBusy] = useState(false);
  function finish() {
    onOpenChange(false);
    setName(""); setEmail(""); setPhone(""); setPackageId(""); setSendNow(false);
    setCoachId("none"); setCallAccess(true); setRequestId(crypto.randomUUID());
    onCreated?.();
  }

  const submit = async () => {
    if (!name.trim()) return toast.error("Name is required.");
    if (packageId && !selectedPackage) return toast.error("That package is no longer available. Select it again.");
    const contactError = sendNow && invitationContactError("client", email, phone);
    if (contactError) return toast.error(contactError);
    setBusy(true);
    try {
      const result = await createAccount({ data: {
        kind: "client", id: requestId, name, email, phone, coachingType: contactOnly ? undefined : coachingType,
        coachId: coachId === "none" ? undefined : coachId,
        callAccess: coaches ? callAccess : undefined,
      } });
      if (result.existing) {
        toast.message("This person already has an account. Opening it for you.");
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
        await sendInvitation({ kind: "client", id: result.id }, sendNow && configured);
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
    <Dialog open={open} onOpenChange={(next) => { if (!busy) { if (!next) setSendNow(false); onOpenChange(next); } }}>
      <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{contactOnly ? "Add SMS contact" : coaches ? "Add client contact" : "Add Client"}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label>Full name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Jane Doe" autoFocus />
          </div>
          <div>
            <Label>Mobile <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input type="tel" inputMode="tel" autoComplete="off" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="204 555 0123" />
          </div>
          <div>
            <Label>Email <span className="font-normal text-muted-foreground">(optional)</span></Label>
            <Input type="text" inputMode="email" autoCapitalize="none" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="jane@example.com" />
          </div>
          {!contactOnly && <>
          <div>
            <Label>Coaching type</Label>
            <Select value={coachingType} onValueChange={setCoachingType}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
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
          </div>
          </>}
          {coaches && <>
            <div>
              <Label>Assigned coach</Label>
              <Select value={coachId} onValueChange={setCoachId}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">Unassigned</SelectItem>
                  {coaches.map((coach) => <SelectItem key={coach.id} value={coach.id}>{coach.full_name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Label className="flex items-center gap-2"><Switch checked={callAccess} onCheckedChange={setCallAccess} />Enable call access</Label>
          </>}
          <SendInvitationToggle checked={sendNow} onChange={setSendNow} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => { setSendNow(false); onOpenChange(false); }} disabled={busy}>Cancel</Button>
          <Button onClick={submit} disabled={busy}>{busy ? "Creating…" : sendNow ? CREATE_AND_INVITE_LABEL : CREATE_ACCOUNT_LABEL}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}