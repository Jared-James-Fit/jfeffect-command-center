import { useNavigate } from "@tanstack/react-router";
import { ErrorState, ListSkeleton, OfflineState, SlowNote, useQueryView } from "@/components/loading";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useMemo, useState, useRef, Suspense } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DoubleConfirmDeleteDialog } from "@/components/double-confirm-delete-dialog";
import { AssignOfferDialog } from "@/components/assign-offer-dialog";
import { OfferDetailDialog } from "@/components/offer-detail-dialog";
import { toast } from "sonner";
import { runJob } from "@/lib/progress-jobs";
import { Copy, ExternalLink, Loader2, Plus, Trash2, ImagePlus, Pencil, Archive, ArchiveRestore, FileSignature, AlertTriangle, CheckCircle2, Search, X, ListChecks, Eye, CreditCard, Link2, Share2, MoreHorizontal } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";
import {
  listCoachingProducts,
  listCoachingProductAssignments,
  createCoachingProduct,
  updateCoachingProduct,
  duplicateCoachingProduct,
  deleteCoachingProduct,
  generatePaymentLinkForProduct,
  activateStandardPtProducts,
} from "@/lib/coaching-products.functions";
import { createPreviewCheckoutSession } from "@/lib/stripe-checkout.functions";
import { ProductAccessGrantDialog } from "@/components/product-access-grant-dialog";
import { Lock as LockIcon } from "lucide-react";
import { BILLING_FREQUENCY_OPTIONS, toStripeRecurring, type BillingFrequency } from "@/lib/billing-frequency";
import { PlusTax } from "@/components/billing/plus-tax";

const NewProductModal = lazyWithRetry(() => import("@/components/products/new-product-modal"));

export function PaymentLinksRedirect() {
  const navigate = useNavigate();
  useEffect(() => {
    navigate({ to: "/admin/sales", search: { tab: "products-payments", sub: "products" } as any, replace: true });
  }, [navigate]);
  return null;
}

const PRODUCT_TYPES = [
  // Simplified service categories (delivery method is a separate filter)
  "Coaching", "Personal Training", "Training Programs",
  "Nutrition", "Consultations", "Digital Products", "Add-Ons", "Custom",
];
const DELIVERY_METHODS = [
  "Online", "In Person", "Hybrid",
];
const PAYMENT_STRUCTURES = [
  "One-time payment", "Weekly subscription", "Biweekly subscription",
  "Monthly subscription", "Annual subscription",
  "Installment plan", "Deposit + remaining balance", "Custom",
];
const TERM_UNITS = ["Days", "Weeks", "Months", "Years", "Session package", "One-time", "Ongoing", "Custom"];
const STATUSES = ["Active", "Draft", "Archived"] as const;

type Product = {
  id: string;
  offer_id?: string | null;
  is_one_off?: boolean;
  stripe_price_id?: string | null;
  name: string;
  description: string | null;
  details: string | null;
  price_cents: number;
  currency: string;
  image_url: string | null;
  image_signed_url: string | null;
  payment_link_url: string | null;
  stripe_product_id: string | null;
  active: boolean;
  status: string;
  product_type: string | null;
  payment_structure: string | null;
  term_length: number | null;
  term_unit: string | null;
  included_features: string[] | null;
  agreement_required: boolean;
  agreement_template_id: string | null;
  agreement_before_service: boolean;
  notes: string | null;
  created_at: string;
};

function formatPrice(cents: number, currency: string) {
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: currency.toUpperCase() })
      .format(cents / 100);
  } catch {
    return `${currency.toUpperCase()} ${(cents / 100).toFixed(2)}`;
  }
}

function termLabel(p: Product) {
  if (p.term_length && p.term_unit) return `${p.term_length} ${p.term_unit}`;
  if (p.term_unit) return p.term_unit;
  return null;
}

function productToOfferLike(p: Product) {
  // Shape for AssignOfferDialog + snapshotOfferForPurchase
  const count = Number(p.payment_structure?.match(/(?:[—–-]\s*)?(\d+)\s+payments?\b/i)?.[1] ?? 0);
  const recurring = (p as any).mode === "subscription";
  return {
    id: p.id,
    name: p.name,
    offer_type: p.product_type ?? "Custom Offer",
    short_description: p.description,
    description: p.details,
    currency: p.currency.toUpperCase(),
    price: p.price_cents / 100,
    full_payable_amount: p.price_cents / 100 * Math.max(count, 1),
    number_of_payments: count > 1 ? count : null,
    installment_amount: count > 1 ? p.price_cents / 100 : null,
    is_fixed_term_commitment: count > 1,
    is_recurring: recurring,
    sessions_included: (p as any).sessions_included ?? 0,
    session_fulfillment: (p as any).session_fulfillment ?? "first_payment",
    session_length_minutes: (p as any).session_length_minutes ?? null,
    service_start_mode: (p as any).service_start_mode ?? "immediate",
    service_start_date: (p as any).service_start_date ?? null,
    payment_structure: p.payment_structure,
    payment_frequency: p.payment_structure,
    term_duration: p.term_length,
    term_duration_unit: p.term_unit,
    included_features: p.included_features ?? [],
    excluded_features: [],
    stripe_payment_link: p.payment_link_url,
    stripe_price_id: (p as any).stripe_price_id ?? null,
    stripe_product_id: p.stripe_product_id ?? null,
    mode: (p as any).mode ?? null,
    requires_agreement: !!p.agreement_required,
    agreement_before_service: !!p.agreement_before_service,
    default_agreement_template_id: p.agreement_template_id,
    version: 1,
  };
}

type FormState = {
  name: string;
  productType: string;
  description: string;
  details: string;
  priceText: string;
  currency: string;
  paymentStructure: string;
  termLength: string;
  termUnit: string;
  includedFeaturesText: string;
  status: "Active" | "Draft" | "Archived";
  notes: string;
  imageFile: File | null;
  imagePreview: string | null;
  stripePriceId: string;
  checkoutMode: "payment" | "subscription" | "";
  generateStripeProduct: boolean;
  billingInterval: BillingFrequency | "";
  accessLevel: string;
};

function emptyForm(): FormState {
  return {
    name: "", productType: "Online Coaching", description: "", details: "",
    priceText: "", currency: "CAD", paymentStructure: "One-time payment",
    termLength: "", termUnit: "Months",
    includedFeaturesText: "", status: "Active", notes: "",
    imageFile: null, imagePreview: null,
    stripePriceId: "", checkoutMode: "",
    generateStripeProduct: true, billingInterval: "", accessLevel: "",
  };
}

function productToForm(p: Product): FormState {
  return {
    name: p.name ?? "",
    productType: p.product_type ?? "Online Coaching",
    description: p.description ?? "",
    details: p.details ?? "",
    priceText: (p.price_cents / 100).toString(),
    currency: (p.currency ?? "cad").toUpperCase(),
    paymentStructure: p.payment_structure ?? "One-time payment",
    termLength: p.term_length ? String(p.term_length) : "",
    termUnit: p.term_unit ?? "Months",
    includedFeaturesText: (p.included_features ?? []).join("\n"),
    status: (STATUSES.includes((p.status as any)) ? (p.status as any) : "Active") as FormState["status"],
    notes: p.notes ?? "",
    imageFile: null,
    imagePreview: p.image_signed_url ?? null,
    stripePriceId: (p as any).stripe_price_id ?? "",
    checkoutMode: ((p as any).mode === "subscription" || (p as any).mode === "payment" ? (p as any).mode : "") as "payment" | "subscription" | "",
    generateStripeProduct: false,
    billingInterval: "",
    accessLevel: "",
  };
}

