/**
 * QuickSellSheet — quick client-specific checkout creator from the client card.
 *
 * Opens a bottom sheet showing active coaching products that can be sold either
 * through an existing generic Payment Link or a Stripe Price-backed checkout.
 * Client-specific links are tied to purchase_records and reuse open unpaid
 * intents so retrying Quick Sell does not create duplicate sales.
 */

import { PlusTax } from "@/components/billing/plus-tax";
import { useRef, useState } from "react";
import { ErrorState, OfflineState, ListSkeleton, useQueryView } from "@/components/loading";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { autoSendPaymentRequestMessage } from "@/lib/sms-links.functions";
import { autoMessageClientAboutPurchase } from "@/lib/payment-request-message";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import {
  Copy, ExternalLink, Search, CheckCircle2, Loader2, CreditCard,
  ShoppingCart, ArrowRight,
} from "lucide-react";
import { toast } from "sonner";
import { listCoachingProducts } from "@/lib/coaching-products.functions";
import { listDiscountCodesFn } from "@/lib/discount-codes.functions";
import { FIRST50_CODE } from "@/lib/first50-policy";
import { createCheckoutSessionForAssignment } from "@/lib/stripe-checkout.functions";
import { createPaymentShareLink } from "@/lib/payment-share.functions";
import { getShareablePaymentUrl } from "@/components/payments/copy-payment-link-button";
import { findReusablePurchaseIntent } from "@/lib/purchase-idempotency";
import { supabase } from "@/integrations/supabase/client";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId: string;
  clientName: string | null;
}

function formatPrice(cents: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-CA", {
      style: "currency",
      currency: currency.toUpperCase(),
      minimumFractionDigits: 0,
      maximumFractionDigits: 2,
    }).format(cents / 100);
  } catch {
    return `${currency.toUpperCase()} ${(cents / 100).toFixed(2)}`;
  }
}

