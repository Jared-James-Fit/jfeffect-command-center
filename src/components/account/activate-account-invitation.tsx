import { useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  activateAccountInvitation,
  emailAccountSetupCode,
  peekAccountInvitation,
} from "@/lib/account-onboarding.functions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";

export function ActivateAccountInvitation({ token }: { token: string }) {
  const navigate = useNavigate();
  const peek = useServerFn(peekAccountInvitation);
  const send = useServerFn(emailAccountSetupCode);
  const activate = useServerFn(activateAccountInvitation);
  const { data, isPending } = useQuery({
    queryKey: ["account-invitation", token],
    queryFn: () => peek({ data: { token } }),
    staleTime: Infinity,
    gcTime: 0,
  });
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingEmail, setEditingEmail] = useState(false);
  const [password, setPassword] = useState("");
  const [verified, setVerified] = useState<{
    email: string;
    staff: boolean;
    userId: string;
    competitionId: string | null;
  } | null>(null);

  function finish(staff: boolean, competitionId: string | null) {
    window.history.replaceState({}, "", "/setup");
    if (competitionId) {
      void navigate({
        to: "/portal/competition",
        search: { meet: competitionId, onboard: true },
        replace: true,
      });
    } else {
      void navigate({ to: staff ? "/admin" : "/portal", replace: true });
    }
  }

  async function requestCode() {
    setBusy(true);
    try {
      const result = await send({ data: { token, email } });
      setSentTo(result.emailHint);
      setEditingEmail(false);
      toast.success("Verification code requested");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send the verification code.");
    } finally {
      setBusy(false);
    }
  }

  async function verifyCode() {
    setBusy(true);
    try {
      const result = await activate({ data: { token, code } });
      const { data: session, error } = await supabase.auth.setSession({
        access_token: result.access_token,
        refresh_token: result.refresh_token,
      });
      if (error || !session.user)
        throw new Error("Your account is ready. Use Forgot password to sign in.");
      if (result.newLogin)
        setVerified({
          email: result.email,
          staff: result.staff,
          userId: session.user.id,
          competitionId: result.competitionId,
        });
      else finish(result.staff, result.competitionId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not verify the code.");
    } finally {
      setBusy(false);
    }
  }

  async function savePassword() {
    if (!verified) return;
    setBusy(true);
    try {
      const { data: session } = await supabase.auth.getUser();
      if (session.user?.id !== verified.userId)
        throw new Error("Your session changed. Use Forgot password to sign in.");
      const { error } = await supabase.auth.updateUser({ password });
      if (error) throw new Error(error.message);
      finish(verified.staff, verified.competitionId);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save your password.");
    } finally {
      setBusy(false);
    }
  }

  if (verified)
    return (
      <form
        className="w-full space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void savePassword();
        }}
      >
        <h2 className="text-xl font-semibold">Create your password</h2>
        <input type="hidden" name="username" autoComplete="username" value={verified.email} />
        <Label>
          Password
          <PasswordInput
            autoComplete="new-password"
            required
            minLength={8}
            maxLength={72}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </Label>
        <Button type="submit" className="w-full" disabled={busy}>
          Finish setup
        </Button>
      </form>
    );
  if (isPending) return <p className="text-sm text-muted-foreground">Checking your invitation…</p>;
  if (!data?.valid)
    return (
      <div className="space-y-3">
        <h2 className="text-xl font-semibold">This invitation is unavailable</h2>
        <p className="text-sm text-muted-foreground">
          Ask JF Effect for a new link. If your account is ready, you can sign in.
        </p>
        <Button asChild variant="outline">
          <Link to="/auth">Sign in</Link>
        </Button>
      </div>
    );
  const codeStep = !editingEmail && (!!sentTo || data.codeRequested);
  return (
    <form
      className="w-full space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void (codeStep ? verifyCode() : requestCode());
      }}
    >
      <h2 className="text-xl font-semibold">Verify your email</h2>
      {!editingEmail && (sentTo || data.emailHint) && (
        <p className="text-sm text-muted-foreground">
          {codeStep ? "Enter the code sent to " : "We’ll send a code to "}
          {sentTo || data.emailHint}.
        </p>
      )}
      {(editingEmail || (!data.emailHint && !codeStep)) && (
        <Label>
          Email
          <Input
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Label>
      )}
      {codeStep && (
        <Label>
          Verification code
          <Input
            inputMode="numeric"
            autoComplete="one-time-code"
            required
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </Label>
      )}
      <Button type="submit" className="w-full" disabled={busy}>
        {codeStep ? "Verify and continue" : "Email verification code"}
      </Button>
      {codeStep && (
        <Button
          type="button"
          variant="ghost"
          className="w-full"
          disabled={busy}
          onClick={() => void requestCode()}
        >
          Send another code
        </Button>
      )}
      {codeStep && data.emailEditable && (
        <Button
          type="button"
          variant="ghost"
          className="w-full"
          disabled={busy}
          onClick={() => setEditingEmail(true)}
        >
          Change email
        </Button>
      )}
    </form>
  );
}