export function PaymentLinksPage({ embedded = false }: { embedded?: boolean } = {}) {
  const qc = useQueryClient();
  const listFn = useServerFn(listCoachingProducts);
  const assignmentsFn = useServerFn(listCoachingProductAssignments);
  const createFn = useServerFn(createCoachingProduct);
  const updateFn = useServerFn(updateCoachingProduct);
  const duplicateFn = useServerFn(duplicateCoachingProduct);
  const deleteFn = useServerFn(deleteCoachingProduct);
  const previewCheckoutFn = useServerFn(createPreviewCheckoutSession);
  const generateLinkFn = useServerFn(generatePaymentLinkForProduct);
  const activatePtFn = useServerFn(activateStandardPtProducts);
  const [previewingCheckout, setPreviewingCheckout] = useState<string | null>(null);
  const [generatingLink, setGeneratingLink] = useState<string | null>(null);
  const [sharing, setSharing] = useState<Product | null>(null);
  const [newProductOpen, setNewProductOpen] = useState(false);
  // One idempotency key per in-flight "Generate payment link" attempt, keyed
  // by product id. A retried Generate for the same product reuses the same
  // Stripe Idempotency-Key so a timed-out first attempt does not spawn a
  // duplicate Stripe payment_link. Cleared only after confirmed success.
  const generateLinkIdemRef = useRef<Record<string, string>>({});
  const mintUuid = () =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  const handleGenerateLink = async (p: Product) => {
    if (!(p as any).stripe_price_id) {
      toast.error("Add a Stripe Price ID first.");
      setEditing({ open: true, product: p });
      return;
    }
    // Prevent rapid duplicate submits for the same product.
    if (generatingLink === p.id) return;
    setGeneratingLink(p.id);
    // Reuse the same key across retries for this product until we get a
    // confirmed success back from the server.
    if (!generateLinkIdemRef.current[p.id]) {
      generateLinkIdemRef.current[p.id] = mintUuid();
    }
    const idempotencyKey = generateLinkIdemRef.current[p.id];
    let linkUrl = "";
    try {
      await runJob<{ url: string }>(
        {
          title: "Creating Stripe checkout link",
          description: p.name,
          steps: ["Validate product", "Create Stripe checkout session", "Save purchase record", "Generate checkout link", "Finalize"],
          successToast: "Payment link ready — copied to clipboard",
        },
        async (job) => {
          job.completeStep(0);
          const res = await generateLinkFn({ data: { id: p.id, idempotencyKey } });
          linkUrl = res.url;
          job.completeStep(1); job.completeStep(2); job.completeStep(3);
          qc.invalidateQueries({ queryKey: ["coaching-products"] });
          try { await navigator.clipboard.writeText(res.url); } catch {}
          job.completeStep(4);
          return res;
        },
      );
      // Confirmed success — retire the key so a genuinely new "Generate"
      // click mints a fresh one.
      delete generateLinkIdemRef.current[p.id];
      // After success: attach success CTAs (Open / Copy) to the just-completed job.
      const { jobStore } = await import("@/lib/progress-jobs");
      const latest = jobStore.getSnapshot().find((j) => j.title === "Creating Stripe checkout link" && j.status === "success");
      if (latest && linkUrl) {
        jobStore.succeed(latest.id, {
          statusText: "Link ready",
          successAction: { label: "Open checkout link", onClick: () => window.open(linkUrl, "_blank", "noopener,noreferrer") },
        });
      }
    } catch {
      // runJob handled the toast. Keep the idempotency key alive so a retry
      // reuses it and Stripe returns the original link if the first attempt
      // actually reached them.
    } finally {
      setGeneratingLink(null);
    }
  };

  const copyLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Payment link copied — paste into text, DM, or email.");
    } catch {
      toast.error("Could not copy. Long-press the link to copy manually.");
    }
  };

  const handleStripePreview = async (p: Product) => {
    const r = readiness(p);
    if (!(p as any).stripe_price_id) {
      toast.error("Add a Stripe Price ID to this product before previewing checkout.");
      return;
    }
    setPreviewingCheckout(p.id);
    try {
      await runJob(
        {
          title: "Creating Stripe checkout preview",
          description: p.name,
          steps: ["Validate product", "Create Stripe checkout session", "Open preview"],
          successToast: "Stripe checkout preview opened",
        },
        async (job) => {
          job.completeStep(0);
          const res = await previewCheckoutFn({ data: { productId: p.id, origin: window.location.origin } });
          job.completeStep(1);
          window.open(res.url, "_blank", "noopener,noreferrer");
          job.completeStep(2);
        },
      );
    } catch {
      // runJob handled the toast
    } finally {
      setPreviewingCheckout(null);
    }
  };

  const productsQ = useQuery({
    queryKey: ["coaching-products"],
    queryFn: () => listFn(),
  });
  const { data } = productsQ;
  // Loading, offline and failed each said: a failed read is never "No products yet. Create your first product."
  const productsState = useQueryView(productsQ).kind;
  const isLoading = productsState === "loading";

  const [editing, setEditing] = useState<{ open: boolean; product: Product | null }>({ open: false, product: null });
  const [assigning, setAssigning] = useState<any | null>(null);
  const [previewing, setPreviewing] = useState<Product | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Product | null>(null);
  const [reactivate, setReactivate] = useState<Product | null>(null);
  const [grantFor, setGrantFor] = useState<Product | null>(null);
  const manageMode = true;
  const [viewClients, setViewClients] = useState<Product | null>(null);
  const [clientSearch, setClientSearch] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const assignmentsQ = useQuery({ queryKey: ["coaching-product-assignments"], queryFn: () => assignmentsFn(), staleTime: 0, refetchOnMount: "always" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteFn({ data: { id } }),
    onSuccess: () => {
      toast.success("Product removed.");
      setPendingDelete(null);
      qc.invalidateQueries({ queryKey: ["coaching-products"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to remove"),
  });

  const duplicateMutation = useMutation({
    mutationFn: (id: string) => duplicateFn({ data: { id } }),
    onSuccess: () => {
      toast.success("Duplicated");
      qc.invalidateQueries({ queryKey: ["coaching-products"] });
    },
    onError: (e: any) => toast.error(e?.message ?? "Failed to duplicate"),
  });

  const setStatusMutation = useMutation({
    mutationFn: (vars: { id: string; status: "Active" | "Draft" | "Archived" }) =>
      updateFn({ data: { id: vars.id, status: vars.status } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["coaching-products"] }),
    onError: (e: any) => toast.error(e?.message ?? "Failed to update"),
  });

  // Include client-specific sales in history, never as reusable offers.
  const items = (data?.items ?? []) as Product[];

  const ptSetupPending = items.some(p => p.status === "Draft" && ["1b4d0792-70f7-4a7f-86c3-f7009dfddbf9", "c0c88ad9-74b6-4b58-810d-245429f789df", "eecd0231-f3c8-4cf5-9dd8-2494f1e2c6e5", "f2ea0707-2ab3-4500-bcc3-ded01b403d8f"].includes(p.id));
  const setupPt = useMutation({
    mutationFn: () => activatePtFn(),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ["coaching-products"] });
      if (res.activated) toast.success(`${res.activated} personal training products activated`);
      if (res.errors.length) toast.error(res.errors.join(" · "));
    },
    onError: (e: any) => toast.error(e?.message ?? "Stripe setup failed"),
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"current" | "all" | "Active" | "Draft" | "Archived">("current");
    const [typeFilter, setTypeFilter] = useState<string>("all");
  const [deliveryFilter, setDeliveryFilter] = useState<string>("all");
  const [structureFilter, setStructureFilter] = useState<string>("all");
  const [assignmentFilter, setAssignmentFilter] = useState("all");
  const [sortBy, setSortBy] = useState("name");
  const assignmentRows = assignmentsQ.data?.rows ?? [];
  const assignmentsByProduct = useMemo(() => {
    const map = new Map<string, any[]>();
    for (const p of items) {
      map.set(p.id, assignmentRows.filter((r: any) => r.offer_id === p.id || (!!p.offer_id && r.offer_id === p.offer_id) || (!!p.stripe_price_id && r.stripe_price_id === p.stripe_price_id)));
    }
    return map;
  }, [items, assignmentRows]);
  const peopleFor = (p: Product) => {
    const grouped = new Map<string, any[]>();
    for (const row of assignmentsByProduct.get(p.id) ?? []) {
      if (!row.client_id) continue;
      const rows = grouped.get(row.client_id) ?? [];
      rows.push(row); grouped.set(row.client_id, rows);
    }
    return [...grouped.values()].map(rows => ({
      id: rows[0].client_id as string,
      name: rows[0].clients?.full_name ?? "Unknown client",
      email: rows[0].clients?.email ?? "",
      rows: [...rows].sort((a,b) => String(b.assigned_at ?? "").localeCompare(String(a.assigned_at ?? ""))),
      active: rows.some(r => !r.archived_at && !["voided", "refunded", "cancelled", "canceled"].includes(String(r.payment_status || "").toLowerCase()) && ["active", "ending soon"].includes(String(r.service_status || r.status || "").toLowerCase())),
    })).sort((a,b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
  };
  const canDelete = (p: Product) => assignmentsQ.isSuccess && !(assignmentsByProduct.get(p.id)?.length) && !p.stripe_product_id && !p.stripe_price_id && !p.payment_link_url && !(p as any).stripe_payment_link_id && !p.offer_id;

  // Map legacy product_type values to new simplified categories
  const normalizeProductType = (t: string | null): string => {
    if (!t) return "Custom";
    const lower = t.toLowerCase();
    if (lower.includes("personal training") || lower.includes("in-person training") || lower.includes("session package")) return "Personal Training";
    if (lower.includes("coaching") || lower.includes("powerlifting")) return "Coaching";
    if (lower.includes("program") || lower.includes("custom training")) return "Training Programs";
    if (lower.includes("nutrition")) return "Nutrition";
    if (lower.includes("consultation")) return "Consultations";
    if (lower.includes("digital")) return "Digital Products";
    if (lower.includes("add-on") || lower.includes("addon")) return "Add-Ons";
    return t;
  };

  // Map legacy payment_structure values to new simplified options
  const normalizePaymentStructure = (s: string | null): string => {
    if (!s) return "One-time payment";
    const lower = s.toLowerCase();
    if (lower.includes("paid in full") || lower.includes("one-time")) return "One-time payment";
    if (lower.includes("biweekly") || lower.includes("bi-weekly") || lower.includes("every 2 week")) return "Biweekly subscription";
    if (lower.includes("weekly")) return "Weekly subscription";
    if (lower.includes("annual") || lower.includes("year")) return "Annual subscription";
    if (lower.includes("monthly") || lower.includes("month")) return "Monthly subscription";
    if (lower.includes("payment plan") || lower.includes("installment")) return "Installment plan";
    if (lower.includes("deposit")) return "Deposit + remaining balance";
    return s;
  };

  // Infer delivery method from product_type
  const inferDelivery = (t: string | null): string => {
    if (!t) return "Online";
    const lower = t.toLowerCase();
    if (lower.includes("in-person") || lower.includes("in person")) return "In Person";
    if (lower.includes("hybrid")) return "Hybrid";
    return "Online";
  };

  const filteredItems = useMemo(() => {
    return items.filter((p) => {
      const s = (p.status ?? (p.active ? "Active" : "Draft"));
      const q = searchQuery.trim().toLowerCase();
      const matchesSearch = !q ||
        p.name.toLowerCase().includes(q) ||
        (p.description ?? "").toLowerCase().includes(q) ||
        (p.product_type ?? "").toLowerCase().includes(q) ||
        (p.payment_structure ?? "").toLowerCase().includes(q) || peopleFor(p).some(person => (person.name + " " + person.email).toLowerCase().includes(q));
      const hasClients = peopleFor(p).length > 0;
      const matchesStatus = statusFilter === "current" ? ((!p.is_one_off && s === "Active") || hasClients) : statusFilter === "all" || s === statusFilter;
      const matchesType = typeFilter === "all" || normalizeProductType(p.product_type) === typeFilter;
      const matchesDelivery = deliveryFilter === "all" || inferDelivery(p.product_type) === deliveryFilter;
      const matchesStructure = structureFilter === "all" || normalizePaymentStructure(p.payment_structure) === structureFilter;
      const count = peopleFor(p).length;
      const matchesAssignments = assignmentFilter === "all" || (assignmentsQ.isSuccess && (assignmentFilter === "assigned" ? count > 0 : count === 0));
      return matchesSearch && matchesStatus && matchesType && matchesDelivery && matchesStructure && matchesAssignments;
    }).sort((a,b) => sortBy === "assigned" ? peopleFor(b).length - peopleFor(a).length || a.name.localeCompare(b.name) : a.name.localeCompare(b.name) || a.price_cents - b.price_cents);
  }, [items, searchQuery, statusFilter, typeFilter, deliveryFilter, structureFilter, assignmentFilter, sortBy, assignmentsByProduct, assignmentsQ.isSuccess]);
  const visible = filteredItems;
  const hasFilters = searchQuery || statusFilter !== "current" || typeFilter !== "all" || deliveryFilter !== "all" || structureFilter !== "all" || assignmentFilter !== "all";

  const toggleSelected = (id: string) =>
    setSelected((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const allSelected = visible.length > 0 && visible.every((p) => selected.has(p.id));
  const toggleSelectAll = () => setSelected(prev => { const n = new Set(prev); for (const p of visible) allSelected ? n.delete(p.id) : n.add(p.id); return n; });
  const visibleSelected = visible.filter(p => selected.has(p.id));
  const exitManage = () => { setSelected(new Set()); };
  useEffect(() => { setSelected(new Set()); }, [searchQuery, statusFilter, typeFilter, deliveryFilter, structureFilter, assignmentFilter]);

  const bulkAction = async (action: "Archived" | "Draft" | "delete") => {
    if (bulkBusy) return;
    const targets = visibleSelected.filter(p => action !== "delete" || canDelete(p));
    if (!targets.length) return;
    setBulkBusy(true);
    const failed: string[] = [];
    let done = 0;
    try {
      for (const p of targets) {
        try {
          if (action === "delete") await deleteFn({ data: { id: p.id } });
          else await updateFn({ data: { id: p.id, status: action } });
          done++;
        } catch (error: any) { failed.push(p.name + ": " + (error?.message ?? "Failed")); }
      }
      if (done) toast.success(`${done} product${done === 1 ? "" : "s"} ${action === "delete" ? "deleted" : action === "Draft" ? "moved to draft" : "archived"}`);
      if (failed.length) toast.error(`${failed.length} failed: ${failed.join("; ")}`);
      exitManage();
    } finally {
      await qc.invalidateQueries({ queryKey: ["coaching-products"] });
      await qc.invalidateQueries({ queryKey: ["coaching-product-assignments"] });
      setBulkBusy(false);
    }
  };
  const bulkArchive = () => bulkAction("Archived");
  const bulkDelete = () => bulkAction("delete");

  function readiness(p: Product): { ready: boolean; missing: string[] } {
    const missing: string[] = [];
    if ((p.status ?? (p.active ? "Active" : "Draft")) !== "Active") missing.push("Not Active");
    if (!p.price_cents || p.price_cents <= 0) missing.push("Missing Price");
    if (!(p as any).stripe_price_id) missing.push("Missing Stripe Price ID");
    const mode = (p as any).mode;
    if (mode !== "payment" && mode !== "subscription") missing.push("Missing Checkout Mode");
    if (!p.name?.trim()) missing.push("Missing Name");
    return { ready: missing.length === 0, missing };
  }

  return (
    <>
      {!embedded && <PageHeader
        title="Products & Payments"
        subtitle="Create coaching products, connect Stripe checkout, assign products to clients, and track purchases."
        actions={
          <div className="flex gap-2">
            <Button className="bg-primary font-semibold" onClick={() => setNewProductOpen(true)}>
              <Plus className="mr-2 h-4 w-4" /> New product
            </Button>
          </div>
        }
      />}
      {embedded && (
        <div className="flex justify-end gap-2 px-4 pt-4 md:px-8">
          <Button className="bg-primary font-semibold" onClick={() => setNewProductOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> New product
          </Button>
        </div>
      )}
      <div className="p-4 md:p-8 space-y-6">
        {ptSetupPending && <Card className="p-3 flex flex-wrap items-center gap-3"><div className="flex-1 min-w-0"><div className="text-sm font-semibold">$40 personal training products</div><div className="text-xs text-muted-foreground">Connect Stripe and activate the single session and 16-session options. No client charges.</div></div><Button size="sm" disabled={setupPt.isPending} onClick={() => setupPt.mutate()}>{setupPt.isPending ? "Setting up…" : "Connect Stripe & activate"}</Button></Card>}
        {manageMode && (
          <Card className="border-primary/30 bg-primary/5 p-3 flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Checkbox aria-label="Select all visible products" checked={allSelected ? true : visibleSelected.length > 0 ? "indeterminate" : false} onCheckedChange={toggleSelectAll} disabled={bulkBusy || !visible.length} />
              <span className="text-sm font-semibold">{visibleSelected.length ? `${visibleSelected.length} selected` : "Select products"}</span>
            </div>
            <div className="ml-auto flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={bulkBusy || !visibleSelected.length || statusFilter === "Archived"} onClick={bulkArchive}>
                <Archive className="mr-1 h-3.5 w-3.5" /> Archive selected
              </Button>
              <Button size="sm" variant="outline" disabled={bulkBusy || !visibleSelected.length} onClick={() => bulkAction("Draft")}>
                <ArchiveRestore className="mr-1 h-3.5 w-3.5" /> Move to draft
              </Button>
              <Button size="sm" variant="destructive" disabled={bulkBusy || !visibleSelected.length || !visibleSelected.every(canDelete)} onClick={() => setBulkDeleteOpen(true)}>
                <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete selected
              </Button>
            </div>
          </Card>
        )}
        <div className="flex flex-col gap-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input
              placeholder="Search products or assigned clients…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9"
            />
            {searchQuery && (
              <button onClick={() => setSearchQuery("")} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground">
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={statusFilter === "current" ? "default" : "outline"} className="cursor-pointer" onClick={() => setStatusFilter("current")}>Current &amp; previously sold</Badge>
            <Badge variant={statusFilter === "all" ? "default" : "outline"} className="cursor-pointer" onClick={() => setStatusFilter("all")}>All statuses</Badge>
            <Badge variant={statusFilter === "Active" ? "default" : "outline"} className="cursor-pointer" onClick={() => setStatusFilter("Active")}>Active</Badge>
            <Badge variant={statusFilter === "Draft" ? "default" : "outline"} className="cursor-pointer" onClick={() => setStatusFilter("Draft")}>Draft</Badge>
            <Badge variant={statusFilter === "Archived" ? "default" : "outline"} className="cursor-pointer" onClick={() => setStatusFilter("Archived")}>Archived</Badge>
            {hasFilters && (
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => { setSearchQuery(""); setStatusFilter("current"); setTypeFilter("all"); setDeliveryFilter("all"); setStructureFilter("all"); setAssignmentFilter("all"); }}>
                <X className="h-3 w-3 mr-1" /> Clear filters
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select value={typeFilter} onValueChange={setTypeFilter}>
              <SelectTrigger className="w-auto min-w-[150px] h-8 text-xs"><SelectValue placeholder="All services" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All services</SelectItem>
                {PRODUCT_TYPES.map((t) => (<SelectItem key={t} value={t}>{t}</SelectItem>))}
              </SelectContent>
            </Select>
            <Select value={deliveryFilter} onValueChange={setDeliveryFilter}>
              <SelectTrigger className="w-auto min-w-[140px] h-8 text-xs"><SelectValue placeholder="All delivery" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All delivery methods</SelectItem>
                {DELIVERY_METHODS.map((d) => (<SelectItem key={d} value={d}>{d}</SelectItem>))}
              </SelectContent>
            </Select>
            <Select value={structureFilter} onValueChange={setStructureFilter}>
              <SelectTrigger className="w-auto min-w-[180px] h-8 text-xs"><SelectValue placeholder="All payment options" /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All payment options</SelectItem>
                {PAYMENT_STRUCTURES.map((s) => (<SelectItem key={s} value={s}>{s}</SelectItem>))}
              </SelectContent>
            </Select>
            <Select value={assignmentFilter} onValueChange={setAssignmentFilter}>
              <SelectTrigger className="w-auto h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="all">All assignments</SelectItem><SelectItem value="assigned">Has clients</SelectItem><SelectItem value="unused">No matched clients</SelectItem></SelectContent>
            </Select>
            <Select value={sortBy} onValueChange={setSortBy}>
              <SelectTrigger className="w-auto h-8 text-xs"><SelectValue /></SelectTrigger>
              <SelectContent><SelectItem value="name">Name A–Z</SelectItem><SelectItem value="assigned">Most clients</SelectItem></SelectContent>
            </Select>
            <span className="text-xs text-muted-foreground ml-auto">{visible.length} product{visible.length !== 1 ? "s" : ""}</span>
          </div>
        </div>
        {assignmentsQ.isError && <div className="flex items-center gap-2 text-sm text-destructive">Could not load client assignments. <Button size="sm" variant="outline" onClick={() => assignmentsQ.refetch()}>Retry</Button></div>}
        {isLoading ? (
          <Card className="border-border bg-card p-4">
            <ListSkeleton rows={5} avatar={false} label="Loading products" />
            <SlowNote active onRetry={() => productsQ.refetch()} what="your products" />
          </Card>
        ) : productsState === "offline" ? (
          <OfflineState what="your products" />
        ) : productsState === "error" ? (
          <ErrorState error={productsQ.error} what="your products" onRetry={() => productsQ.refetch()} retrying={productsQ.isFetching} />
        ) : visible.length === 0 ? (
          <Card className="border-border bg-card p-10 text-center text-sm text-muted-foreground">
            {hasFilters ? "No products match your filters. Try clearing some filters." : "No products yet. Create your first product."}
          </Card>
        ) : (
          <Card className="overflow-hidden border-border bg-card">
            {/* Desktop column headings */}
            <div className="hidden grid-cols-[minmax(0,2fr)_1fr_0.8fr_1fr_0.7fr_0.8fr_0.7fr_auto] items-center gap-3 border-b border-border px-4 py-2 text-[10px] font-bold uppercase tracking-widest text-muted-foreground lg:grid">
              <span>Product</span><span>Type</span><span>Price</span><span>Billing</span>
              <span>Duration</span><span>Clients</span><span>Status</span><span className="sr-only">Actions</span>
            </div>
            <ul className="divide-y divide-border">
              {visible.map((p) => {
                const r = readiness(p);
                const archived = p.status === "Archived";
                const hasPriceId = !!(p as any).stripe_price_id;
                const hasLink = !!p.payment_link_url;
                const status = p.status ?? (p.active ? "Active" : "Draft");
                const people = peopleFor(p);
                const clientSpecific = !!p.is_one_off;
                const sellable = !clientSpecific && !archived && status === "Active" && hasPriceId;
                const installmentCount = Number(p.payment_structure?.match(/(\d+)\s+payments?\b/i)?.[1] ?? 0);
                const priceDisplay = <div><span>{formatPrice(p.price_cents, p.currency)}<PlusTax className="text-xs" /></span>{installmentCount > 1 && <div className="text-[11px] font-normal text-muted-foreground">{installmentCount} payments · {formatPrice(p.price_cents * installmentCount, p.currency)} total</div>}</div>;
                const clientButton = (
                  <button type="button" className="min-w-0 max-w-full rounded-md px-1.5 py-1 text-left text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary" onClick={() => { setClientSearch(""); setViewClients(p); }} aria-label={`View assigned clients for ${p.name}`}>
                    {assignmentsQ.isSuccess ? <>
                      <div className="font-semibold">{people.length} assigned · {people.filter(person => person.active).length} active</div>
                      {people.slice(0, 2).map(person => <div key={person.id} className="truncate text-muted-foreground" title={person.name}>{person.name}</div>)}
                      {people.length > 2 && <div className="font-medium text-primary">+{people.length - 2} more</div>}
                      {!people.length && <div className="text-muted-foreground">No clients</div>}
                    </> : <span className="text-muted-foreground">{assignmentsQ.isError ? "Unable to load clients" : "Loading clients…"}</span>}
                  </button>
                );
                const menu = (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="icon" variant="ghost" className="h-8 w-8 shrink-0" aria-label={`Actions for ${p.name}`}>
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-56">
                      <DropdownMenuItem onClick={() => setEditing({ open: true, product: p })}>
                        <Pencil className="mr-2 h-3.5 w-3.5" /> Edit product
                      </DropdownMenuItem>
                      {sellable && (
                        <DropdownMenuItem onClick={() => setAssigning(productToOfferLike(p))}>
                          <ListChecks className="mr-2 h-3.5 w-3.5" /> Assign to client
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onClick={() => { setClientSearch(""); setViewClients(p); }}>View assigned clients</DropdownMenuItem>
                      {sellable && hasLink && (
                        <>
                          <DropdownMenuItem onClick={() => copyLink(p.payment_link_url!)}>
                            <Copy className="mr-2 h-3.5 w-3.5" /> Copy payment link
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => setSharing(p)}>
                            <Share2 className="mr-2 h-3.5 w-3.5" /> Share payment link
                          </DropdownMenuItem>
                        </>
                      )}
                      {sellable && !hasLink && r.ready && (
                        <DropdownMenuItem onClick={() => handleGenerateLink(p)} disabled={generatingLink === p.id}>
                          <Link2 className="mr-2 h-3.5 w-3.5" /> Generate payment link
                        </DropdownMenuItem>
                      )}
                      {sellable && <DropdownMenuItem onClick={() => setPreviewing(p)}>
                        <Eye className="mr-2 h-3.5 w-3.5" /> Preview checkout
                      </DropdownMenuItem>}
                      {sellable && (
                        <DropdownMenuItem onClick={() => handleStripePreview(p)} disabled={previewingCheckout === p.id}>
                          <CreditCard className="mr-2 h-3.5 w-3.5" /> Open in Stripe
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem onClick={() => setGrantFor(p)}>
                        <LockIcon className="mr-2 h-3.5 w-3.5" /> Access granted
                      </DropdownMenuItem>
                      {!clientSpecific && <DropdownMenuItem onClick={() => duplicateMutation.mutate(p.id)}>
                        <Copy className="mr-2 h-3.5 w-3.5" /> Duplicate product
                      </DropdownMenuItem>}
                      <DropdownMenuSeparator />
                      {archived ? (
                        <DropdownMenuItem onClick={() => setStatusMutation.mutate({ id: p.id, status: "Draft" })}>
                          <ArchiveRestore className="mr-2 h-3.5 w-3.5" /> Restore product
                        </DropdownMenuItem>
                      ) : (
                        <DropdownMenuItem onClick={() => setStatusMutation.mutate({ id: p.id, status: "Archived" })}>
                          <Archive className="mr-2 h-3.5 w-3.5" /> Archive product
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem disabled={!canDelete(p)} className="text-destructive focus:text-destructive" onClick={() => setPendingDelete(p)}>
                        <Trash2 className="mr-2 h-3.5 w-3.5" /> Permanent delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                );
                const statusBadge = (
                  <Badge
                    variant={status === "Active" ? "default" : "outline"}
                    className={status === "Active" ? "bg-primary" : ""}
                  >
                    {clientSpecific ? "Client-specific" : archived && people.length ? "Previously sold" : status}
                  </Badge>
                );
                const primary = clientSpecific ? (
                  <Button size="sm" variant="outline" onClick={() => { setClientSearch(""); setViewClients(p); }}>View clients</Button>
                ) : (archived || status === "Draft") && hasPriceId ? (
                  <Button size="sm" variant="outline" disabled={setStatusMutation.isPending} onClick={() => setReactivate(p)}>
                    <ArchiveRestore className="mr-1 h-3.5 w-3.5" /> Make sellable
                  </Button>
                ) : !hasPriceId ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="border-amber-500/40 text-amber-500 hover:bg-amber-500/10"
                    onClick={() => setEditing({ open: true, product: p })}
                  >
                    <AlertTriangle className="mr-1 h-3.5 w-3.5" /> Finish setup
                  </Button>
                ) : (
                  <Button size="sm" className="bg-primary font-semibold" disabled={status !== "Active"} onClick={() => setAssigning(productToOfferLike(p))}>
                    Assign
                  </Button>
                );

                return (
                  <li
                    key={p.id}
                    className={`px-4 py-3 ${selected.has(p.id) ? "bg-primary/5" : ""}`}
                  >
                    {/* Desktop compact row */}
                    <div className="hidden grid-cols-[minmax(0,2fr)_1fr_0.8fr_1fr_0.7fr_0.8fr_0.7fr_auto] items-center gap-3 lg:grid">
                      <div className="flex min-w-0 items-center gap-3">
                        {manageMode && <Checkbox aria-label={`Select ${p.name}`} disabled={bulkBusy} checked={selected.has(p.id)} onCheckedChange={() => toggleSelected(p.id)} />}
                        <div className="h-9 w-9 shrink-0 overflow-hidden rounded bg-muted">
                          {p.image_signed_url && <img loading="lazy" src={p.image_signed_url} alt="" className="h-full w-full object-cover" />}
                        </div>
                        <div className="min-w-0">
                          <div className="truncate text-sm font-bold">{p.name}</div>
                          {!r.ready && !archived && (
                            <div className="truncate text-[11px] text-destructive">{r.missing.join(" · ")}</div>
                          )}
                        </div>
                      </div>
                      <div className="truncate text-xs text-muted-foreground">{normalizeProductType(p.product_type)}</div>
                      <div className="text-sm font-bold">{priceDisplay}</div>
                      <div className="truncate text-xs text-muted-foreground">
                        {p.payment_structure ? normalizePaymentStructure(p.payment_structure) : "One-time payment"}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">{termLabel(p) ?? "—"}</div>
                      <div>{clientButton}</div>
                      <div>{statusBadge}</div>
                      <div className="flex items-center justify-end gap-1">{primary}{menu}</div>
                    </div>

                    {/* Mobile / tablet card */}
                    <div className="flex items-start gap-3 lg:hidden">
                      {manageMode && <Checkbox className="mt-1" aria-label={`Select ${p.name}`} disabled={bulkBusy} checked={selected.has(p.id)} onCheckedChange={() => toggleSelected(p.id)} />}
                      <div className="h-12 w-12 shrink-0 overflow-hidden rounded bg-muted">
                        {p.image_signed_url && <img loading="lazy" src={p.image_signed_url} alt="" className="h-full w-full object-cover" />}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="truncate text-sm font-bold">{p.name}</div>
                            <div className="truncate text-[11px] text-muted-foreground">
                              {normalizeProductType(p.product_type)}
                              {p.payment_structure ? ` · ${normalizePaymentStructure(p.payment_structure)}` : ""}
                              {termLabel(p) ? ` · ${termLabel(p)}` : ""}
                            </div>
                          </div>
                          {menu}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2">
                          <div className="text-sm font-bold">{priceDisplay}</div>
                          {statusBadge}
                        </div>
                        <div className="mt-2 flex flex-wrap items-center gap-2">{primary}{clientButton}</div>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        )}
      </div>

      <ProductFormDialog
        open={editing.open}
        product={editing.product}
        onClose={() => setEditing({ open: false, product: null })}
        onSaved={() => { qc.invalidateQueries({ queryKey: ["coaching-products"] }); setEditing({ open: false, product: null }); }}
      />

      {newProductOpen && (
        <Suspense fallback={null}>
          <NewProductModal
            open={newProductOpen}
            defaultWorkspace="coaching"
            onClose={() => setNewProductOpen(false)}
            onCreated={() => qc.invalidateQueries({ queryKey: ["coaching-products"] })}
          />
        </Suspense>
      )}

      <AssignOfferDialog offer={assigning} onClose={() => { setAssigning(null); qc.invalidateQueries({ queryKey: ["coaching-product-assignments"] }); }} />

      <Dialog open={!!reactivate} onOpenChange={open => { if (!open) setReactivate(null); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Make this product available again?</DialogTitle></DialogHeader>
          <p className="text-sm text-muted-foreground">{reactivate?.name} will be available for new sales at its existing price ({reactivate && formatPrice(reactivate.price_cents, reactivate.currency)} before tax). Existing client billing will not change.</p>
          <div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setReactivate(null)}>Cancel</Button><Button disabled={setStatusMutation.isPending} onClick={() => { if (reactivate) setStatusMutation.mutate({ id: reactivate.id, status: "Active" }, { onSuccess: () => { setReactivate(null); toast.success("Product available for new sales"); } }); }}>Make sellable</Button></div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!viewClients} onOpenChange={open => { if (!open) setViewClients(null); }}>
        <DialogContent className="max-w-lg max-h-[85vh] overflow-y-auto">
          <DialogHeader><DialogTitle>{viewClients?.name} — clients</DialogTitle></DialogHeader>
          {viewClients && (assignmentsQ.isSuccess ? <>
            <div className="text-sm text-muted-foreground">{peopleFor(viewClients).length} unique assigned · {peopleFor(viewClients).filter(p => p.active).length} active</div>
            <Input value={clientSearch} onChange={e => setClientSearch(e.target.value)} placeholder="Search clients" />
            <div className="divide-y">
              {peopleFor(viewClients).filter(p => (p.name + " " + p.email).toLowerCase().includes(clientSearch.toLowerCase())).map(person => (
                <div key={person.id} className="py-3">
                  <div className="flex justify-between gap-2"><div className="min-w-0"><div className="font-medium truncate">{person.name}</div><div className="text-xs text-muted-foreground truncate">{person.email}</div></div><Badge variant={person.active ? "default" : "outline"}>{person.active ? "Active" : "History / other"}</Badge></div>
                  {person.rows.map(row => <div key={row.id} className="mt-1 text-xs text-muted-foreground">{row.archived_at ? "Archived record" : row.service_status || row.status || "Unknown status"} · {row.payment_status || "Payment unknown"}{row.assigned_at ? " · " + new Date(row.assigned_at).toLocaleDateString() : ""}</div>)}
                </div>
              ))}
              {!peopleFor(viewClients).length && <p className="py-4 text-sm text-muted-foreground">No matching client purchase records.</p>}
            </div>
          </> : <div className="text-sm text-muted-foreground">{assignmentsQ.isError ? "Unable to load assignments." : "Loading assignments…"}</div>)}
        </DialogContent>
      </Dialog>

      <ProductAccessGrantDialog
        productId={grantFor?.id ?? null}
        productName={grantFor?.name}
        initialIsMemberFacing={(grantFor as any)?.is_member_facing ?? false}
        initialMemberTierLabel={(grantFor as any)?.member_tier_label ?? null}
        onClose={() => setGrantFor(null)}
      />

      <OfferDetailDialog
        offer={previewing ? productToOfferLike(previewing) : null}
        onClose={() => setPreviewing(null)}
        onAssign={(o) => { if (previewing?.status === "Active" && !previewing.is_one_off) setAssigning(o); setPreviewing(null); }}
        onEdit={() => {
          const p = previewing;
          setPreviewing(null);
          if (p) setEditing({ open: true, product: p });
        }}
      />

      <DoubleConfirmDeleteDialog
        open={!!pendingDelete}
        onOpenChange={(o) => { if (!o) setPendingDelete(null); }}
        title={`Delete "${pendingDelete?.name}"?`}
        message="Only unused local products without Stripe or offer links can be deleted. Products with purchase history must be archived."
        confirmLabel="Delete Product"
        onConfirm={() => { if (pendingDelete) deleteMutation.mutate(pendingDelete.id); }}
      />

      <DoubleConfirmDeleteDialog
        open={bulkDeleteOpen}
        onOpenChange={setBulkDeleteOpen}
        count={selected.size}
        title={`Delete ${selected.size} selected product${selected.size !== 1 ? "s" : ""}?`}
        message={`You selected ${selected.size} product${selected.size !== 1 ? "s" : ""}. Only unused local products without Stripe or offer links can be deleted. Archive products with history instead.`}
        confirmLabel="Delete Selected Products"
        onConfirm={bulkDelete}
      />

      <SharePaymentLinkDialog
        product={sharing}
        onClose={() => setSharing(null)}
        onCopy={copyLink}
      />
    </>
  );
}

function ProductFormDialog({
  open, product, onClose, onSaved,
}: {
  open: boolean;
  product: Product | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const createFn = useServerFn(createCoachingProduct);
  const updateFn = useServerFn(updateCoachingProduct);
  const [form, setForm] = useState<FormState>(emptyForm());
  const [submitting, setSubmitting] = useState(false);
  // Stable per-attempt Stripe idempotency key. Minted when the dialog opens
  // for a *new* product, reused across retries after a failed save so that
  // Stripe returns the original product/price/payment_link rather than
  // duplicating them. Retired only after a confirmed successful create, or
  // when the dialog reopens for a genuinely new product.
  const idempotencyKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setForm(product ? productToForm(product) : emptyForm());
    // Reopening for an existing product (edit) never touches Stripe create,
    // so no key is needed. New-product opens get a fresh UUID.
    idempotencyKeyRef.current = product
      ? null
      : typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }, [open, product]);

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => setForm((f) => ({ ...f, [k]: v }));

  const onPickImage = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0] ?? null;
    set("imageFile", f);
    if (f) set("imagePreview", URL.createObjectURL(f));
  };

  const handleSave = async () => {
    try {
      if (submitting) return;
      if (!form.name.trim()) { toast.error("Product name is required"); return; }
      const priceNum = parseFloat(form.priceText || "0");
      const cents = Math.round((Number.isFinite(priceNum) ? priceNum : 0) * 100);
      setSubmitting(true);

      let imagePath: string | null | undefined = undefined;
      if (form.imageFile) {
        const ext = form.imageFile.name.split(".").pop() || "jpg";
        const path = `${crypto.randomUUID()}.${ext}`;
        const { error: upErr } = await supabase.storage
          .from("product-images")
          .upload(path, form.imageFile, { contentType: form.imageFile.type, upsert: false });
        if (upErr) { toast.error(`Image upload failed: ${upErr.message}`); setSubmitting(false); return; }
        imagePath = path;
      }

      const includedFeatures = form.includedFeaturesText
        .split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 40);

      const payload = {
        name: form.name.trim(),
        description: form.description.trim() || null,
        details: form.details.trim() || null,
        priceCents: cents,
        currency: form.currency.toLowerCase(),
        productType: form.productType || null,
        paymentStructure: form.paymentStructure || null,
        termLength: form.termLength ? parseInt(form.termLength, 10) : null,
        termUnit: form.termUnit || null,
        includedFeatures,
        status: form.status,
        notes: form.notes.trim() || null,
        stripePriceId: form.stripePriceId.trim() || null,
        checkoutMode: form.checkoutMode || "auto",
        billingFrequency: (form.billingInterval as BillingFrequency) || null,
        billingInterval: form.billingInterval
          ? toStripeRecurring(form.billingInterval as BillingFrequency).interval
          : null,
        accessLevel: form.accessLevel ? parseInt(form.accessLevel, 10) : null,
      };

      if (product) {
        await updateFn({ data: { id: product.id, ...payload, ...(imagePath !== undefined ? { imagePath } : {}) } as any });
        toast.success("Product updated");
      } else {
        await createFn({
          data: {
            ...payload,
            imagePath: imagePath ?? null,
            generateStripeLink: form.generateStripeProduct,
            idempotencyKey: idempotencyKeyRef.current,
          } as any,
        });
        // Confirmed success — retire the key. Any future submit from this
        // dialog instance represents a genuinely new product and will mint
        // a fresh UUID on reopen.
        idempotencyKeyRef.current = null;
        toast.success("Product saved");
      }
      onSaved();
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to save");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{product ? "Edit Product" : "New Product"}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(e) => { e.preventDefault(); handleSave(); }}
          className="grid gap-4 md:grid-cols-2"
        >
          <div className="md:col-span-2 grid md:grid-cols-[160px_1fr] gap-4 items-start">
            <div>
              <Label>Product image</Label>
              <label className="mt-1 flex h-32 w-32 cursor-pointer items-center justify-center rounded-md border border-dashed bg-muted/30 overflow-hidden">
                {form.imagePreview ? (
                  <img loading="lazy" src={form.imagePreview} alt="" className="h-full w-full object-cover" />
                ) : (
                  <ImagePlus className="h-6 w-6 text-muted-foreground" />
                )}
                <input type="file" accept="image/*" className="hidden" onChange={onPickImage} />
              </label>
            </div>
            <div className="grid gap-3">
              <div>
                <Label>Product name *</Label>
                <Input value={form.name} onChange={(e) => set("name", e.target.value)} placeholder="12 Month Online Coaching" required />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Product type</Label>
                  <Select value={form.productType} onValueChange={(v) => set("productType", v)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{PRODUCT_TYPES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Status</Label>
                  <Select value={form.status} onValueChange={(v) => set("status", v as any)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>{STATUSES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-[1fr_120px] gap-3">
            <div>
              <Label>Price</Label>
              <Input type="number" min="0" step="0.01" value={form.priceText} onChange={(e) => set("priceText", e.target.value)} placeholder="499.00" />
            </div>
            <div>
              <Label>Currency</Label>
              <Select value={form.currency} onValueChange={(v) => set("currency", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="CAD">CAD</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                  <SelectItem value="EUR">EUR</SelectItem>
                  <SelectItem value="GBP">GBP</SelectItem>
                  <SelectItem value="AUD">AUD</SelectItem>
                </SelectContent>
              </Select>
              {product && form.currency.toLowerCase() !== (product.currency ?? "").toLowerCase() && (
                <p className="mt-1 text-[11px] text-amber-600">
                  Changing currency will create a new Stripe price in {form.currency} and archive the old one on save.
                </p>
              )}
            </div>
          </div>

          <div>
            <Label>Payment structure</Label>
            <Select value={form.paymentStructure} onValueChange={(v) => set("paymentStructure", v)}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>{PAYMENT_STRUCTURES.map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}</SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-[1fr_160px] gap-3">
            <div>
              <Label>Term length</Label>
              <Input type="number" min="0" step="1" value={form.termLength} onChange={(e) => set("termLength", e.target.value)} placeholder="12" />
            </div>
            <div>
              <Label>Term unit</Label>
              <Select value={form.termUnit} onValueChange={(v) => set("termUnit", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>{TERM_UNITS.map((u) => <SelectItem key={u} value={u}>{u}</SelectItem>)}</SelectContent>
              </Select>
            </div>
          </div>

          {/* ── Stripe Checkout Session fields ─────────────────────────── */}
          <div className="md:col-span-2 rounded-md border border-primary/20 bg-primary/5 p-3 space-y-3">
            <div className="text-xs font-semibold uppercase tracking-widest text-primary">Stripe Checkout Session</div>

            {/* Tax notice */}
            <div className="rounded-md border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-700 flex items-start gap-2">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span><strong>Taxes are calculated automatically from the customer's billing address and displayed before payment.</strong> GST/HST is added on top of the entered price. Billing address is required at checkout.</span>
            </div>

            {/* Auto-create toggle */}
            {!product && (
              <div className="rounded-md border border-border bg-secondary/30 p-3 space-y-2">
                <div className="flex items-center gap-3">
                  <Switch checked={form.generateStripeProduct} onCheckedChange={(v) => set("generateStripeProduct", v)} />
                  <div>
                    <Label className="text-sm">Auto-create Stripe Product &amp; Payment Link</Label>
                    <p className="text-xs text-muted-foreground">Creates a Stripe Product, Price, and Payment Link automatically. Tax is exclusive (added on top). Billing address required. Promotion codes enabled.</p>
                  </div>
                </div>
                {form.generateStripeProduct && (
                  <div>
                    <Label className="text-xs">Payment type</Label>
                    <Select value={form.billingInterval || "__none"} onValueChange={(v) => set("billingInterval", (v === "__none" ? "" : v) as any)}>
                      <SelectTrigger><SelectValue placeholder="One-time payment" /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none">One-time payment</SelectItem>
                        {BILLING_FREQUENCY_OPTIONS.map((o) => (
                          <SelectItem key={o.value} value={o.value}>
                            {o.label}
                            <span className="ml-2 text-xs text-muted-foreground">{o.hint}</span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground mt-1">One-time for packages. Weekly, bi-weekly (every 2 weeks), monthly or yearly for recurring coaching.</p>
                  </div>
                )}
              </div>
            )}

            <div className="grid md:grid-cols-2 gap-3">
              <div>
                <Label>Stripe Price ID</Label>
                <Input
                  value={form.stripePriceId}
                  onChange={(e) => set("stripePriceId", e.target.value)}
                  placeholder={form.generateStripeProduct ? "Will be filled automatically" : "price_1ABC..."}
                  className="font-mono text-xs"
                  disabled={form.generateStripeProduct && !product}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  {form.generateStripeProduct && !product
                    ? "Auto-created from Stripe when you save."
                    : "From Stripe Dashboard → Products → Prices. Required for in-app checkout."}
                </p>
              </div>
              <div>
                <Label>Checkout Mode</Label>
                <Select value={form.checkoutMode || "__none"} onValueChange={(v) => set("checkoutMode", (v === "__none" ? "" : v) as any)}>
                  <SelectTrigger><SelectValue placeholder="Select checkout mode" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none">— Select —</SelectItem>
                    <SelectItem value="payment">One-time payment</SelectItem>
                    <SelectItem value="subscription">Subscription</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">Controls whether Stripe Checkout creates a subscription or a one-time charge.</p>
              </div>
            </div>

            {/* Access level */}
            <div>
              <Label>Access level (0–5)</Label>
              <Select value={form.accessLevel || "__none"} onValueChange={(v) => set("accessLevel", v === "__none" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="Select access level" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">Not set</SelectItem>
                  <SelectItem value="0">0 — App access only</SelectItem>
                  <SelectItem value="1">1 — Self-led program</SelectItem>
                  <SelectItem value="2">2 — Basic coaching</SelectItem>
                  <SelectItem value="3">3 — Full coaching</SelectItem>
                  <SelectItem value="4">4 — Coaching Plus</SelectItem>
                  <SelectItem value="5">5 — Private coaching</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground mt-1">Used to control what content and features the client can access after payment.</p>
            </div>
          </div>

          <div className="md:col-span-2">
            <Label>Short description</Label>
            <Input value={form.description} onChange={(e) => set("description", e.target.value)} placeholder="One-line summary shown on Stripe checkout" />
          </div>

          <div className="md:col-span-2">
            <Label>Full details</Label>
            <Textarea rows={4} value={form.details} onChange={(e) => set("details", e.target.value)} placeholder="Delivery, scheduling notes, service terms, client expectations…" />
          </div>

          <div className="md:col-span-2">
            <Label>What's included (one per line)</Label>
            <Textarea rows={5} value={form.includedFeaturesText} onChange={(e) => set("includedFeaturesText", e.target.value)} placeholder={"Custom training program\nNutrition targets\nWeekly check-ins"} />
          </div>

          <div className="md:col-span-2">
            <Label>Internal notes</Label>
            <Textarea rows={2} value={form.notes} onChange={(e) => set("notes", e.target.value)} placeholder="Admin-only notes" />
          </div>

          <div className="md:col-span-2 flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={submitting} className="bg-primary font-semibold">
              {submitting ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" />{form.generateStripeProduct ? "Creating product and payment link…" : "Saving…"}</>
              ) : (
                <><Plus className="mr-2 h-4 w-4" />{form.generateStripeProduct && !product ? "Create Product + Payment Link" : "Save Product / Link"}</>
              )}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SharePaymentLinkDialog({
  product, onClose, onCopy,
}: {
  product: Product | null;
  onClose: () => void;
  onCopy: (url: string) => void;
}) {
  const url = product?.payment_link_url ?? "";
  const template = product
    ? `Hey! Here's your secure payment link for ${product.name}:\n\n${url}\n\nLet me know once you've completed checkout and I'll get you set up.`
    : "";
  return (
    <Dialog open={!!product} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Share payment link</DialogTitle>
        </DialogHeader>
        {product && (
          <div className="space-y-4">
            <div>
              <div className="text-sm font-semibold">{product.name}</div>
              <div className="text-xs text-muted-foreground">
                {product.description && /every|payment|week|month|year/i.test(product.description)
                  ? product.description
                  : <>{product.currency.toUpperCase()} {formatPrice(product.price_cents, product.currency)}<PlusTax />{product.payment_structure ? ` · ${product.payment_structure}` : ""}</>
                }
              </div>
              {product.notes && /total/i.test(product.notes) && (
                <div className="text-xs text-muted-foreground mt-0.5">{product.notes}</div>
              )}
            </div>
            <div>
              <Label className="text-xs">Payment link URL</Label>
              <div className="mt-1 flex gap-2">
                <Input readOnly value={url} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
                <Button size="sm" variant="outline" onClick={() => onCopy(url)}>
                  <Copy className="h-3.5 w-3.5 mr-1" /> Copy
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground mt-1">
                This is a real, reusable Stripe payment link. Anyone with this URL can pay.
              </p>
            </div>
            <div>
              <Label className="text-xs">Quick message (optional)</Label>
              <Textarea
                rows={5}
                readOnly
                value={template}
                onFocus={(e) => e.currentTarget.select()}
                className="text-sm"
              />
              <div className="mt-2 flex gap-2">
                <Button size="sm" variant="outline" onClick={async () => {
                  try { await navigator.clipboard.writeText(template); toast.success("Message copied."); } catch { toast.error("Could not copy."); }
                }}>
                  <Copy className="h-3.5 w-3.5 mr-1" /> Copy message
                </Button>
                <a href={url} target="_blank" rel="noreferrer">
                  <Button size="sm" variant="outline">
                    <ExternalLink className="h-3.5 w-3.5 mr-1" /> Open checkout
                  </Button>
                </a>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}