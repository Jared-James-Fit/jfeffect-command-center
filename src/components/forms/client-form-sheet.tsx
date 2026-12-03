import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ClientFormRenderer } from "@/components/forms/client-form-renderer";

/**
 * Full-screen (mobile) / large drawer (desktop) host for a client form.
 * One tap from Home or Nutrition opens the exact form here — no middle
 * "Check-ins & Forms" page. The shared header handles dismissal.
 */
export function ClientFormSheet({
  formId,
  clientId,
  competitionId,
  title,
  open,
  onOpenChange,
}: {
  formId: string | null;
  clientId?:string;
  competitionId?: string | null;
  title?: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="bottom"
        safeTopClose
        className="h-[95dvh] overflow-y-auto rounded-t-2xl p-4 md:p-6"
      >
        <SheetHeader className="mb-3 min-h-0 pl-0 text-left">
          <SheetTitle className="text-base font-semibold">
            {title || "Form"}
          </SheetTitle>
        </SheetHeader>
        {formId && open && (
          <ClientFormRenderer key={formId+":"+(competitionId??"default")} formId={formId} clientId={clientId} competitionId={competitionId} embedded onClose={() => onOpenChange(false)} />
        )}
      </SheetContent>
    </Sheet>
  );
}
