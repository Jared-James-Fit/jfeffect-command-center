import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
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
import { PasswordInput } from "@/components/ui/password-input";
import { TeamLoginTest } from "./team-login-test";
import { Switch } from "@/components/ui/switch";
import {
  accessContact,
  ADMIN_PASSWORD_MIN,
  adminPasswordError,
  type AccountKind,
  type AccountRef,
} from "@/lib/account-onboarding";
import {
  addAccountLoginEmail,
  manageAccountInvitation,
  readAccountOnboarding,
  saveAccountContact,
  setAccountPassword,
} from "@/lib/account-onboarding.functions";

type InvitationAction = "send" | "resend" | "copy" | "revoke";

export function SendInvitationToggle({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Label className="flex min-h-10 cursor-pointer items-center justify-between gap-3">
      Send invitation now
      <Switch checked={checked} onCheckedChange={onChange} />
    </Label>
  );
}

export function useOpenPreparedAccount(openStaff?: (id: string) => void) {
  const navigate = useNavigate();
  return (account: AccountRef | { kind: "team"; id: string }) => {
    switch (account.kind) {
      case "client":
        return navigate({ to: "/admin/clients/$id", params: { id: account.id } });
      case "member":
        return navigate({ to: "/admin/members/$memberId", params: { memberId: account.id } });
      case "coach":
        return navigate({ to: "/admin/coaches/$id", params: { id: account.id } });
      case "staff":
        if (openStaff) return openStaff(account.id);
        return navigate({
          to: "/admin/team",
          search: { tab: "staff-media", staffDraft: account.id },
        });
      case "team":
        return navigate({
          to: "/admin/team",
          search: { tab: "staff-media", teamUserId: account.id },
        });
    }
  };
}

export function useSendAfterCreation() {
  const manage = useServerFn(manageAccountInvitation);
  return async (ref: AccountRef, send: boolean) => {
    if (!send) {
      toast.success("Account created");
      return;
    }
    try {
      const result = await manage({ data: { ...ref, action: "send" } });
      if (result.sent) {
        toast.success(
          result.method === "email"
            ? "Account created. Invitation queued."
            : "Account created. Invitation sent.",
        );
        return;
      }
    } catch (error) {
      toast.warning(error instanceof Error ? error.message : "The invitation could not be sent.");
    }
    toast.message("Account created. You can send its invitation from account management.");
  };
}

