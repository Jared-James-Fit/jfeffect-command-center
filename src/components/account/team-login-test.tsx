import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Copy, KeyRound } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { endTeamLoginTest, startTeamLoginTest } from "@/lib/account-onboarding.functions";
import { passwordIsValid } from "@/lib/account-recovery.constants";

type Props = {
  kind: "coach" | "staff";
  id: string;
  testLogin: { email: string; userId: string } | null;
  recipientEmail: string | null;
  onChanged: () => void;
};

export function TeamLoginTest({ kind, id, testLogin, recipientEmail, onChanged }: Props) {
  const navigate = useNavigate();
  const testEmail = testLogin?.email;
  const start = useServerFn(startTeamLoginTest);
  const end = useServerFn(endTeamLoginTest);
  const [dialog, setDialog] = useState<"start" | "end" | null>(null);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  function close() {
    setPassword("");
    setDialog(null);
  }

  async function startTest() {
    setBusy(true);
    try {
      const result = await start({ data: { kind, id, password } });
      close();
      toast.success("Test login ready", { description: result.email });
      onChanged();
      if (kind === "staff")
        void navigate({
          to: "/admin/team",
          search: { tab: "staff-media", teamUserId: result.userId },
        });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create the test login.");
    } finally {
      setBusy(false);
    }
  }

  async function endTest(invite: boolean) {
    if (!testLogin) return;
    setBusy(true);
    try {
      const result = await end({ data: { kind, id, invite, testUserId: testLogin.userId } });
      close();
      if (result.warning) toast.warning(result.warning);
      else toast.success(result.invited ? "Test ended. Team invitation queued." : "Test ended");
      onChanged();
      if (kind === "staff")
        void navigate({ to: "/admin/team", search: { tab: "staff-media", staffDraft: id } });
      else void navigate({ to: "/admin/coaches/$id", params: { id } });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not end the test.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      {testEmail ? (
        <div className="space-y-2">
          <p className="text-sm">
            Sign in from a private browser window. Use your own authenticator app when prompted for
            two-step sign-in.
          </p>
          <div className="flex items-center gap-2">
            <span className="min-w-0 select-all break-all text-xs text-muted-foreground">
              {testEmail}
            </span>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Copy test email"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(testEmail);
                  toast.success("Test email copied");
                } catch {
                  toast.message("Select and copy the test email.");
                }
              }}
            >
              <Copy className="h-4 w-4" />
            </Button>
          </div>
          <Button size="sm" variant="outline" onClick={() => setDialog("end")}>
            Finish testing
          </Button>
        </div>
      ) : (
        <Button variant="outline" size="sm" onClick={() => setDialog("start")}>
          <KeyRound className="mr-1.5 h-4 w-4" /> Set test password
        </Button>
      )}
      <Dialog
        open={dialog !== null}
        onOpenChange={(open) => {
          if (!open && !busy) close();
        }}
      >
        <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {dialog === "end" ? "Finish testing?" : "Create a test login"}
            </DialogTitle>
          </DialogHeader>
          {dialog === "start" && (
            <form
              className="space-y-4"
              onSubmit={(event) => {
                event.preventDefault();
                void startTest();
              }}
            >
              <p className="text-sm text-muted-foreground">
                Use a temporary email and your own password to try this person’s{" "}
                {kind === "coach" ? "coaching" : "finance"} access. Changes you make in the app are
                real.
              </p>
              <Label className="block space-y-2">
                <span>Test password</span>
                <PasswordInput
                  required
                  autoComplete="new-password"
                  minLength={10}
                  maxLength={72}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <span className="block text-xs font-normal text-muted-foreground">
                  Use at least 10 characters, including uppercase, lowercase, a number and a symbol.
                </span>
              </Label>
              <Button type="submit" disabled={busy || !passwordIsValid(password)}>
                {busy ? "Creating…" : "Create test login"}
              </Button>
            </form>
          )}
          {dialog === "end" && (
            <>
              <p className="text-sm text-muted-foreground">
                Your test login and devices lose access. The team member will set up their own
                password and two-step sign-in.
              </p>
              {recipientEmail && <p className="break-all text-sm">{recipientEmail}</p>}
              <div className="flex flex-wrap gap-2">
                {recipientEmail && (
                  <Button disabled={busy} onClick={() => void endTest(true)}>
                    End test &amp; invite
                  </Button>
                )}
                <Button
                  variant={recipientEmail ? "outline" : "default"}
                  disabled={busy}
                  onClick={() => void endTest(false)}
                >
                  End test
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
