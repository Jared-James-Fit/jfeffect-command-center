import { AccountProfileSettings } from "@/components/account-profile-settings";
import { STAFF_IDENTITY_REFRESH_MS } from "@/lib/staff-identity";
import { TeamLifecycleMenu } from "@/components/account/team-lifecycle-menu";
import { listTeam } from "@/lib/staff-invites.functions";
import { AccountOnboarding } from "@/components/account/account-onboarding";
import { createFileRoute, Link, useParams } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClientNameLink } from "@/components/clients/client-name-link";
import { useMemo, useState } from "react";
import { TeamProfilePhoto } from "@/components/account/team-profile-photo";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Search, UserPlus, UserMinus, Eye } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { assignClientToCoach, setCoachStatus } from "@/lib/coaches.functions";
import { useAuth } from "@/lib/auth";
import { UserAvatar } from "@/components/user-avatar";
import { CoachAccessRecord } from "@/components/admin/coach-access-record";
export const Route = createFileRoute("/_authenticated/admin/coaches/$id")({
  component: CoachDetailPage,
});

function CoachDetailPage() {
  const { id } = useParams({ from: "/_authenticated/admin/coaches/$id" });
  const { role, viewOnly, user } = useAuth();
  const canManage = role === "admin" && !viewOnly;
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const assignFn = useServerFn(assignClientToCoach);
  const statusFn = useServerFn(setCoachStatus);

  const getTeam = useServerFn(listTeam);
  const team = useQuery({ queryKey: ["team-access"], queryFn: () => getTeam(), enabled: canManage, refetchInterval: STAFF_IDENTITY_REFRESH_MS, refetchIntervalInBackground: false });
  const { data: coach, isError, refetch } = useQuery({
    enabled: canManage,
    queryKey: ["coach", id],
    refetchInterval: STAFF_IDENTITY_REFRESH_MS,
    refetchIntervalInBackground: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("coaches").select("*").eq("id", id).single();
      if (error) throw error;
      return data;
    },
  });

  const { data: allClients = [] } = useQuery({
    queryKey: ["clients-assignable"],
    enabled: canManage,
    queryFn: async () => {
      const { data } = await supabase.from("clients")
        .select("id, full_name, email, status, assigned_coach_id, profile_picture_url")
        .eq("archived", false)
        .order("full_name");
      return data ?? [];
    },
  });

  const assigned = allClients.filter((c) => c.assigned_coach_id === id);
  const unassignedOrOther = allClients.filter((c) => c.assigned_coach_id !== id);
  const filteredOther = useMemo(() => {
    if (!search.trim()) return unassignedOrOther.slice(0, 20);
    const q = search.toLowerCase();
    return unassignedOrOther.filter((c) =>
      c.full_name?.toLowerCase().includes(q) || c.email?.toLowerCase().includes(q),
    ).slice(0, 20);
  }, [unassignedOrOther, search]);

  const assign = async (clientId: string) => {
    try {
      await assignFn({ data: { clientId, coachId: id } });
      toast.success("Client assigned");
      qc.invalidateQueries({ queryKey: ["clients-assignable"] });
      qc.invalidateQueries({ queryKey: ["clients"] });
      qc.invalidateQueries({ queryKey: ["coach-access-record"] });
    } catch (e: any) { toast.error(e?.message ?? "Failed"); }
  };

  const unassign = async (clientId: string) => {
    try {
      await assignFn({ data: { clientId, coachId: null } });
      toast.success("Client unassigned");
      qc.invalidateQueries({ queryKey: ["clients-assignable"] });
      qc.invalidateQueries({ queryKey: ["clients"] });
      qc.invalidateQueries({ queryKey: ["coach-access-record"] });
    } catch (e: any) { toast.error(e?.message ?? "Failed"); }
  };

  const changeStatus = async (status: string) => {
    try {
      await statusFn({ data: { coachId: id, status: status as any } });
      toast.success("Status updated");
      qc.invalidateQueries({ queryKey: ["coach", id] });
      qc.invalidateQueries({ queryKey: ["coaches"] });
      qc.invalidateQueries({ queryKey: ["coach-access-record"] });
    } catch (e: any) { toast.error(e?.message ?? "Failed"); }
  };

  if (!canManage) return <div className="p-8 text-sm text-muted-foreground">Admin access required.</div>;
  if (isError) return <div className="space-y-2 p-6 text-sm"><p>This coaching profile could not be loaded.</p><Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button> <Button asChild variant="ghost"><Link to="/admin/coaches">Back to team</Link></Button></div>;
  if (!coach) return <div className="p-8 text-sm text-muted-foreground">Loading coach…</div>;
  if (coach.archived || coach.status === "Archived" || coach.status === "Deleted") return (
    <div className="space-y-2 p-6"><p className="text-sm">This coaching profile is no longer active.</p>
      <Button asChild variant="outline" size="sm"><Link to="/admin/coaches">Back to team</Link></Button></div>
  );
  const protectedAccount = !!coach.user_id && (!team.isSuccess || user?.id === coach.user_id || !!team.data.members.find(m => m.user_id === coach.user_id)?.owner);

  return (
    <>
      <PageHeader
        backTo="/admin/coaches"
        backLabel="Back to Team"
        breadcrumbs={[{ label: "Team", to: "/admin/coaches" }, { label: coach.full_name }]}
        title={
          <span className="flex items-center gap-3">
            <UserAvatar src={coach.profile_picture_url} name={coach.full_name} size={44} />
            <span>{coach.full_name}</span>
          </span>
        }
        subtitle={coach.email}
        actions={
          <div className="flex items-center gap-2">
            {coach.status === "Active" && !protectedAccount && (
              <Button asChild variant="outline" size="sm">
                <Link to="/admin/clients" search={{ kind: "clients", coachId: id, service: "all", page: 1, lifecycle: "active" }}>
                  <Eye className="mr-1.5 h-4 w-4" aria-hidden />View roster
                </Link>
              </Button>
            )}
            <TeamLifecycleMenu target={{ kind: "coach", id }} name={coach.full_name || "Coach"} protectedAccount={protectedAccount} />
          </div>
        }
      />
      <div className="grid gap-4 p-6 md:grid-cols-3 md:p-8">
        <Card className="p-5 md:col-span-3">
          <AccountOnboarding kind="coach" id={id} onChanged={() => {
            void qc.invalidateQueries({ queryKey: ["coach", id] });
            void qc.invalidateQueries({ queryKey: ["coaches"] });
          }} />
        </Card>
        <Card className="p-5">
          <h3 className="text-xs uppercase tracking-widest text-muted-foreground">Profile</h3>
          <div className="mt-3">
            {coach.user_id && coach.status === "Active" ? <AccountProfileSettings title="Profile details" targetUserId={coach.user_id} onChanged={() => { void qc.invalidateQueries({ queryKey: ["coach", id] }); }} /> : <TeamProfilePhoto kind="coach" id={id} name={coach.full_name} src={coach.profile_picture_url}
              onChanged={() => qc.invalidateQueries({ queryKey: ["coach", id] })} />}
          </div>
          <div className="mt-4 space-y-2 text-sm">
            <div><span className="text-muted-foreground">Name: </span>{coach.full_name}</div>
            <div><span className="text-muted-foreground">Email: </span>{coach.email}</div>
            {coach.phone ? <div><span className="text-muted-foreground">Phone: </span>{coach.phone}</div> : null}
            <div><span className="text-muted-foreground">Started: </span>{coach.start_date ?? "—"}</div>
            <div><span className="text-muted-foreground">Last login: </span>{coach.last_login_at ? new Date(coach.last_login_at).toLocaleString() : "—"}</div>
          </div>
        </Card>
        <Card className="p-5">
          <h3 className="text-xs uppercase tracking-widest text-muted-foreground">Status</h3>
          <div className="mt-3">
            <Badge variant="outline">{coach.status}</Badge>
          </div>
          <div className="mt-3">
            <Select value={coach.status} onValueChange={changeStatus} disabled={protectedAccount}>
              <SelectTrigger><SelectValue /></SelectTrigger>
              <SelectContent>
                {["Active", "Inactive", "Pending Invite", "Suspended"].map((s) => (
                  <SelectItem key={s} value={s}>{s}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <p className="mt-3 text-[13px] text-muted-foreground" data-coach-status-note>
            Only Active can coach. Anything else takes their coach access away at once, and Active gives it back.
          </p>
        </Card>
        <Card className="p-5">
          <h3 className="text-xs uppercase tracking-widest text-muted-foreground">Workload</h3>
          <div className="mt-3 flex gap-4">
            <div><div className="text-2xl font-bold">{assigned.length}</div><div className="text-xs uppercase text-muted-foreground">Clients</div></div>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 p-6 md:grid-cols-2 md:p-8">
        <Card className="p-5">
          <h3 className="mb-3 text-sm font-bold">Assigned clients ({assigned.length})</h3>
          {assigned.length === 0 ? (
            <p className="text-xs text-muted-foreground">No clients assigned to this coach yet.</p>
          ) : (
            <ul className="space-y-2">
              {assigned.map((c) => (
                <li key={c.id} className="flex items-center justify-between rounded-md border border-border p-2">
                <div className="flex items-center gap-2 min-w-0">
                  <UserAvatar src={(c as any).profile_picture_url} name={c.full_name} size={32} />
                  <div className="min-w-0">
                    <ClientNameLink clientId={c.id} className="text-sm font-semibold hover:underline truncate block">{c.full_name}</ClientNameLink>
                    <div className="text-[11px] text-muted-foreground truncate">{c.email}</div>
                  </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => unassign(c.id)}>
                    <UserMinus className="mr-1 h-3 w-3" />Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card className="p-5">
          <h3 className="mb-3 text-sm font-bold">Assign clients</h3>
          <div className="relative mb-3">
            <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input placeholder="Search clients…" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <ul className="space-y-2 max-h-96 overflow-auto">
            {filteredOther.map((c) => (
              <li key={c.id} className="flex items-center justify-between rounded-md border border-border p-2">
                <div className="flex items-center gap-2 min-w-0">
                  <UserAvatar src={(c as any).profile_picture_url} name={c.full_name} size={32} />
                  <div className="min-w-0">
                    <div className="text-sm font-semibold truncate">{c.full_name}</div>
                    <div className="text-[11px] text-muted-foreground truncate">
                      {c.email}{c.assigned_coach_id ? " · currently assigned to another coach" : ""}
                    </div>
                  </div>
                </div>
                <Button size="sm" onClick={() => assign(c.id)}>
                  <UserPlus className="mr-1 h-3 w-3" />Assign
                </Button>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <div className="px-6 pb-8 md:px-8">
        <CoachAccessRecord coachId={coach.id} userId={coach.user_id ?? null} />
      </div>
    </>
  );
}