export function AccountOnboarding({
  kind,
  id,
  onChanged,
}: AccountRef & {
  onChanged?: () => void;
}) {
  const ref = { kind, id };
  const qc = useQueryClient();
  const read = useServerFn(readAccountOnboarding);
  const manage = useServerFn(manageAccountInvitation);
  const queryKey = ["account-onboarding", kind, id];
  const { data, isError, refetch } = useQuery({ queryKey, queryFn: () => read({ data: ref }) });
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copiedLink, setCopiedLink] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [settingPassword, setSettingPassword] = useState(false);
  const [addingEmail, setAddingEmail] = useState(false);
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey });
    void qc.invalidateQueries({ queryKey: ["team-access"] });
    void qc.invalidateQueries({ queryKey: ["coaches"] });
    onChanged?.();
  };

  async function run(action: InvitationAction) {
    setBusy(true);
    try {
      const result = await manage({ data: { ...ref, action } });
      if (result.link) {
        try {
          await navigator.clipboard.writeText(result.link);
          toast.success("Setup link copied");
        } catch {
          setCopiedLink(result.link);
        }
      } else if (result.revoked) {
        setCopiedLink(null);
        toast.success("Invitation revoked");
      } else if (result.sent) {
        toast.success(result.method === "email" ? "Invitation queued" : "Invitation sent");
      } else {
        toast.error("Invitation delivery failed. Try again or copy the setup link.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not update invitation.");
    } finally {
      setConfirming(false);
      await qc.invalidateQueries({ queryKey });
      onChanged?.();
      setBusy(false);
    }
  }

  if (isError)
    return (
      <Button size="sm" variant="ghost" onClick={() => void refetch()}>
        Retry loading access setup
      </Button>
    );
  if (!data) return <p className="text-sm text-muted-foreground">Loading access setup…</p>;
  const active = data.status === "Active";
  // No email or phone yet: the setup link is the way in, and the person adds their own details.
  const noContact = data.action === "Set up access";
  return (
    <section className="space-y-3" aria-label="Access setup">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">Access setup</h3>
        <Badge variant="outline">{data.testLogin ? "Testing" : data.emailNeeded ? "Email needed" : data.status}</Badge>
      </div>
      {data.signIn && (
        <>
          <p className="break-words text-sm text-muted-foreground">
            Signs in with <span className="font-medium text-foreground">{data.signIn}</span>
          </p>
          {data.emailNeeded && (
            <p className="text-xs text-muted-foreground">
              Setup isn’t complete until this login has an email. They can add it in Settings, or you can add it here.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {data.emailNeeded && (
              <Button size="sm" disabled={busy} onClick={() => setAddingEmail(true)}>Add email</Button>
            )}
            {data.canSetPassword && (
              <Button size="sm" variant={data.emailNeeded ? "ghost" : "outline"} disabled={busy}
                onClick={() => setSettingPassword(true)}>
                Reset password
              </Button>
            )}
          </div>
        </>
      )}
      {!active && !data.legacy && !data.testLogin && (
            <>
              {data.restricted && (
                <p className="text-xs text-muted-foreground">
                  Review this account’s access restrictions before inviting.
                </p>
              )}
              {(data.email || data.phone) && (
                <p className="break-words text-sm text-muted-foreground">
                  {[data.email, data.phone].filter(Boolean).join(" · ")}
                </p>
              )}
              {noContact && !data.restricted && (
                <p className="text-sm text-muted-foreground">
                  Send them this link. They add their own email or mobile number and choose a password.
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2">
                {noContact ? (
                  <Button size="sm" disabled={busy || data.restricted} onClick={() => void run("copy")} data-copy-setup-link>
                    Copy setup link
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy || data.restricted}
                    onClick={() => void run(data.action === "Resend invitation" ? "resend" : "send")}
                  >
                    {data.action}
                  </Button>
                )}
                {noContact && data.canEditContact !== false && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(true)}>
                    Add email or phone
                  </Button>
                )}
                {data.action !== "Set up access" && data.canEditContact !== false && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setEditing(true)}
                  >
                    {kind === "staff" ? "Edit details" : "Edit contact"}
                  </Button>
                )}
                {data.action !== "Set up access" && !data.restricted && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void run("copy")}
                  >
                    Copy setup link
                  </Button>
                )}
                {data.canSetPassword && !noContact && (
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSettingPassword(true)}>
                    Set password
                  </Button>
                )}
                {data.canRevoke && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => setConfirming(true)}
                  >
                    Revoke invitation
                  </Button>
                )}
              </div>
            </>
          )}
      {(kind === "coach" || kind === "staff") && data.testLogin && (
        <TeamLoginTest kind={kind} id={id} testLogin={data.testLogin}
          recipientEmail={accessContact(kind, data.email) === "email" ? data.email : null}
          onChanged={() => {
            void qc.invalidateQueries({ queryKey });
            void qc.invalidateQueries({ queryKey: ["team-access"] });
            void qc.invalidateQueries({ queryKey: ["coaches"] });
            onChanged?.();
          }} />
      )}
      {copiedLink && (
        <Input
          value={copiedLink}
          readOnly
          onFocus={(event) => event.target.select()}
          aria-label="Setup link"
        />
      )}
      {editing && (
        <ContactDialog
          refData={ref}
          current={data}
          onClose={() => setEditing(false)}
          onSaved={async () => {
            setCopiedLink(null);
            await qc.invalidateQueries({ queryKey });
            onChanged?.();
          }}
        />
      )}
      {settingPassword && (
        <PasswordDialog refData={ref} reset={!!data.signIn} onClose={() => setSettingPassword(false)} onSaved={refresh} />
      )}
      {addingEmail && (
        <LoginEmailDialog refData={ref} suggested={data.email} onClose={() => setAddingEmail(false)} onSaved={refresh} />
      )}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Revoke invitation?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            The existing setup link will stop working. You can send a new invitation from here.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => void run("revoke")}>
              Revoke invitation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ContactDialog({
  refData,
  current,
  onClose,
  onSaved,
}: {
  refData: AccountRef;
  current: {
    email: string | null;
    phone: string | null;
    firstName?: string | null;
    lastName?: string | null;
    status: string;
  };
  onClose: () => void;
  onSaved: () => void;
}) {
  const save = useServerFn(saveAccountContact);
  const [email, setEmail] = useState(current.email ?? "");
  const [phone, setPhone] = useState(current.phone ?? "");
  const [firstName, setFirstName] = useState(current.firstName ?? "");
  const [lastName, setLastName] = useState(current.lastName ?? "");
  const [busy, setBusy] = useState(false);
  const hasAccessContact = accessContact(refData.kind, email, phone);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {current.email || current.phone ? "Edit contact details" : "Add email or phone"}
          </DialogTitle>
        </DialogHeader>
        <form
          className="space-y-3"
          onSubmit={async (event) => {
            event.preventDefault();
            setBusy(true);
            try {
              const result = await save({
                data: {
                  ...refData,
                  email,
                  phone,
                  ...(refData.kind === "staff" ? { firstName, lastName } : {}),
                },
              });
              toast.success(
                result.revoked
                  ? "Details saved. The previous invitation was revoked."
                  : "Details saved",
              );
              onSaved();
              onClose();
            } catch (error) {
              toast.error(
                error instanceof Error ? error.message : "Could not save contact details.",
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          {refData.kind === "staff" && (
            <div className="grid grid-cols-2 gap-3">
              <Label>
                First name
                <Input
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
          )}
          <Label>
            Email
            <Input
              type="text"
              inputMode="email"
              autoComplete="off"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </Label>
          <Label>
            Mobile
            <Input type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} />
          </Label>
          {!hasAccessContact && (
            <p className="text-xs text-muted-foreground">
              {refData.kind === "coach" || refData.kind === "staff"
                ? "Add an email to send the invitation, or a mobile number to set their password. Or close this and copy the setup link: they add their own."
                : "Add an email or mobile number to set their password or send an invitation."}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Save details
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PasswordDialog({ refData, reset, onClose, onSaved }: {
  refData: AccountRef;
  reset: boolean;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const save = useServerFn(setAccountPassword);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ signIn: string; emailNeeded: boolean } | null>(null);
  const problem = adminPasswordError(password);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{done ? "Password saved" : reset ? "Reset password" : "Set password"}</DialogTitle>
        </DialogHeader>
        {done ? (
          <div className="space-y-3 text-sm">
            <p>They sign in with <span className="font-medium">{done.signIn}</span> and the password you just set.</p>
            {done.emailNeeded && (
              <p className="text-muted-foreground">
                The account shows “Email needed” until an email is added. They can add it in Settings, or you can add it here.
              </p>
            )}
            <DialogFooter><Button onClick={onClose}>Done</Button></DialogFooter>
          </div>
        ) : (
          <form className="space-y-3" onSubmit={async (event) => {
            event.preventDefault();
            if (problem) return toast.error(problem);
            setBusy(true);
            try {
              const result = await save({ data: { ...refData, password } });
              setPassword("");
              setDone(result);
              await onSaved();
            } catch (error) {
              toast.error(error instanceof Error ? error.message : "Could not save the password.");
            } finally {
              setBusy(false);
            }
          }}>
            <p className="text-sm text-muted-foreground">
              {reset
                ? "Their current password stops working."
                : "This makes their login now. No email needed: without one, they sign in with their mobile number."}
            </p>
            <Label className="block space-y-2">
              <span>Password</span>
              <PasswordInput required autoComplete="new-password" minLength={ADMIN_PASSWORD_MIN} value={password}
                onChange={(event) => setPassword(event.target.value)} />
              <span className="block text-xs font-normal text-muted-foreground">
                Anything you like, at least {ADMIN_PASSWORD_MIN} characters.
              </span>
            </Label>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={busy || !!problem}>{busy ? "Saving…" : "Save password"}</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function LoginEmailDialog({ refData, suggested, onClose, onSaved }: {
  refData: AccountRef;
  suggested: string | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const save = useServerFn(addAccountLoginEmail);
  const [email, setEmail] = useState(suggested ?? "");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Add email</DialogTitle></DialogHeader>
        <form className="space-y-3" onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          try {
            const result = await save({ data: { ...refData, email } });
            toast.success("Email added. Setup complete.", { description: `They now sign in with ${result.email}.` });
            await onSaved();
            onClose();
          } catch (error) {
            toast.error(error instanceof Error ? error.message : "Could not add the email.");
          } finally {
            setBusy(false);
          }
        }}>
          <p className="text-sm text-muted-foreground">
            From now on they sign in with this email instead of their mobile number. Their password stays the same.
          </p>
          <Label className="block space-y-2">
            <span>Email</span>
            <Input type="text" inputMode="email" autoComplete="off" value={email} onChange={(event) => setEmail(event.target.value)} />
          </Label>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !email.trim()}>{busy ? "Saving…" : "Add email"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function invitationContactError(kind: AccountKind, email: string, phone: string) {
  if (accessContact(kind, email, phone)) return null;
  return kind === "coach" || kind === "staff"
    ? "Enter a valid email to send an invitation."
    : "Enter a valid email or mobile number to send an invitation.";
}
