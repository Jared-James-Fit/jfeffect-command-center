import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useMyBusiness } from "@/lib/coach-shell/use-my-business";
import { addBusinessCoachFn, listBusinessTeamFn, setBusinessMemberFn, setAdditionalCoachFn, transferClientFn } from "@/lib/coach-shell/business.functions";

const PERMS: Array<[string, string]> = [
  ["clients.view_all", "See every client"], ["clients.manage", "Move clients between coaches"], ["clients.invite", "Invite clients"],
  ["members.manage", "Manage the team"], ["templates.manage", "Manage shared templates"],
];

/** Coach → My business: the team, their roles and permissions, and who coaches each client. */
export function MyBusinessPage() {
  const biz = useMyBusiness();
  const qc = useQueryClient();
  const b = biz.data;
  const canTeam = !!b?.permissions?.["members.manage"];
  const canClients = !!b?.permissions?.["clients.manage"];
  const team = useQuery({ queryKey: ["business-team", b?.org_id], enabled: !!b && b.kind !== "jf_effect" && (canTeam || canClients), queryFn: () => listBusinessTeamFn() });
  const refresh = () => qc.invalidateQueries({ queryKey: ["business-team"] });
  const [name, setName] = useState(""); const [email, setEmail] = useState(""); const [link, setLink] = useState("");
  const add = useMutation({
    mutationFn: () => addBusinessCoachFn({ data: { fullName: name, email, redirectTo: `${window.location.origin}/setup` } }),
    onSuccess: (r) => { setLink(r.url); setName(""); setEmail(""); refresh(); toast.success("Coach added"); },
    onError: (e: Error) => toast.error(e.message),
  });
  const member = useMutation({ mutationFn: (v: { userId: string; role?: "admin" | "coach"; permissions?: Record<string, boolean> }) => setBusinessMemberFn({ data: { orgId: b!.org_id, ...v } }), onSuccess: refresh, onError: (e: Error) => toast.error(e.message) });
  const move = useMutation({ mutationFn: (v: { clientId: string; toCoach: string }) => transferClientFn({ data: { ...v, keepPrevious: false } }), onSuccess: () => { refresh(); toast.success("Client moved"); }, onError: (e: Error) => toast.error(e.message) });
  const also = useMutation({ mutationFn: (v: { clientId: string; coachId: string }) => setAdditionalCoachFn({ data: { ...v, on: true } }), onSuccess: () => { refresh(); toast.success("Coach added to the client"); }, onError: (e: Error) => toast.error(e.message) });

  if (biz.isLoading) return <p className="p-4 text-[13px] text-muted-foreground">Loading…</p>;
  if (!b || b.kind === "jf_effect") return <Card className="m-4 p-4 text-[13px] text-muted-foreground">There's no business to manage here.</Card>;
  const t = team.data;
  const activeCoaches = (t?.coaches ?? []).filter((c: any) => c.status === "Active" && !c.archived);
  return (
    <div className="space-y-4 p-4">
      <Card className="p-4">
        <h2 className="text-[16px] font-semibold">{b.name}</h2>
        <p className="text-[13px] text-muted-foreground">{b.members} on the team · you're {b.role}</p>
      </Card>
      {canTeam && t && (
        <Card className="space-y-3 p-4">
          <h3 className="text-[16px] font-semibold">Team</h3>
          {t.coaches.filter((c: any) => !c.archived).map((c: any) => {
            const m = t.members.find((x: any) => x.user_id === c.user_id);
            const owner = m?.role === "owner";
            return (
              <div key={c.id} className="space-y-2 border-t pt-3 first:border-0 first:pt-0">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0"><p className="truncate text-[14px] font-medium">{c.full_name}</p><p className="truncate text-[12px] text-muted-foreground">{c.email} · {c.status}</p></div>
                  <span className="text-[12px] text-muted-foreground">{m?.role ?? "invited"}</span>
                </div>
                {m && !owner && (
                  <div className="space-y-1">
                    <label className="flex items-center justify-between text-[13px]">Admin <Switch checked={m.role === "admin"} onCheckedChange={(v) => member.mutate({ userId: m.user_id, role: v ? "admin" : "coach" })} /></label>
                    {PERMS.map(([k, label]) => (
                      <label key={k} className="flex items-center justify-between text-[13px]">{label}
                        <Switch checked={!!((m.permissions as any)?.[k] ?? (m.role === "admin" || k === "clients.invite"))}
                          onCheckedChange={(v) => member.mutate({ userId: m.user_id, permissions: { ...((m.permissions as any) ?? {}), [k]: v } })} />
                      </label>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          <div className="space-y-2 border-t pt-3">
            <p className="text-[13px] font-medium">Add a coach</p>
            <Input placeholder="Full name" value={name} onChange={(e) => setName(e.target.value)} />
            <Input placeholder="Email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            <Button variant="outline" loading={add.isPending} disabled={name.trim().length < 2 || !email.includes("@")} onClick={() => add.mutate()}>Add coach</Button>
            {link && <div className="space-y-1"><p className="text-[12px] text-muted-foreground">Send them this one-time setup link:</p><Input readOnly value={link} onFocus={(e) => e.currentTarget.select()} /></div>}
          </div>
        </Card>
      )}
      {canClients && t && (
        <Card className="space-y-2 p-4">
          <h3 className="text-[16px] font-semibold">Clients</h3>
          {t.clients.length === 0 && <p className="text-[13px] text-muted-foreground">No clients yet.</p>}
          {t.clients.map((c: any) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2 first:border-0 first:pt-0">
              <span className="text-[14px]">{c.full_name}</span>
              <div className="flex gap-2">
                <select className="h-9 rounded-lg border bg-background px-2 text-[13px]" value={c.assigned_coach_id ?? ""} onChange={(e) => e.target.value && move.mutate({ clientId: c.id, toCoach: e.target.value })}>
                  <option value="">No coach</option>
                  {activeCoaches.map((co: any) => <option key={co.id} value={co.id}>{co.full_name}</option>)}
                </select>
                <select className="h-9 rounded-lg border bg-background px-2 text-[13px]" value="" onChange={(e) => e.target.value && also.mutate({ clientId: c.id, coachId: e.target.value })}>
                  <option value="">Add coach…</option>
                  {activeCoaches.filter((co: any) => co.id !== c.assigned_coach_id).map((co: any) => <option key={co.id} value={co.id}>{co.full_name}</option>)}
                </select>
              </div>
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
