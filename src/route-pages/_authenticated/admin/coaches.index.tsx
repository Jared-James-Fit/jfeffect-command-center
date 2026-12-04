import { Link, useNavigate } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { PageHeader } from "@/components/app-shell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { AddTeamAccountDialog } from "@/components/account/add-team-account-dialog";
import { onboardingSummary, type PreparedAccount } from "@/lib/account-onboarding";
import { Plus, Users, MessageCircle, Video, ClipboardCheck, Mail } from "lucide-react";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import { inviteCoach, getCoachSetupLink } from "@/lib/coaches.functions";
import { useAuth } from "@/lib/auth";

export function CoachesRedirect() {
  const navigate = useNavigate();
  useEffect(() => {
    navigate({ to: "/admin/team", search: { tab: "people" } as any, replace: true });
  }, [navigate]);
  return null;
}

function statusTone(s: string) {
  switch (s) {
    case "Active": return "bg-success/15 text-success border-success/30";
    case "Pending Invite": return "bg-warning/15 text-warning border-warning/30";
    case "Suspended": return "bg-destructive/15 text-destructive border-destructive/30";
    case "Inactive": return "bg-muted text-muted-foreground border-border";
    default: return "bg-muted text-muted-foreground border-border";
  }
}

export function CoachesPage({ embedded = false, openAddCoach = false, onAddCoachHandled }: { embedded?: boolean; openAddCoach?: boolean; onAddCoachHandled?: () => void } = {}) {
  const { role } = useAuth();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const inviteFn = useServerFn(inviteCoach);
  const linkFn = useServerFn(getCoachSetupLink);

  useEffect(() => {
    if (role === "admin" && openAddCoach) {
      setOpen(true);
      onAddCoachHandled?.();
    }
  }, [role, openAddCoach, onAddCoachHandled]);

  const { data: coaches = [], isLoading } = useQuery({
    queryKey: ["coaches"],
    enabled: role === "admin",
    queryFn: async () => {
      const { data, error } = await supabase.from("coaches").select("*").order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });

  const { data: clients = [] } = useQuery({
    queryKey: ["clients-for-coach-workload"],
    enabled: role === "admin",
    queryFn: async () => {
      const { data } = await supabase.from("clients")
        .select("id, assigned_coach_id, status, archived")
        .eq("archived", false);
      return data ?? [];
    },
  });

  if (role !== "admin") {
    return (
      <div className="p-8 text-sm text-muted-foreground">
        This section is only available to the owner / full admin.
      </div>
    );
  }

  const workloadFor = (coachId: string) => {
    const assigned = clients.filter((c) => c.assigned_coach_id === coachId);
    return {
      total: assigned.length,
      active: assigned.filter((c) => c.status === "Active" || c.status === "New Client").length,
      attention: assigned.filter((c) => c.status === "Needs Attention" || c.status === "Check-In Overdue").length,
    };
  };

  const copyLink = async (coachId: string) => {
    const t = toast.loading("Generating setup link…");
    try {
      const { url } = await linkFn({ data: { coachId, redirectTo: `${window.location.origin}/setup` } });
      await navigator.clipboard.writeText(url);
      toast.success("Setup link copied to clipboard", { id: t });
    } catch (e: any) {
      toast.error(e?.message ?? "Failed", { id: t });
    }
  };

  const resendInvite = async (coachId: string) => {
    const t = toast.loading("Sending invite…");
    try {
      await inviteFn({ data: { coachId, redirectTo: `${window.location.origin}/setup` } });
      toast.success("Invite sent", { id: t });
    } catch (e: any) {
      toast.error(e?.message ?? "Failed to send invite", { id: t });
    }
  };

  const addCoachAction = (
    <Button className="bg-primary" onClick={() => setOpen(true)}><Plus className="mr-2 h-4 w-4" />Add coach</Button>
  );

  return (
    <>
      <AddTeamAccountDialog kind="coach" open={open} onOpenChange={setOpen} onCreated={() => { void qc.invalidateQueries({ queryKey: ["coaches"] }); }} />
      {!embedded && <PageHeader
        title="Coaches"
        subtitle="Manage your coaching team. Only the owner can access this section."
        actions={
          addCoachAction
        }
      />}
      <div className="space-y-3 p-6 md:p-8">
        {embedded && <div className="flex justify-end">{addCoachAction}</div>}
        {isLoading ? (
          <Card className="p-6 text-sm text-muted-foreground">Loading coaches…</Card>
        ) : coaches.length === 0 ? (
          <Card className="p-8 text-center">
            <Users className="mx-auto h-8 w-8 text-muted-foreground" />
            <p className="mt-3 text-sm font-semibold">No coaches yet</p>
            <p className="text-xs text-muted-foreground">Add your first coach to start delegating client work.</p>
          </Card>
        ) : coaches.map((c) => {
          const w = workloadFor(c.id);
          const setup = c.onboarding as PreparedAccount | null;
          const { status: onboarding } = onboardingSummary({
            kind: "coach", email: c.email, phone: c.phone,
            active: !!(setup?.activatedAt || (c.user_id && c.status !== "Pending Invite")),
            pending: !!(setup?.key || (!setup && c.status === "Pending Invite")),
          });
          return (
            <Card key={c.id} className="flex flex-col gap-4 p-5 md:flex-row md:items-center md:justify-between">
              <div className="flex items-start gap-4">
                <div className="grid h-12 w-12 place-items-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
                  {c.full_name?.split(" ").map((s) => s[0]).join("").slice(0, 2).toUpperCase()}
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <Link to="/admin/coaches/$id" params={{ id: c.id }} className="text-sm font-bold hover:underline">{c.full_name}</Link>
                    <Badge variant="outline" className={statusTone(c.status)}>{c.status}</Badge>
                    {c.archived ? <Badge variant="outline">Archived</Badge> : null}
                    {onboarding !== "Active" && <Badge variant="outline">{onboarding}</Badge>}
                  </div>
                  <div className="text-xs text-muted-foreground">{c.email}{c.phone ? ` · ${c.phone}` : ""}</div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <div className="text-center">
                  <div className="text-lg font-bold">{w.total}</div>
                  <div className="uppercase tracking-wider text-muted-foreground">Clients</div>
                </div>
                <div className="text-center">
                  <div className="text-lg font-bold text-success">{w.active}</div>
                  <div className="uppercase tracking-wider text-muted-foreground">Active</div>
                </div>
                <div className="text-center">
                  <div className="text-lg font-bold text-warning">{w.attention}</div>
                  <div className="uppercase tracking-wider text-muted-foreground">Attention</div>
                </div>
                <div className="flex gap-2">
                  {!setup && c.status === "Pending Invite" ? (
                    <>
                      <Button size="sm" variant="outline" onClick={() => resendInvite(c.id)}>
                        <Mail className="mr-2 h-3 w-3" />Send invite
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => copyLink(c.id)}>Copy link</Button>
                    </>
                  ) : null}
                  <Link to="/admin/coaches/$id" params={{ id: c.id }}>
                    <Button size="sm">Manage account</Button>
                  </Link>
                </div>
              </div>
            </Card>
          );
        })}
      </div>
    </>
  );
}