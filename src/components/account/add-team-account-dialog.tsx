import { useState } from "react";
import type { PersonDraft, PersonFormHeader } from "@/components/accounts/person-draft";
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
import { PasswordInput } from "@/components/ui/password-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { prepareAccount, setAccountPassword } from "@/lib/account-onboarding.functions";
import { ADMIN_PASSWORD_MIN, adminPasswordError, CREATE_ACCOUNT_LABEL, CREATE_AND_INVITE_LABEL } from "@/lib/account-onboarding";
import { normalizePhoneToE164 } from "@/lib/phone-e164";
import { STAFF_ROLE_INFO } from "@/lib/staff-roles";
import {
  invitationContactError,
  useOpenPreparedAccount,
  useSendAfterCreation,
} from "./account-onboarding";

export function AddTeamAccountDialog({
  kind: initialKind,
  open,
  onOpenChange,
  onCreated,
  openStaff,
  personDraft, personHeader,
}: {
  kind: "coach" | "staff";
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
  openStaff?: (id: string) => void;
  personDraft?: PersonDraft;
  personHeader?: PersonFormHeader;
}) {
  const [localKind, setKind] = useState(initialKind);
  const kind = personHeader ? initialKind : localKind;
  const create = useServerFn(prepareAccount);
  const savePassword = useServerFn(setAccountPassword);
  const openAccount = useOpenPreparedAccount(openStaff);
  const sendInvitation = useSendAfterCreation();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [localFirst, setLocalFirst] = useState("");
  const [localLast, setLocalLast] = useState("");
  const [localEmail, setLocalEmail] = useState("");
  const [localPhone, setLocalPhone] = useState("");
  const { firstName, setFirstName, lastName, setLastName, email, setEmail, phone, setPhone } = personDraft ?? {
    firstName: localFirst, setFirstName: setLocalFirst, lastName: localLast, setLastName: setLocalLast,
    email: localEmail, setEmail: setLocalEmail, phone: localPhone, setPhone: setLocalPhone,
  };
  const [access, setAccess] = useState<"later" | "password" | "invite">("later");
  const [password, setPassword] = useState("");
  const sendNow = access === "invite";
  const [busy, setBusy] = useState(false);

  function close() {
    onOpenChange(false);
    setAccess("later");
    setPassword("");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!firstName.trim()) return toast.error("First name is required.");
    const contactError = sendNow && invitationContactError(kind, email, phone);
    if (contactError) return toast.error(contactError);
    if (access === "password") {
      const problem = adminPasswordError(password);
      if (problem) return toast.error(problem);
      if (!email.trim() && !normalizePhoneToE164(phone)) return toast.error("Add a mobile number or email. It’s what they sign in with.");
    }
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
      else if (access === "password") {
        try {
          const login = await savePassword({ data: { kind, id: result.id, password } });
          toast.success("Account ready", { description: `They sign in with ${login.signIn} and the password you set.` });
        } catch (error) {
          toast.warning(error instanceof Error ? error.message : "Profile saved. Set the password again from access setup.");
        }
      } else await sendInvitation({ kind, id: result.id }, sendNow);
      close();
      if (personDraft) personDraft.setName("");
      else { setFirstName(""); setLastName(""); }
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
      <DialogContent className="max-h-[85dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add person</DialogTitle>
        </DialogHeader>
        <form className="space-y-3" onSubmit={submit}>
          {personHeader?.(busy)}
          {!personHeader && <Label>
            Team role
            <select value={kind} disabled={busy} onChange={event => setKind(event.target.value as "coach" | "staff")}
              className="mt-1.5 block h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
              <option value="staff">{STAFF_ROLE_INFO.finance.label}</option>
              <option value="coach">{STAFF_ROLE_INFO.coach.label}</option>
            </select>
          </Label>}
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
              type="email"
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
          <Label>
            Access
            <select value={access} disabled={busy} onChange={event => {
              setAccess(event.target.value as typeof access);
              setPassword("");
            }} className="mt-1.5 block h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
              <option value="later">Set up later</option>
              <option value="password">Set a password now</option>
              <option value="invite">Send invitation now</option>
            </select>
          </Label>
          {access === "password" && <Label className="block space-y-2">
            <span>Password</span>
            <PasswordInput required minLength={ADMIN_PASSWORD_MIN} autoComplete="new-password"
              value={password} onChange={event => setPassword(event.target.value)} />
            <span className="block text-xs font-normal text-muted-foreground">Anything you like, at least {ADMIN_PASSWORD_MIN} characters. No email needed: without one they sign in with their mobile number.</span>
          </Label>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? "Creating…" : access === "password" ? CREATE_ACCOUNT_LABEL : sendNow ? CREATE_AND_INVITE_LABEL : CREATE_ACCOUNT_LABEL}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
