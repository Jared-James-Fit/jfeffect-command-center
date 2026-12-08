import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { PersonDraft, PersonFormHeader } from "@/components/accounts/person-draft";
import { useServerFn } from "@tanstack/react-start";
import { prepareAccount } from "@/lib/account-onboarding.functions";
import { CREATE_ACCOUNT_LABEL, CREATE_AND_INVITE_LABEL } from "@/lib/account-onboarding";
import { SendInvitationToggle, invitationContactError, useOpenPreparedAccount, useSendAfterCreation } from "@/components/account/account-onboarding";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useState } from "react";
import { toast } from "sonner";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Checkbox } from "@/components/ui/checkbox";
import { DefaultAccessChecklist } from "@/components/admin/jf-default-access-checklist";
import { ACCOUNT_TYPES, type AccountType } from "@/lib/membership";

export function MemberCreationForm({ personHeader, personDraft, selectedAccountType, onCancel, onCreated, onBusyChange, accessNote, offerNote }: {
  personHeader?: PersonFormHeader;
  personDraft?: PersonDraft;
  selectedAccountType?: AccountType;
  onCancel?: () => void;
  onCreated?: () => void;
  onBusyChange?: (busy: boolean) => void;
  accessNote?: ReactNode;
  offerNote?: ReactNode;
} = {}) {
  const openAccount = useOpenPreparedAccount();
  const create = useServerFn(prepareAccount);
  const sendInvitation = useSendAfterCreation();
  const [requestId] = useState(() => crypto.randomUUID());
  const [localPhone, setLocalPhone] = useState("");
  const [sendNow, setSendNow] = useState(false);
  const [localEmail, setLocalEmail] = useState("");
  const [localName, setLocalName] = useState("");
  const { name, setName, email, setEmail, phone, setPhone } = personDraft ?? {
    name: localName, setName: setLocalName, email: localEmail, setEmail: setLocalEmail, phone: localPhone, setPhone: setLocalPhone,
  };
  const [localAccountType, setAccountType] = useState<AccountType>("jf_member");
  const accountType = selectedAccountType ?? localAccountType;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [overrides, setOverrides] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  const { data: levels = [] } = useQuery({
    queryKey: ["access-levels"],
    queryFn: async () => (await supabase.from("access_levels").select("*").order("sort_order")).data ?? [],
  });

  const toggle = (k: string) => setSelected((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });
  const toggleOverride = (k: string) => setOverrides((s) => { const n = new Set(s); n.has(k) ? n.delete(k) : n.add(k); return n; });

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const contactError = sendNow && invitationContactError("member", email, phone);
    if (contactError) return toast.error(contactError);
    setBusy(true);
    onBusyChange?.(true);
    try {
      const result = await create({ data: {
        kind: "member", id: requestId, name, email, phone, accountType,
        extraAccess: Array.from(selected).filter((key) => !overrides.has(key)),
        excludedAccess: Array.from(overrides),
      } });
      if (result.existing) toast.message("This person already has an account. Opening it for you.");
      else await sendInvitation({ kind: "member", id: result.id }, sendNow);
      onCreated?.();
      void openAccount(result);
    } catch (e: any) { toast.error(e?.message ?? "Couldn't create"); }
    finally { setBusy(false); onBusyChange?.(false); }
  };

  return (
      <form onSubmit={onSubmit} className="space-y-3">
          {personHeader?.(busy)}
          {offerNote}
          {!personHeader && <div>
            <Label>Account type</Label>
            <select className="mt-1 block h-9 w-full rounded-md border bg-background px-3 text-sm" value={accountType} onChange={(e) => setAccountType(e.target.value as any)}>
              {(Object.keys(ACCOUNT_TYPES) as AccountType[]).map((k) => (
                <option key={k} value={k}>{ACCOUNT_TYPES[k].label}</option>
              ))}
            </select>
          </div>}

          <details className="rounded-lg border border-border p-3" open={personHeader ? undefined : true}>
            <summary className="cursor-pointer text-sm font-medium">View access</summary>
            <div className="mt-3 space-y-3">
              {accessNote}
              <DefaultAccessChecklist
                accountType={accountType}
                overrides={overrides}
                onToggleOverride={toggleOverride}
              />

          <details className="rounded-md border border-border p-2">
            <summary className="cursor-pointer text-sm font-medium">Advanced · Extra access</summary>
            <div className="mt-2">
            <div className="text-xs text-muted-foreground mb-2">
              Anything you check here is granted in addition to the defaults above.
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {(levels as any[]).map((lv) => (
                <label key={lv.key} className="flex items-center gap-2 rounded-md border p-2 text-sm">
                  <Checkbox checked={selected.has(lv.key)} onCheckedChange={() => toggle(lv.key)} />
                  <span>{lv.label}</span>
                </label>
              ))}
            </div>
            </div>
          </details>
            </div>
          </details>
          <div><Label>Full name</Label><Input value={name} onChange={(e) => setName(e.target.value)} required /></div>
          <div><Label>Mobile (optional)</Label><Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} /></div>
          <div><Label>Email (optional)</Label><Input type="text" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} /></div>
          <SendInvitationToggle checked={sendNow} onChange={setSendNow} />
          <div className="flex gap-2">
            <Button type="submit" disabled={busy}>{busy ? "Creating…" : personHeader && accountType === "jf_member" ? (sendNow ? "Create free account & invite" : "Create free account") : sendNow ? CREATE_AND_INVITE_LABEL : CREATE_ACCOUNT_LABEL}</Button>
            {onCancel ? <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button> : <Button asChild variant="ghost"><Link to="/admin/members">Cancel</Link></Button>}
          </div>
      </form>
  );
}