export function QuickSellSheet({ open, onOpenChange, clientId, clientName }: Props) {
  const listFn = useServerFn(listCoachingProducts);
  const listDiscountsFn = useServerFn(listDiscountCodesFn);
  const checkoutFn = useServerFn(createCheckoutSessionForAssignment);
  const shareFn = useServerFn(createPaymentShareLink);
  const autoMessageFn = useServerFn(autoSendPaymentRequestMessage);
  const qc = useQueryClient();

  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [sendingCheckout, setSendingCheckout] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [selectedDiscountId, setSelectedDiscountId] = useState<string | null>(null);

  const productsQ = useQuery({
    queryKey: ["coaching-products"],
    queryFn: () => listFn(),
    staleTime: 5 * 60_000,
  });
  const { data } = productsQ;
  const productsView = useQueryView(productsQ);
  // A link being made, held in a ref so a second tap before the re-render does nothing.
  const sendingRef = useRef(false);
  const { data: discountData } = useQuery({
    queryKey: ["quick-sell-active-discounts"],
    enabled: open,
    queryFn: () => listDiscountsFn({ data: { category: "promotion", status: "active", size: 100 } }),
    staleTime: 60_000,
  });

  const products = ((data?.items ?? []) as any[])
    .filter((p) => p.status === "Active" && p.active && !p.archived && !p.is_one_off && (p.payment_link_url || p.stripe_price_id))
    .filter((p) => {
      if (!search.trim()) return true;
      const q = search.toLowerCase();
      return (
        p.name.toLowerCase().includes(q) ||
        (p.description ?? "").toLowerCase().includes(q) ||
        (p.product_type ?? "").toLowerCase().includes(q)
      );
    });

  // Group by product type
  const grouped = products.reduce((acc: Record<string, any[]>, p) => {
    const key = p.product_type ?? "Other";
    if (!acc[key]) acc[key] = [];
    acc[key].push(p);
    return acc;
  }, {});

  const first50ForProduct = (productId: string) =>
    ((discountData?.rows ?? []) as any[]).find(
      (discount) =>
        String(discount.public_code ?? "").toUpperCase() === FIRST50_CODE &&
        !discount.applies_to_all_products &&
        (discount.eligible_product_ids ?? []).includes(productId),
    ) ?? null;

  const copyLink = async (url: string, productId: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(productId);
      toast.success("Payment link copied — paste into text, DM, or email.");
      setTimeout(() => setCopiedId(null), 2000);
    } catch {
      toast.error("Could not copy. Long-press the link to copy manually.");
    }
  };

  const sendCheckout = async (product: any, discountCodeId: string | null) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSendingCheckout(product.id);
    try {
      // A payment REQUEST is not a SALE: reuse an open, unpaid intent for the
      // same client + product instead of inserting a duplicate sale row.
      const { data: existingRows, error: existingError } = await supabase
        .from("purchase_records")
        .select("id, client_id, offer_id, payment_status, amount_paid, amount_paid_cents, stripe_subscription_id, stripe_payment_intent_id, stripe_checkout_session_id, created_at, archived_at")
        .eq("client_id", clientId)
        .eq("offer_id", product.id);
      // Couldn't see their sales: never guess "none" and add a second one.
      if (existingError) throw new Error(existingError.message);
      const reusable = findReusablePurchaseIntent(
        ((existingRows ?? []) as any[]).filter((r) => !r.archived_at),
        { clientId, offerId: product.id },
      );
      let purchase: { id: string } | null = reusable ? { id: reusable.id } : null;
      if (!purchase) {
        const count = Number(String(product.payment_structure ?? "").match(/(\d+)\s+payments?\b/i)?.[1] ?? 0);
        const unit = Number(product.price_cents) / 100;
        const { data: inserted, error: pErr } = await supabase
          .from("purchase_records")
          .insert({
            client_id: clientId,
            offer_id: product.id,
            offer_name: product.name,
            payment_structure: product.payment_structure ?? null,
            full_payable_amount: unit * Math.max(count, 1),
            number_of_payments: count > 1 ? count : null,
            installment_amount: count > 1 ? unit : null,
            payment_frequency: product.payment_structure ?? null,
            is_recurring: product.mode === "subscription",
            is_fixed_term_commitment: count > 1,
            sessions_purchased: product.sessions_included ?? 0,
            package_tracking_enabled: Number(product.sessions_included ?? 0) > 0,
            session_fulfillment: product.session_fulfillment ?? "first_payment",
            session_length_minutes: product.session_length_minutes ?? null,
            currency: product.currency?.toUpperCase() ?? "CAD",
            stripe_price_id: product.stripe_price_id ?? null,
            stripe_product_id: product.stripe_product_id ?? null,
            payment_status: "Pending",
            service_status: "Pending",
            last_payment_update_source: "admin_quick_sell",
            last_payment_update_at: new Date().toISOString(),
          })
          .select("id")
          .single();
        if (pErr) throw new Error(pErr.message);
        purchase = inserted;
      }

      // Resolve/reuse the same unpaid purchase first. Only create a new Stripe
      // Checkout Session if the existing one is missing or expired, then return
      // the stable short JF Effect share link.
      const { url: shareUrl } = await getShareablePaymentUrl(
        shareFn as any,
        checkoutFn as any,
        purchase!.id,
        discountCodeId,
      );
      const res = { url: shareUrl };
      // Auto-message the client in chat from whoever is selling.
      const chat = await autoMessageClientAboutPurchase(autoMessageFn as any, purchase!.id);

      qc.invalidateQueries({ queryKey: ["coaching-products"] });
      qc.invalidateQueries({ queryKey: ["coaching-product-assignments"] });
      qc.invalidateQueries({ queryKey: ["client-purchases", clientId] });

      try { await navigator.clipboard.writeText(res.url); } catch {}

      toast.success(
        `Checkout link created for ${clientName ?? "client"} — copied to clipboard`,
        {
          description: chat.sent
            ? "Payment request also sent in their messages."
            : chat.reason === "already_sent"
              ? "Their payment request is already in their messages."
              : "Send this link to the client to complete payment.",
          action: {
            label: "Open",
            onClick: () => window.open(res.url, "_blank", "noopener,noreferrer"),
          },
        }
      );
    } catch (e: any) {
      toast.error(e?.message ?? "Could not create checkout link");
    } finally {
      sendingRef.current = false;
      setSendingCheckout(null);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full max-w-lg overflow-y-auto">
        <SheetHeader className="pb-4">
          <SheetTitle className="flex items-center gap-2">
            <ShoppingCart className="h-5 w-5 text-primary" />
            Quick Sell
          </SheetTitle>
          <SheetDescription>
            Send a payment link to{" "}
            <span className="font-semibold text-foreground">{clientName ?? "client"}</span>.
            Pick a product below.
          </SheetDescription>
        </SheetHeader>

        {/* Search */}
        <div className="relative mb-4">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="Search products…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
        </div>

        {productsView.kind === "loading" ? (
          <ListSkeleton rows={4} avatar={false} label="Loading products" />
        ) : productsView.kind === "offline" ? (
          <OfflineState what="your products" />
        ) : productsView.kind === "error" ? (
          <ErrorState error={productsQ.error} what="your products" onRetry={() => productsQ.refetch()} retrying={productsQ.isFetching} />
        ) : products.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border p-8 text-center text-sm text-muted-foreground">
            {search ? "No products match your search." : "No active products are available for checkout. Add products in Admin → Sales → Products & Payments."}
          </div>
        ) : (
          <div className="space-y-5">
            {Object.entries(grouped).map(([type, items]) => (
              <div key={type} className="space-y-2">
                <div className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  {type}
                </div>
                <div className="space-y-2">
                  {(items as any[]).map((p) => {
                    const isSelected = selectedId === p.id;
                    const isSending = sendingCheckout === p.id;
                    const isCopied = copiedId === p.id;

                    return (
                      <Card
                        key={p.id}
                        className={[
                          "cursor-pointer p-3 transition-all",
                          isSelected ? "border-primary bg-primary/5" : "hover:border-primary/30",
                        ].join(" ")}
                        onClick={() => {
                          setSelectedId(isSelected ? null : p.id);
                          setSelectedDiscountId(null);
                        }}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-semibold">{p.name}</span>
                              {isSelected && <CheckCircle2 className="h-4 w-4 shrink-0 text-primary" />}
                            </div>
                            <div className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                              <span className="font-bold text-foreground">
                                {formatPrice(p.price_cents, p.currency ?? "cad")}
                                <PlusTax className="text-xs" />
                              </span>
                              {p.payment_structure && (
                                <span>· {p.payment_structure}</span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Actions when selected */}
                        {isSelected && (
                          <div className="mt-3 flex flex-col gap-2 border-t border-border pt-3">
                            {/* Generic Payment Link actions only exist when the product actually has one. */}
                            {p.payment_link_url && (
                              <>
                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="w-full justify-start"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    copyLink(p.payment_link_url, p.id);
                                  }}
                                >
                                  {isCopied ? (
                                    <CheckCircle2 className="mr-2 h-4 w-4 text-emerald-500" />
                                  ) : (
                                    <Copy className="mr-2 h-4 w-4" />
                                  )}
                                  {isCopied ? "Copied!" : "Copy Payment Link"}
                                </Button>

                                <Button
                                  size="sm"
                                  variant="outline"
                                  className="w-full justify-start"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    window.open(p.payment_link_url, "_blank", "noopener,noreferrer");
                                  }}
                                >
                                  <ExternalLink className="mr-2 h-4 w-4" />
                                  Open Checkout Page
                                </Button>
                              </>
                            )}

                            {/* FIRST50 remains optional and is never price-calculated in the browser. */}
                            {first50ForProduct(p.id) && (
                              <label onClick={(event) => event.stopPropagation()} className="flex cursor-pointer items-start gap-2 rounded-md border border-primary/20 bg-primary/5 px-3 py-2 text-xs">
                                <input
                                  type="checkbox"
                                  checked={selectedDiscountId === first50ForProduct(p.id).id}
                                  onChange={(event) => setSelectedDiscountId(event.target.checked ? first50ForProduct(p.id).id : null)}
                                />
                                <span>
                                  <span className="font-semibold">Apply {FIRST50_CODE}</span> — CAD $50 off the first eligible monthly payment only.
                                  <span className="block text-muted-foreground">The server verifies product, CAD $180/month, Stripe sync, and no stacking before checkout.</span>
                                </span>
                              </label>
                            )}

                            {/* Client-specific checkout only needs a valid Stripe Price ID. */}
                            {p.stripe_price_id && (
                              <Button
                                size="sm"
                                className="w-full justify-start"
                                disabled={isSending || !!sendingCheckout}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  sendCheckout(p, selectedDiscountId === first50ForProduct(p.id)?.id ? selectedDiscountId : null);
                                }}
                              >
                                {isSending ? (
                                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                ) : (
                                  <CreditCard className="mr-2 h-4 w-4" />
                                )}
                                {isSending ? "Creating…" : `Create Link for ${clientName?.split(" ")[0] ?? "Client"}`}
                              </Button>
                            )}

                            <p className="text-[11px] text-muted-foreground">
                              {p.payment_link_url && (
                                <>
                                  <strong>Copy Payment Link</strong> — generic link anyone can use.<br />
                                </>
                              )}
                              {p.stripe_price_id && (
                                <>
                                  <strong>Create Link for {clientName?.split(" ")[0] ?? "Client"}</strong> — client-specific link tied to their account.
                                </>
                              )}
                            </p>
                          </div>
                        )}
                      </Card>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Footer */}
        <div className="mt-6 border-t border-border pt-4">
          <Button
            variant="outline"
            className="w-full"
            onClick={() => {
              onOpenChange(false);
              window.location.href = "/admin/sales?tab=products-payments";
            }}
          >
            <ArrowRight className="mr-2 h-4 w-4" />
            Manage All Products
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
