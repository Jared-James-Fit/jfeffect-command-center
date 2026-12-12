import { useEffect, useState } from "react";
import { Lock, Users, Eye, Smartphone, ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { updateTemplate } from "@/lib/pl-programs";
import { cn } from "@/lib/utils";
import type { ProgramVisibility } from "@/lib/programs/audience";
import { SHARING_LEVELS, sharingChangeNote } from "@/lib/programs/sharing-levels";

const ICON = { private: Lock, community: Eye, team: Users } as const;

/**
 * Every sharing choice for one library program, in one place:
 * who else among the coaches sees it (a level: only me, view and copy, edit too)
 * and, for the admin, the membership app (its own listing, independent of coaches).
 * Changing either never deletes the program or touches anyone's copies,
 * client programs or logged workouts.
 */
export function ManageSharingDialog({
  open, onOpenChange, tpl, isAdmin, membersOnly, membership, onMembership, onChanged,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  tpl: any;
  isAdmin: boolean;
  /** a membership-app master: coaches never see it, so only the app applies */
  membersOnly: boolean;
  membership: "off" | "live" | "behind" | string;
  onMembership: () => void;
  onChanged: () => void;
}) {
  const current = ((tpl?.visibility as ProgramVisibility) ?? "private");
  const [level, setLevel] = useState<ProgramVisibility>(current);
  const [saving, setSaving] = useState(false);
  useEffect(() => { if (open) setLevel(current); }, [open, current]);

  const changed = level !== current;
  const save = async () => {
    if (!tpl?.id || !changed) { onOpenChange(false); return; }
    setSaving(true);
    try {
      await updateTemplate(tpl.id, { visibility: level });
      toast.success(level === "private" ? "Only you can see it now" : level === "community" ? "Coaches can preview and copy it" : "Coaches can edit it");
      onChanged();
      onOpenChange(false);
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't change sharing");
    } finally {
      setSaving(false);
    }
  };

  const note = sharingChangeNote(current, level);
  return (
    <Dialog open={open} onOpenChange={(v) => { if (!saving) onOpenChange(v); }}>
      <DialogContent className="max-w-md" data-manage-sharing>
        <DialogHeader>
          <DialogTitle>Manage sharing</DialogTitle>
          <DialogDescription className="line-clamp-1">{tpl?.name}</DialogDescription>
        </DialogHeader>

        {!membersOnly && (
          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-muted-foreground">Coaches</h3>
            <div className="space-y-1.5" role="radiogroup" aria-label="Who else can use it">
              {SHARING_LEVELS.map((l) => {
                const Icon = ICON[l.key];
                const on = level === l.key;
                return (
                  <button
                    key={l.key}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setLevel(l.key)}
                    data-sharing-level={l.key}
                    className={cn(
                      "flex w-full items-start gap-3 rounded-xl border px-3 py-2.5 text-left transition",
                      on ? "border-foreground bg-secondary/60" : "border-border hover:bg-secondary/40",
                    )}
                  >
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">
                      <span className="block text-[14px] font-medium">{l.label}</span>
                      <span className="block text-[12px] text-muted-foreground">{l.detail}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {note && <p className="text-[12px] text-muted-foreground" data-sharing-note>{note}</p>}
          </section>
        )}

        {isAdmin && (
          <section className="space-y-2">
            <h3 className="text-[13px] font-semibold text-muted-foreground">Membership app</h3>
            <button
              type="button"
              onClick={onMembership}
              disabled={!!tpl?.archived}
              className="flex w-full items-center gap-3 rounded-xl border border-border px-3 py-2.5 text-left hover:bg-secondary/40 disabled:opacity-50"
              data-sharing-membership={membership}
            >
              <Smartphone className="h-4 w-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block text-[14px] font-medium">
                  {membership === "live" ? "In the app" : membership === "behind" ? "In the app · members have an older version" : "Not in the app"}
                </span>
                <span className="block text-[12px] text-muted-foreground">
                  {membership === "off" ? "Add it so members can start it." : "Update the listing or take it out. Members who started it keep their copy."}
                </span>
              </span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
            </button>
          </section>
        )}

        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>Cancel</Button>
          {!membersOnly && <Button disabled={saving || !changed} onClick={save}>{saving ? "Saving…" : "Save"}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
