/**
 * A client's activity history from their profile's ⋯ (the admin and the
 * client's own coach): a sheet over the profile, so closing it lands back on
 * the tab the coach was on.
 */
import { useNavigate } from "@tanstack/react-router";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { ActivityFeed } from "@/components/activity/activity-feed";
import { useIsMobile } from "@/hooks/use-mobile";

export function ActivityHistorySheet({ clientId, name, open, onOpenChange }: { clientId: string; name: string | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const go = (href: string) => {
    onOpenChange(false);
    void navigate({ href });
  };
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side={mobile ? "bottom" : "right"} swipeToClose={mobile} className="flex max-h-[92svh] w-full flex-col gap-3 overflow-y-auto sm:max-w-lg" data-activity-sheet>
        <SheetHeader className="text-left">
          <SheetTitle>Activity history</SheetTitle>
          <SheetDescription>Every change to {name ? `${name}'s` : "this"} account: what changed, who did it (you, the team, the client or Cleo) and whether it was checked.</SheetDescription>
        </SheetHeader>
        {open && <ActivityFeed clientId={clientId} onOpen={go} />}
      </SheetContent>
    </Sheet>
  );
}
