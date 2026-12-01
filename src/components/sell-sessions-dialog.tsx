import { useEffect, useId, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { sellSessionPack } from "@/lib/pt-pack.functions";
import { ChevronDown, Info, Ticket } from "lucide-react";

/** Small, keyboard-accessible explanations that stay collapsed until needed. */
function FieldInfo({ label, children }: { label: string; children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return <div className="my-1">
    <button type="button" aria-expanded={expanded} aria-controls={id} aria-label={`More information: ${label}`} onClick={() => setExpanded(v => !v)} className="inline-flex min-h-7 items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
      <Info className="h-3.5 w-3.5" aria-hidden="true" /><span>{expanded ? "Hide explanation" : label}</span><ChevronDown className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden="true" />
    </button>
    <div id={id} hidden={!expanded} className="mt-1 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">{children}</div>
  </div>;
}

const DEFAULT_SESSION_RATE = 40;
const DEFAULT_SESSIONS = 16;
type Props = {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  clientId: string;
};

/**
 * Sell a Personal Training session pack to a client.
 * Creates a purchase record; sessions are granted automatically when
 * the pack is paid in full (manual or via Stripe webhook reconciliation).
 */
export function SellSessionsDialog({ open, onOpenChange, clientId }: Props) {
  const qc = useQueryClient();
  const [mode, setMode] = useState<"package" | "custom">("package");
  const [packageId, setPackageId] = useState<string>("");
  const [name, setName] = useState("Personal Training");
  const [sessions, setSessions] = useState<number>(DEFAULT_SESSIONS);
  const [price, setPrice] = useState<string>(String(DEFAULT_SESSION_RATE * DEFAULT_SESSIONS));
  const [autoPrice, setAutoPrice] = useState(true);
  const [amountPaid, setAmountPaid] = useState<string>("");
  const [paymentMode, setPaymentMode] = useState<"paid" | "partial" | "pending">("pending");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [currency, setCurrency] = useState("CAD");
  const [expiry, setExpiry] = useState<string>("");
  const [note, setNote] = useState("");
  const [showValue, setShowValue] = useState(true);
  const [saving, setSaving] = useState(false);

  const { data: packages = [] } = useQuery<any[]>({
    queryKey: ["session-credit-packages", "active"],
    enabled: open,
    queryFn: async () => {
      const { data } = await supabase
        .from("session_credit_packages")
        .select("id, name, session_count, unit_price_minor, total_price_minor, currency")
        .eq("active", true)
        .order("sort_order", { ascending: true });
      return data ?? [];
    },
  });

  useEffect(() => {
    if (!open) return;
    setMode("package");
    setPackageId("");
    setName("Personal Training");
    setSessions(DEFAULT_SESSIONS);
    setPrice(String(DEFAULT_SESSION_RATE * DEFAULT_SESSIONS));
    setAutoPrice(true);
    setAmountPaid("");
    setPaymentMode("pending");
    setPaymentMethod("");
    setCurrency("CAD");
    setExpiry("");
    setNote("");
    setShowValue(true);
  }, [open]);

  const pickPackage = (id: string) => {
    setPackageId(id);
    const pkg = packages.find((p) => p.id === id);
    if (!pkg) return;
    setName(pkg.name);
    setSessions(pkg.session_count);
    setPrice(((pkg.total_price_minor ?? 0) / 100).toString());
    setCurrency(pkg.currency ?? "CAD");
    setAutoPrice(false);
  };

  const priceNum = Number(price) || 0;
  const paidNum = paymentMode === "paid" ? priceNum : paymentMode === "partial" ? Number(amountPaid) || 0 : 0;
  const perSession = sessions > 0 && priceNum > 0 ? priceNum / sessions : 0;
  const money = (value: number) => value.toLocaleString("en-CA", { style: "currency", currency });
  const partialInvalid = paymentMode === "partial" && (!Number.isFinite(Number(amountPaid)) || paidNum <= 0 || paidNum >= priceNum);
  const valueGap = Math.max(priceNum - paidNum, 0);

  const save = async () => {
    if (!name.trim()) return toast.error("Package name is required");
    if (!Number.isInteger(sessions) || sessions < 1 || sessions > 200) return toast.error("Enter 1–200 sessions");
    if (!price.trim() || !Number.isFinite(Number(price)) || priceNum < 0) return toast.error("Enter a valid package value");
    if (paymentMode !== "paid" && priceNum === 0) return toast.error("For a free pack, select Paid in full.");
    if (partialInvalid) return toast.error("Partial payment must be greater than zero and less than the package value.");
    if (paidNum > priceNum) return toast.error("Amount paid cannot exceed the package value");
    setSaving(true);
    try {
      await sellSessionPack({
        data: {
          clientId,
          packageName: name.trim(),
          sessionCount: sessions,
          totalPriceMinor: Math.round(priceNum * 100),
          currency,
          paymentMode,
          amountPaidMinor: Math.round(paidNum * 100),
          paymentMethod: paymentMethod.trim() || null,
          expiryDate: expiry || null,
          note: note.trim() || null,
          showValueToClient: showValue,
        },
      });
      toast.success(
        paymentMode === "paid"
          ? "Session pack added — sessions active"
          : paymentMode === "partial"
            ? `Session pack added — ${currency} ${valueGap.toFixed(2)} still due`
            : "Session pack added — pending payment",
      );
      qc.invalidateQueries({ queryKey: ["pt-balance", clientId] });
      qc.invalidateQueries({ queryKey: ["pt-pack-purchases", clientId] });
      qc.invalidateQueries({ queryKey: ["client-session-credits", clientId] });
      qc.invalidateQueries({ queryKey: ["client-purchases", clientId] });
      qc.invalidateQueries({ queryKey: ["coaching-product-assignments"] });
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to add session pack");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Ticket className="h-4 w-4 text-primary" /> Sell Sessions</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <FieldInfo label="How does this work?">This records a session package and money already received. It does not charge a client, send a checkout link or start automatic payments. To collect payment through Stripe, use the product selling or payment request flow.</FieldInfo>
          {packages.length > 0 && (
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant={mode === "package" ? "default" : "outline"} onClick={() => setMode("package")}>
                Pick a package
              </Button>
              <Button type="button" variant={mode === "custom" ? "default" : "outline"} onClick={() => setMode("custom")}>
                Custom pack
              </Button>
            </div>
          )}

          {mode === "package" && packages.length > 0 && (
            <div>
              <Label>Package</Label>
              <FieldInfo label="Saved packages">Pick an existing preset to fill in the name, number of sessions and price. You can adjust the details before saving.</FieldInfo>
              <Select value={packageId} onValueChange={pickPackage}>
                <SelectTrigger><SelectValue placeholder="Select a session package" /></SelectTrigger>
                <SelectContent>
                  {packages.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name} · {p.session_count} sessions · {p.currency} {((p.total_price_minor ?? 0) / 100).toLocaleString()}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div>
            <Label>Package name</Label>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Personal Training · 16 sessions" />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Sessions</Label>
              <Input
                type="number" min={1} max={200} value={sessions}
                onChange={(e) => { const count = Math.min(200, Math.max(1, parseInt(e.target.value || "1", 10) || 1)); setSessions(count); if (autoPrice && currency === "CAD") setPrice(String(count * DEFAULT_SESSION_RATE)); }}
              />
            </div>
            <div>
              <Label>Currency</Label>
              <Select value={currency} onValueChange={value => { setCurrency(value); if (value !== "CAD") { setAutoPrice(false); setPrice(""); } }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="CAD">CAD</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>Total package value ({currency}) <span className="ml-1 text-xs font-normal text-muted-foreground">Before tax</span></Label>
              <FieldInfo label="What is package value?">The full agreed price of every session, excluding tax. For example, 16 sessions at CAD $40 each = CAD $640, even if the client has only paid part of it.</FieldInfo>
              <Input
                type="number" min={0} step="0.01" value={price} placeholder="640"
                onChange={(e) => { setPrice(e.target.value); setAutoPrice(false); }}
              />
              {currency === "CAD" && !autoPrice && <button type="button" className="mt-1 text-xs font-medium text-primary" onClick={() => { setAutoPrice(true); setPrice(String(sessions * DEFAULT_SESSION_RATE)); }}>Use $40/session</button>}
            </div>
            <div>
              <Label>Amount already paid ({currency}) <span className="ml-1 text-xs font-normal text-muted-foreground">Before tax</span></Label>
              <FieldInfo label="What has been paid?">Only enter money already received toward this package, before tax. Do not enter the next payment you want to collect. Paid in full matches the package value; Pending is always zero.</FieldInfo>
              <Input
                type="number" min={0} step="0.01" value={paymentMode === "paid" ? price : paymentMode === "pending" ? "0" : amountPaid}
                placeholder="0"
                disabled={paymentMode !== "partial"}
                onChange={(e) => setAmountPaid(e.target.value)}
              />
            </div>
          </div>

          <div>
            <Label>Payment status</Label>
            <FieldInfo label="Which status should I choose?"><strong>Paid in full:</strong> all money received; all sessions activate immediately.<br/><strong>Partial:</strong> some money received; enter only the amount received.<br/><strong>Pending:</strong> no payment received yet. Partial and pending packs activate when fully paid. These options record payments, not automatic installments.</FieldInfo>
            <div className="grid grid-cols-3 gap-2">
              <Button type="button" variant={paymentMode === "paid" ? "default" : "outline"} onClick={() => setPaymentMode("paid")}>
                Paid in full
              </Button>
              <Button type="button" variant={paymentMode === "partial" ? "default" : "outline"} onClick={() => { setPaymentMode("partial"); if (!amountPaid) setAmountPaid(""); }}>
                Partial
              </Button>
              <Button type="button" variant={paymentMode === "pending" ? "default" : "outline"} onClick={() => setPaymentMode("pending")}>
                Pending
              </Button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {paymentMode === "paid"
                ? "All sessions activate immediately. Only select this if the full amount has been received."
                : "Sessions activate when the pack is paid in full."}
            </p>
          </div>

          <div className="rounded-md border border-border bg-muted/20 px-3 py-3 text-sm space-y-2">
            <div className="flex justify-between gap-2"><span>{sessions} session{sessions === 1 ? "" : "s"} · {money(perSession)}/session</span><span className="text-xs text-muted-foreground">Before tax</span></div>
            <div className="flex justify-between"><span>Total value</span><strong>{money(priceNum)}</strong></div>
            <div className="flex justify-between text-muted-foreground"><span>Already paid</span><span>{money(paidNum)}</span></div>
            <div className="flex justify-between border-t pt-2"><span>Remaining balance</span><strong>{money(valueGap)}</strong></div>
            {partialInvalid && <p className="text-xs text-destructive">Enter an amount greater than zero and less than the total.</p>}
          </div>

          <div>
            <Label>Payment method / source (optional)</Label>
            <FieldInfo label="Payment source">Record how payment was received (cash, e-transfer, Stripe, etc.). This is a note for your records, not a payment instruction.</FieldInfo>
            <Input value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)} placeholder="Cash, e-transfer, Stripe…" />
          </div>

          <div>
            <Label>Expiry date (optional)</Label>
            <FieldInfo label="Expiry explained">Set the agreed date by which the package should be used. Leave blank if there is no agreed expiry.</FieldInfo>
            <Input type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          </div>

          <div>
            <Label>Admin notes (optional)</Label>
            <FieldInfo label="What should I note?">Record special arrangements, payment references or context for future admin review.</FieldInfo>
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </div>

          <div className="rounded-md border border-border bg-secondary/30 px-3 py-2">
            <div className="flex items-center justify-between"><Label className="text-xs">Show price to client</Label><Switch checked={showValue} onCheckedChange={setShowValue} /></div>
            <FieldInfo label="What can the client see?">Controls whether the package value is shown to the client. It does not change the amount owed or the number of sessions.</FieldInfo>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={saving || partialInvalid || !price.trim() || priceNum < 0 || (paymentMode !== "paid" && priceNum === 0)} className="bg-primary font-semibold">
            {saving ? "Adding…" : "Add Session Pack"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}