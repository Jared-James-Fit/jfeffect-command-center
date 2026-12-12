import { History } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { HistoryPanel } from "@/components/program-ai/edit-with-ai";

/**
 * A client's program history from the builder: saved versions (one before each
 * editing session), deleted blocks, and Adjust program / Cleo changes, each with
 * Restore or Undo (pl_program_versions, migration 0063_program_archive).
 */
export function ProgramHistorySheet({ open, onOpenChange, clientId, title, onChanged }: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  clientId: string;
  title: string;
  onChanged?: () => void | Promise<void>;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-full flex-col gap-0 p-0 sm:max-w-xl" data-program-history-sheet>
        <div className="border-b border-border px-4 pb-3">
          <SheetHeader className="pt-3">
            <SheetTitle className="flex items-center gap-2 text-base">
              <History className="h-4 w-4" aria-hidden /> Program history
            </SheetTitle>
            <SheetDescription className="truncate text-xs">{title}</SheetDescription>
          </SheetHeader>
        </div>
        {open && <HistoryPanel target={{ kind: "client", clientId }} onChanged={onChanged} />}
      </SheetContent>
    </Sheet>
  );
}
