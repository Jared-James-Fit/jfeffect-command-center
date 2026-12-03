import { Suspense } from "react";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription,
} from "@/components/ui/sheet";
import { Loader2 } from "lucide-react";
import { AssignProgramDialog } from "./assign-program-dialog";

const AssignedProgramsCard = lazyWithRetry(() =>
  import("@/components/assigned-programs-card").then((m) => ({ default: m.AssignedProgramsCard })),
);
export type QuickPanelKind = "program-view";

type Props = {
  kind: QuickPanelKind | null;
  clientId: string;
  clientName?: string | null;
  onClose: () => void;
};

export function ClientQuickSheet({ kind, clientId, clientName, onClose }: Props) {
  const open = !!kind;

  return (
    <Sheet open={open} onOpenChange={(v) => { if (!v) onClose(); }}>
      <SheetContent side="right" className="w-full sm:max-w-2xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Training schedule</SheetTitle>
          <SheetDescription>{clientName ?? "What's live and what's next."}</SheetDescription>
        </SheetHeader>
        <div className="mt-4">
          <Suspense
            fallback={
              <div className="flex h-40 items-center justify-center text-muted-foreground">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading…
              </div>
            }
          >
            {kind === "program-view" && <AssignedProgramsCard clientId={clientId} mode="admin" />}
          </Suspense>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export { AssignProgramDialog };