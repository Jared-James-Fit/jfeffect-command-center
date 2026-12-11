import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Check, Send, Share2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/lib/auth";
import { myReferralName, sendFriendReferral } from "@/lib/membership-referrals.functions";
import { referralInput, referralLink } from "@/lib/membership-referrals";

export function MembershipReferralDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Invite a friend</DialogTitle>
          <DialogDescription>
            Give them a link to their own free membership application.
          </DialogDescription>
        </DialogHeader>
        {open && <ReferralForm onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function ReferralForm({ onDone }: { onDone: () => void }) {
  const { user } = useAuth();
  const getName = useServerFn(myReferralName);
  const invite = useServerFn(sendFriendReferral);
  const name = useQuery({
    queryKey: ["referral-name", user?.id],
    queryFn: () => getName(),
    enabled: !!user,
    staleTime: 300_000,
  });
  const [channel, setChannel] = useState<"sms" | "email">("sms");
  const [firstName, setFirstName] = useState("");
  const [contact, setContact] = useState("");
  const [requested, setRequested] = useState(false);
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState("");
  const [receipt, setReceipt] = useState("");
  const [manualCopy, setManualCopy] = useState(false);
  const link = referralLink(name.data?.name ?? null);

  async function share() {
    setMessage("");
    try {
      if (navigator.share) {
        await navigator.share({ title: "Join JF Effect", url: link });
      } else {
        await navigator.clipboard.writeText(link);
        setMessage("Invite link copied.");
      }
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setManualCopy(true);
    }
  }

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (sending) return;
    if (!requested) {
      setMessage("Confirm they asked for an invite.");
      return;
    }
    const input = referralInput.safeParse({ firstName, channel, contact, requested });
    if (!input.success) {
      setMessage(input.error.issues[0].message);
      return;
    }
    setSending(true);
    setMessage("");
    try {
      const { state } = await invite({ data: input.data });
      const messages = {
        queued: "Referral saved. The invite email is queued.",
        sent: "Referral saved. The text was submitted for delivery.",
        duplicate: "No additional invite was sent.",
        unsent: "Referral saved. The app couldn’t send the invite.",
        unconfirmed: "Referral saved. Delivery couldn’t be confirmed.",
      };
      setReceipt(messages[state]);
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Couldn’t confirm the invite. You can share the link yourself.",
      );
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="space-y-4">
      <Button
        variant="outline"
        className="w-full justify-start gap-2"
        onClick={share}
        disabled={name.isLoading}
      >
        <Share2 size={17} /> Share my invite link
      </Button>
      {manualCopy && (
        <label className="block text-sm">
          Copy your invite link
          <Input readOnly value={link} onFocus={(event) => event.currentTarget.select()} />
        </label>
      )}
      {receipt ? (
        <div role="status" className="space-y-4 border-t pt-4">
          <p className="flex items-start gap-2 text-sm">
            <Check size={18} className="shrink-0" />
            {receipt}
          </p>
          <Button className="w-full" onClick={onDone}>
            Done
          </Button>
        </div>
      ) : (
        name.data?.canSend && (
          <form onSubmit={send} className="space-y-3 border-t pt-4">
            <h3 className="text-sm font-semibold">Send through JF Effect</h3>
            <div aria-label="Delivery method" role="group" className="flex gap-2">
              {(["sms", "email"] as const).map((ch) => (
                <Button
                  key={ch}
                  type="button"
                  variant={channel === ch ? "default" : "outline"}
                  size="sm"
                  disabled={sending}
                  aria-pressed={channel === ch}
                  onClick={() => {
                    if (channel !== ch) {
                      setChannel(ch);
                      setContact("");
                      setMessage("");
                    }
                  }}
                >
                  {ch === "sms" ? "Text" : "Email"}
                </Button>
              ))}
            </div>
            <div className="space-y-1">
              <Label htmlFor="jf-referral-name">Friend’s first name</Label>
              <Input
                id="jf-referral-name"
                maxLength={60}
                required
                autoComplete="off"
                value={firstName}
                onChange={(e) => setFirstName(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="jf-referral-contact">
                {channel === "sms" ? "Mobile number" : "Email address"}
              </Label>
              <Input
                id="jf-referral-contact"
                maxLength={254}
                required
                type={channel === "sms" ? "tel" : "email"}
                autoComplete="off"
                value={contact}
                onChange={(e) => setContact(e.target.value)}
              />
            </div>
            <label className="flex items-start gap-2 text-sm">
              <input
                className="mt-1 accent-primary"
                type="checkbox"
                checked={requested}
                onChange={(e) => setRequested(e.target.checked)}
              />
              I know them personally. They asked for this invite and agreed I could share their
              details with Jared.
            </label>
            <p className="text-xs text-muted-foreground">Your name appears on the invitation.</p>
            <Button type="submit" className="w-full gap-2" disabled={sending}>
              <Send size={16} />
              {sending
                ? "Submitting…"
                : channel === "sms"
                  ? "Send one text invite"
                  : "Send one email invite"}
            </Button>
          </form>
        )
      )}
      {message && (
        <p className="text-sm" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
