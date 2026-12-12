import { Link } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { ClipboardCheck, CreditCard, ListChecks, MessageSquare, Plus, ShoppingCart } from "lucide-react";
import { ClientNameLink } from "./client-name-link";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuLabel, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { DirectoryRow } from "@/lib/clients-directory.functions";
import { markClientReviewsReviewed, refreshReviewQueries } from "@/lib/checkin-review";
import { QuickSellSheet } from "./quick-sell-sheet";
import { blockEnd } from "./clients-status";

export function AccountMessageMenuItem({ clientId, userId }: { clientId?: string; userId?: string }) {
  return (
    <DropdownMenuItem asChild data-menu-message>
      <Link to="/admin/communication" search={clientId ? { tab: "messages", client: clientId } : { tab: "messages", recipient: userId }}>
        <MessageSquare className="h-4 w-4" /> Message
      </Link>
    </DropdownMenuItem>
  );
}

export function ClientMoreMenu({
  r, trigger, onAssignProgram, onManageServices, manageLabel, showMessage = true, showBilling = false, extraItems,
}: {
  r: DirectoryRow;
  trigger: ReactNode;
  onAssignProgram: () => void;
  onManageServices?: () => void;
  /** "Manage account" for an admin (one sheet for account, coach and services); coaches keep "Manage Services". */
  manageLabel?: string;
  showMessage?: boolean;
  showBilling?: boolean;
  extraItems?: ReactNode;
}) {
  const qc = useQueryClient();
  const [sellOpen, setSellOpen] = useState(false);
  const needsNextBlock = !!r.block_id && !!blockEnd(r.block_end, r.next_block_id)?.needsNext;
  const markReviewed = async () => {
    try {
      const n = await markClientReviewsReviewed(r.id);
      toast.success(n > 0 ? "Marked reviewed" : "Nothing was waiting");
      refreshReviewQueries(qc);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't mark this reviewed");
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuLabel className="truncate text-xs">{r.full_name}</DropdownMenuLabel>
          {showMessage && <AccountMessageMenuItem clientId={r.id} />}
          {onManageServices && <DropdownMenuItem onSelect={onManageServices}>
            <ListChecks className="h-4 w-4" /> {manageLabel ?? "Manage Services"}
          </DropdownMenuItem>}
          {showBilling && <DropdownMenuItem asChild data-menu-manage-plan>
            <ClientNameLink clientId={r.id} tab="billing"><CreditCard className="h-4 w-4" /> Manage plan &amp; billing</ClientNameLink>
          </DropdownMenuItem>}
          {r.f_needs_review && (
            <DropdownMenuItem onSelect={() => void markReviewed()}>
              <ClipboardCheck className="h-4 w-4" /> Mark check-in reviewed
            </DropdownMenuItem>
          )}
          {r.service_kind !== "nutrition" && r.program_expected !== false && needsNextBlock && (
            <DropdownMenuItem onSelect={onAssignProgram}>
              <Plus className="h-4 w-4" /> Assign Next Block
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setSellOpen(true)}>
            <ShoppingCart className="h-4 w-4" /> Sell or send a payment link
          </DropdownMenuItem>
          {extraItems}
        </DropdownMenuContent>
      </DropdownMenu>
      <QuickSellSheet open={sellOpen} onOpenChange={setSellOpen} clientId={r.id} clientName={r.full_name} />
    </>
  );
}
