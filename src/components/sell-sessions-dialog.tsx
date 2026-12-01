import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { Banknote, ChevronDown, Copy, CreditCard, ExternalLink, Info, Ticket, Wallet } from "lucide-react";
import { listCoachingProducts } from "@/lib/coaching-products.functions";
import { createSessionPackageSale } from "@/lib/pt-pack.functions";
import { createCheckoutSessionForAssignment } from "@/lib/stripe-checkout.functions";
import { createPaymentShareLink } from "@/lib/payment-share.functions";
import { getShareablePaymentUrl } from "@/components/payments/copy-payment-link-button";
import { autoSendPaymentRequestMessage } from "@/lib/sms-links.functions";
import { autoMessageClientAboutPurchase } from "@/lib/payment-request-message";
import { RecordPaymentDialog } from "@/components/admin/sale-payment-dialogs";

type Channel = "stripe" | "etransfer" | "cash";
type Sale = { purchaseId: string; name: string; totalCents: number; currency: string };
const RATE = 4000;
const FULL = "c0c88ad9-74b6-4b58-810d-245429f789df";
const SINGLE = "1b4d0792-70f7-4a7f-86c3-f7009dfddbf9";

function Help({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return <div className="space-y-1">
    <button type="button" className="inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary" onClick={() => setOpen(v => !v)} aria-expanded={open} aria-controls={id}><Info className="h-3.5 w-3.5" aria-hidden="true" />{label}<ChevronDown className={`h-3 w-3 ${open ? "rotate-180" : ""}`} /></button>
    <div hidden={!open} id={id} className="rounded-md border bg-muted/30 p-2 text-xs text-muted-foreground">{children}</div>
  </div>;
}
const money = (cents: number, currency = "CAD") => new Intl.NumberFormat("en-CA", { style: "currency", currency: currency.toUpperCase() }).format(cents / 100);
const paymentCount = (p: any) => p.mode === "subscription" ? Number(String(p.payment_structure ?? "").match(/(\d+)\s+payments?\b/i)?.[1] ?? 0) : 1;
const cadence = (p: any) => /bi-?weekly|every 2 weeks/i.test(p.payment_structure ?? "") ? "every 2 weeks" : /weekly/i.test(p.payment_structure ?? "") ? "weekly" : "monthly";

export function SellSessionsDialog({ open, onOpenChange, clientId }: { open: boolean; onOpenChange: (o: boolean) => void; clientId: string }) {
  const qc = useQueryClient();
  const list = useServerFn(listCoachingProducts);
  const create = useServerFn(createSessionPackageSale);
  const share = useServerFn(createPaymentShareLink);
  const checkout = useServerFn(createCheckoutSessionForAssignment);
  const send = useServerFn(autoSendPaymentRequestMessage);
  const productsQ = useQuery({ queryKey: ["coaching-products"], queryFn: () => list(), enabled: open, staleTime: 0, refetchOnMount: "always" });
  const [channel, setChannel] = useState<Channel>("stripe");
  const [productId, setProductId] = useState(FULL);
  const [customSessions, setCustomSessions] = useState("16");
  const [rate, setRate] = useState("40");
  const [expiry, setExpiry] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [sale, setSale] = useState<Sale | null>(null);
  const [recording, setRecording] = useState<Sale | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef("");
  const locked = useRef(false);

  useEffect(() => {
    if (!open) return;
    requestId.current = crypto.randomUUID();
    setChannel("stripe"); setProductId(FULL); setCustomSessions("16"); setRate("40");
    setExpiry(""); setNote(""); setSale(null); setUrl(null); setSent(false); setError(""); setBusy(false);
  }, [open, clientId]);

  const products = ((productsQ.data?.items ?? []) as any[]).filter(p => p.status === "Active" && p.active && !p.archived && !p.is_one_off && Number(p.sessions_included) > 0 && (p.mode !== "subscription" || paymentCount(p) > 1) && (channel !== "stripe" || !!p.stripe_price_id) && (channel === "stripe" || p.mode !== "subscription"))
    .sort((a,b) => Number(a.sessions_included) - Number(b.sessions_included) || paymentCount(a) - paymentCount(b) || a.name.localeCompare(b.name));
  const custom = productId === "custom";
  const selected = products.find(p => p.id === productId);
  const count = selected ? paymentCount(selected) : 1;
  const sessions = custom ? Number(customSessions) : Number(selected?.sessions_included ?? 0);
  const rateCents = Math.round(Number(rate) * 100);
  const total = custom ? sessions * rateCents : Number(selected?.price_cents ?? 0) * count;
  const currency = custom ? "CAD" : selected?.currency?.toUpperCase() ?? "CAD";
  const valid = (custom ? Number.isInteger(sessions) && sessions >= 1 && sessions <= 200 && Number.isFinite(rateCents) && rateCents >= 50 : !!selected) && Number.isSafeInteger(total) && total >= 50 && total <= 10000000;
  const invalidate = () => {
    for (const key of ["pt-balance", "pt-pack-purchases", "client-session-credits", "client-purchases", "client-billing-overview"]) void qc.invalidateQueries({ queryKey: [key, clientId] });
    void qc.invalidateQueries({ queryKey: ["coaching-product-assignments"] });
    void qc.invalidateQueries({ queryKey: ["coaching-products"] });
  };
  const chooseChannel = (next: Channel) => {
    if (next !== "stripe" && selected?.mode === "subscription") setProductId(FULL);
    setChannel(next);
  };
  const close = () => { if (!locked.current) onOpenChange(false); };
  const submit = async (recordNow = false) => {
    if (locked.current || (!valid && !sale)) return;
    locked.current = true; setBusy(true); setError("");
    try {
      const result = sale ?? await create({ data: { requestId: requestId.current, clientId, productId: custom ? null : productId, channel, customSessions: custom ? sessions : 1, customRateCents: custom ? rateCents : RATE, expiry: expiry || null, note: note.trim() || null } });
      setSale(result); invalidate();
      if (channel === "stripe") {
        // The purchase snapshot requires a client-specific checkout, so the
        // webhook will credit this precise package, not a reusable payment link.
        const link = await getShareablePaymentUrl(share as any, checkout as any, result.purchaseId);
        setUrl(link.url);
        const chat = await autoMessageClientAboutPurchase(send as any, result.purchaseId);
        setSent(chat.sent || chat.reason === "already_sent");
        toast.success(chat.sent ? "Payment request sent" : "Secure payment link ready", { description: chat.sent ? "The client can pay through their messages." : "Copy the link to send it to the client." });
      } else {
        toast.success("Session sale created", { description: "No money has been marked received." });
        if (recordNow) setRecording(result);
        onOpenChange(false);
      }
    } catch (e: any) { setError(e?.message ?? "Could not create sale"); toast.error(e?.message ?? "Could not create sale"); }
    finally { locked.current = false; setBusy(false); }
  };
  return <>
    <Dialog open={open} onOpenChange={v => { if (!v) close(); else onOpenChange(v); }}>
      <DialogContent className="max-w-lg max-h-[92dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Ticket className="h-4 w-4 text-primary" /> Sell Sessions</DialogTitle>
          <DialogDescription>Choose the sessions and how the client will pay.</DialogDescription>
        </DialogHeader>
        {url ? <div className="space-y-3">
          <div className="rounded-lg border p-3"><strong>{sale?.name}</strong><div className="text-sm text-muted-foreground">{sale && money(sale.totalCents, sale.currency)} before tax · {sent ? "Payment request sent in chat" : "Payment link ready to share"}</div></div>
          <Input readOnly value={url} aria-label="Client payment link" />
          <div className="flex gap-2"><Button onClick={async () => { try { await navigator.clipboard.writeText(url); toast.success("Payment link copied"); } catch { toast.error("Select and copy the link above."); } }}><Copy className="mr-2 h-4 w-4" />Copy link</Button><Button variant="outline" onClick={() => window.open(url, "_blank", "noopener,noreferrer")}><ExternalLink className="mr-2 h-4 w-4" />Open checkout</Button></div>
          <p className="text-xs text-muted-foreground">Stripe confirms the payment automatically. No money has been recorded as paid yet.</p>
          <Button className="w-full" onClick={close}>Done</Button>
        </div> : <div className="space-y-4">
          <fieldset disabled={busy || !!sale} className="space-y-4">
            <div className="space-y-2">
              <Label>Payment method</Label>
              <div className="grid grid-cols-3 gap-2">
                {([{id:"stripe",label:"Stripe",icon:CreditCard},{id:"etransfer",label:"E-transfer",icon:Wallet},{id:"cash",label:"Cash",icon:Banknote}] as const).map(m => <Button key={m.id} type="button" variant={channel === m.id ? "default" : "outline"} className="h-12 px-2" onClick={() => chooseChannel(m.id)}><m.icon className="mr-1 h-4 w-4 shrink-0" />{m.label}</Button>)}
              </div>
              <p className="text-xs text-muted-foreground">{channel === "stripe" ? "Secure checkout · automatic payment tracking" : "Manual collection · record payments in Billing when received"}</p>
            </div>
            <div className="space-y-2">
              <Label>Session package</Label>
              {productsQ.isPending ? <p className="text-sm text-muted-foreground">Loading products…</p> : productsQ.isError ? <div className="text-sm text-destructive">Unable to load products. <Button type="button" size="sm" variant="outline" onClick={() => productsQ.refetch()}>Retry</Button></div> : products.map(p => {
                const n = paymentCount(p); const active = productId === p.id;
                return <button key={p.id} type="button" onClick={() => setProductId(p.id)} aria-pressed={active} className={`w-full rounded-lg border p-3 text-left transition-colors ${active ? "border-primary bg-primary/10" : "border-border hover:bg-muted/30"}`}>
                  <div className="flex justify-between gap-2"><span className="font-medium text-sm">{p.id === SINGLE ? "Single session" : p.id === FULL ? "16 sessions · Paid in full" : p.name.replace(/^Personal Training\s*[—–-]\s*/i, "")}</span><strong className="text-sm tabular-nums shrink-0">{money(p.price_cents, p.currency)}{n > 1 ? " / payment" : ""}</strong></div>
                  <div className="flex justify-between gap-2 text-xs text-muted-foreground mt-1"><span>{n > 1 ? `${n} payments · ${cadence(p)}` : `${p.sessions_included} session${p.sessions_included === 1 ? "" : "s"} · one payment`}</span><span>{n > 1 ? `${money(p.price_cents*n,p.currency)} total` : `${money(p.price_cents / p.sessions_included,p.currency)}/session`}</span></div>
                </button>;
              })}
              <Button type="button" variant={custom ? "default" : "outline"} className="w-full" onClick={() => setProductId("custom")}>Custom quantity / rate</Button>
              {custom && <div className="grid grid-cols-2 gap-3"><div><Label htmlFor="custom-pack-count">Sessions</Label><Input id="custom-pack-count" type="number" min={1} max={200} value={customSessions} onChange={e => setCustomSessions(e.target.value)} /></div><div><Label htmlFor="custom-pack-rate">CAD per session</Label><Input id="custom-pack-rate" type="number" min={0.5} step=".01" value={rate} onChange={e => setRate(e.target.value)} /></div></div>}
              <Help label="How packages work">{channel === "stripe" ? "Paid-in-full packages activate after Stripe confirms payment. Fixed installment packages release sessions as payments are received and are set to end after the agreed number of charges. Custom packages use a one-time checkout." : "Cash and e-transfer do not charge the client. Record money actually received using Billing. Session credits are released as payments are recorded."}</Help>
            </div>
            <div className="rounded-lg border bg-muted/20 p-3 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-muted-foreground"><span>Package total</span><span>Before tax</span></div>
              <div className="flex items-baseline justify-between gap-2"><strong className="text-xl tabular-nums">{valid ? money(total,currency) : "—"}</strong><span className="text-sm">{valid ? `${sessions} sessions · ${money(total/sessions,currency)}/session` : ""}</span></div>
              {count > 1 && selected && <p className="text-sm text-muted-foreground">{count} automatic payments of {money(selected.price_cents,currency)} · {cadence(selected)}</p>}
            </div>
            <Help label="Advanced options"><div className="space-y-3"><div><Label htmlFor="pack-expiry">Expiry date (optional)</Label><Input id="pack-expiry" type="date" value={expiry} onChange={e=>setExpiry(e.target.value)} /></div><div><Label htmlFor="pack-note">Internal notes (optional)</Label><Textarea id="pack-note" rows={2} value={note} onChange={e=>setNote(e.target.value)} placeholder="Agreed arrangements or payment reference" /></div></div></Help>
          </fieldset>
          {error && <p role="alert" className="text-sm text-destructive">{sale ? "Sale saved. Retry the payment link or open Billing. " : ""}{error}</p>}
          <DialogFooter className="gap-2">
            <Button variant="outline" disabled={busy} onClick={close}>{sale ? "Close" : "Cancel"}</Button>
            {channel === "stripe" ? <Button disabled={busy || (!valid && !sale)} onClick={() => submit()}>{busy ? "Preparing checkout…" : sale ? "Retry payment link" : "Send Stripe payment request"}</Button> : <><Button variant="outline" disabled={busy || !valid} onClick={() => submit(false)}>Save unpaid</Button><Button disabled={busy || !valid} onClick={() => submit(true)}>{busy ? "Saving…" : "Record payment"}</Button></>}
          </DialogFooter>
        </div>}
      </DialogContent>
    </Dialog>
    {recording && channel !== "stripe" && <RecordPaymentDialog open={true} sale={{ id: recording.purchaseId, client_id: clientId, offer_name: recording.name, currency: recording.currency }} money={{ next: null, leftCents: recording.totalCents, kind: "one_time", priceCents: recording.totalCents, currency: recording.currency, rate: null }} initialMethod={channel} requireActualAmount description={`${recording.name} · enter only money actually received`} onOpenChange={v => { if (!v) { setRecording(null); invalidate(); } }} onDone={invalidate} />}
  </>;
}
