import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { prepareAccount } from "@/lib/account-onboarding.functions";
import { CREATE_ACCOUNT_LABEL, CREATE_AND_INVITE_LABEL } from "@/lib/account-onboarding";
import { STAFF_ROLE_INFO } from "@/lib/staff-roles";
import {
  SendInvitationToggle,
  invitationContactError,
  useOpenPreparedAccount,
  useSendAfterCreation,
} from "./account-onboarding";

export function AddTeamAccountDialog({
  kind,
  open,
  onOpenChange,
  onCreated,
  openStaff,
  onAddCoach,
}: {
  kind: "coach" | "staff";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
  openStaff?: (id: string) => void;
  onAddCoach?: () => void;
}) {
  const create = useServerFn(prepareAccount);
  const openAccount = useOpenPreparedAccount(openStaff);
  const sendInvitation = useSendAfterCreation();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [sendNow, setSendNow] = useState(false);
  const [busy, setBusy] = useState(false);

  function close() {
    onOpenChange(false);
    setSendNow(false);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!firstName.trim()) return toast.error("First name is required.");
    const contactError = sendNow && invitationContactError(kind, email, phone);
    if (contactError) return toast.error(contactError);
    setBusy(true);
    try {
      const result = await create({
        data: {
          kind,
          id: requestId,
          name: [firstName.trim(), lastName.trim()].filter(Boolean).join(" "),
          firstName,
          lastName,
          email,
          phone,
        },
      });
      if (result.existing) toast.message("This person already has an account. Opening it for you.");
      else await sendInvitation({ kind, id: result.id }, sendNow);
      close();
      setFirstName("");
      setLastName("");
      setEmail("");
      setPhone("");
      setRequestId(crypto.randomUUID());
      onCreated();
      void openAccount(result);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create account.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{kind === "coach" ? "Add coach" : "Add teammate"}</DialogTitle>
        </DialogHeader>
        <form className="space-y-3" onSubmit={submit}>
          {kind === "staff" && (
            <div className="rounded-md border p-3">
              <p className="text-sm font-medium">{STAFF_ROLE_INFO.finance.label}</p>
              <p className="text-xs text-muted-foreground">{STAFF_ROLE_INFO.finance.summary}</p>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Label>
              First name
              <Input
                autoFocus
                required
                value={firstName}
                onChange={(event) => setFirstName(event.target.value)}
              />
            </Label>
            <Label>
              Last name
              <Input value={lastName} onChange={(event) => setLastName(event.target.value)} />
            </Label>
          </div>
          <Label>
            Email (optional)
            <Input
              type="text"
              inputMode="email"
              autoCapitalize="none"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Label>
          <Label>
            Mobile (optional)
            <Input type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} />
          </Label>
          <SendInvitationToggle checked={sendNow} onChange={setSendNow} />
          {kind === "staff" && onAddCoach && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onAddCoach}>
            Add a coach
          </Button>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Creating…" : sendNow ? CREATE_AND_INVITE_LABEL : CREATE_ACCOUNT_LABEL}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
