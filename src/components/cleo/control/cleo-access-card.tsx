/**
 * Who has Cleo (Admin → Settings → AI & Cleo, and the Control Center's Access
 * section): the admin always; the finance login and coaches by switch.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Switch } from "@/components/ui/switch";
import { getCleoAccessSettingsFn, setCleoAccessFn, type CleoAccessSettings } from "@/lib/cleo-access.functions";
import { CleoAvatar, CLEO_ROLE_LINE } from "@/components/summer/cleo-avatar";

/** Admin only: who has Cleo. The admin always; the finance login and coaches by switch. Clients and members have no Cleo. */
export function CleoAccessCard() {
  const qc = useQueryClient();
  const getFn = useServerFn(getCleoAccessSettingsFn);
  const setFn = useServerFn(setCleoAccessFn);
  const q = useQuery({ queryKey: ["cleo-access-settings"], queryFn: () => getFn() });
  const save = useMutation({
    mutationFn: (next: CleoAccessSettings) => setFn({ data: next }),
    onSuccess: (saved) => {
      qc.setQueryData(["cleo-access-settings"], saved);
      void qc.invalidateQueries({ queryKey: ["cleo-access"] });
      toast.success("Saved. It applies right away; their app catches up within a few minutes.");
    },
    onError: (e: any) => toast.error(e?.message ?? "Couldn't save who has Cleo"),
  });
  const s = q.data;
  const row = (key: keyof CleoAccessSettings, title: string, hint: string) => (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <div className="text-[15px]">{title}</div>
        <div className="text-[12px] text-muted-foreground">{hint}</div>
      </div>
      <Switch
        checked={!!s?.[key]}
        disabled={!s || save.isPending}
        onCheckedChange={(v) => s && save.mutate({ ...s, [key]: v })}
        aria-label={`Cleo for ${title.toLowerCase()}`}
      />
    </div>
  );
  return (
    <Card className="space-y-1 p-4" data-cleo-access>
      <div className="flex items-center gap-3">
        <CleoAvatar />
        <div className="min-w-0">
          <h2 className="text-base font-semibold">Who has Cleo</h2>
          <p className="text-[12px] text-muted-foreground">Cleo is the app's {CLEO_ROLE_LINE.toLowerCase()}, and the only place AI is named to anyone. Switched off, every way in is gone and the server refuses it.</p>
        </div>
      </div>
      {q.isLoading ? (
        <Loader2 className="h-5 w-5 animate-spin" />
      ) : q.error ? (
        <p className="text-[13px] text-destructive">{String((q.error as any)?.message ?? q.error)}</p>
      ) : (
        <div className="divide-y divide-border/60">
          <div className="flex items-center justify-between gap-3 py-2.5">
            <div className="min-w-0">
              <div className="text-[15px]">Admins</div>
              <div className="text-[12px] text-muted-foreground">Always on.</div>
            </div>
            <Switch checked disabled aria-label="Cleo for admins" />
          </div>
          {row("finance", "Finance login", "Its own Cleo for the books and payments, read-only like the rest of its access.")}
          {row("coach", "Coaches", "Their own Cleo, limited to what their login sees: their clients, never money. Changes go to you for approval.")}
        </div>
      )}
      <p className="pt-1 text-[12px] text-muted-foreground">Clients and members: no Cleo. A version for them would need its own data limits, safety rules and credits before it could be released.</p>
    </Card>
  );
}
