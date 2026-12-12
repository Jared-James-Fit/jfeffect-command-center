import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Eye, Loader2, Search, UserMinus, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";
import { listTeam } from "@/lib/staff-invites.functions";
import { assignClientToCoach, setCoachStatus } from "@/lib/coaches.functions";
import { startCoachPovFn, endCoachPovFn } from "@/lib/pov/coach-pov-session.functions";
import { startCoachPreviewFn } from "@/lib/account-onboarding.functions";
import { enterCoachPov } from "@/lib/pov/coach-pov-browser";
import { onboardingSummary, setupBehindPreview, type PreparedAccount } from "@/lib/account-onboarding";
import { AccountOnboarding } from "@/components/account/account-onboarding";
import { TeamLifecycleMenu } from "@/components/account/team-lifecycle-menu";
import { TeamProfilePhoto } from "@/components/account/team-profile-photo";
import { CoachAccessRecord } from "@/components/admin/coach-access-record";
import { ClientNameLink } from "@/components/clients/client-name-link";
import { WorkspaceIdentityHeader } from "@/components/workspace/WorkspaceIdentityHeader";
import { UserAvatar } from "@/components/user-avatar";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

type CoachTab = "summary" | "clients" | "details" | "record";
const TABS: [CoachTab, string][] = [["summary", "Summary"], ["clients", "Clients"], ["details", "Details"], ["record", "History"]];
const ACTIVE_CLIENT = new Set(["Active", "New Client"]);
const ATTENTION = new Set(["Needs Attention", "Check-In Overdue"]);

/** Opens a coach's own account (coach POV); the server re-checks every rule. */
export function useViewAsCoach() {
  const { user } = useAuth();
  const openPov = useServerFn(startCoachPovFn);
  const closePov = useServerFn(endCoachPovFn);
  const preview = useServerFn(startCoachPreviewFn);
  const qc = useQueryClient();
  const [working, setWorking] = useState("");
  /** `noLogin`: the coach hasn't set up yet, so View as opens on a preview login first. */
  const viewCoach = async (coachId: string, noLogin = false) => {
    if (working || !user?.id) return;
    setWorking(coachId);
    let opened: string | undefined;
    try {
      if (noLogin) {
        await preview({ data: { coachId } });
        void qc.invalidateQueries({ queryKey: ["coaches"] });
        void qc.invalidateQueries({ queryKey: ["coach", coachId] });
      }
      const grant = await openPov({ data: { coachId } });
      opened = grant.id;
      enterCoachPov(grant, user.id);
    } catch (error) {
      if (opened) void closePov({ data: { sessionId: opened } }).catch(() => {});
      toast.error(error instanceof Error ? error.message : "Could not open coach POV.");
    } finally {
      setWorking("");
    }
  };
  return { viewCoach, working };
}

/**
 * A coach's profile, read like a client's: one full-screen workspace with the
 * identity header (View as when they have a login of their own), and tabs for
 * what an owner reads about a coach: where their access stands, their
 * clients, their details and the record of changes. Shared by the Team list's
 * overlay and the /admin/coaches/$id page.
 */
export function CoachWorkspace({ coachId, onClose }: { coachId: string; onClose?: () => void }) {
  const { role, viewOnly, user } = useAuth();
  const canManage = role === "admin" && !viewOnly;
  const qc = useQueryClient();
  const [tab, setTab] = useState<CoachTab>("summary");
  const [search, setSearch] = useState("");
  const assignFn = useServerFn(assignClientToCoach);
  const statusFn = useServerFn(setCoachStatus);
  const getTeam = useServerFn(listTeam);
  const { viewCoach, working } = useViewAsCoach();

  const team = useQuery({ queryKey: ["team-access"], queryFn: () => getTeam(), enabled: canManage });
  const { data: coach, isError, refetch } = useQuery({
    enabled: canManage,
    queryKey: ["coach", coachId],
    queryFn: async () => {
      const { data, error } = await supabase.from("coaches").select("*").eq("id", coachId).single();
      if (error) throw error;
      return data;
    },
  });
  const { data: allClients = [] } = useQuery({
    queryKey: ["clients-assignable"],
    enabled: canManage,
    queryFn: async () => {
      const { data } = await supabase.from("clients")
        .select("id, full_name, email, status, service_tier, assigned_coach_id, profile_picture_url")
        .eq("archived", false)
        .order("full_name");
      return data ?? [];
    },
  });

  // a coach's roster is their coaching clients (a member never has a coach)
  const assigned = allClients.filter((c) => c.assigned_coach_id === coachId && c.service_tier === "coaching");
  const others = allClients.filter((c) => !assigned.includes(c));
  const filteredOther = useMemo(() => {
    if (!search.trim()) return others.slice(0, 20);
    const q = search.toLowerCase();
    return others.filter((c) => c.full_name?.toLowerCase().includes(q) || c.email?.toLowerCase().includes(q)).slice(0, 20);
  }, [others, search]);

  const refreshClients = () => {
    qc.invalidateQueries({ queryKey: ["clients-assignable"] });
    qc.invalidateQueries({ queryKey: ["clients"] });
    qc.invalidateQueries({ queryKey: ["clients-directory"] });
    qc.invalidateQueries({ queryKey: ["clients-for-coach-workload"] });
    qc.invalidateQueries({ queryKey: ["coach-access-record"] });
  };
  const assign = async (clientId: string, to: string | null) => {
    try {
      await assignFn({ data: { clientId, coachId: to } });
      toast.success(to ? "Now their coaching client" : "Client unassigned");
      refreshClients();
    } catch (e: any) { toast.error(e?.message ?? "Failed"); }
  };
  const changeStatus = async (status: string) => {
    try {
      await statusFn({ data: { coachId, status: status as any } });
      toast.success("Status updated");
      qc.invalidateQueries({ queryKey: ["coach", coachId] });
      qc.invalidateQueries({ queryKey: ["coaches"] });
      qc.invalidateQueries({ queryKey: ["coach-access-record"] });
    } catch (e: any) { toast.error(e?.message ?? "Failed"); }
  };
  const refreshCoach = () => {
    void qc.invalidateQueries({ queryKey: ["coach", coachId] });
    void qc.invalidateQueries({ queryKey: ["coaches"] });
  };

  if (!canManage) return <div className="p-6 text-sm text-muted-foreground">Admin access required.</div>;
  if (isError) return (
    <div className="space-y-2 p-6 text-sm">
      <p>This coaching profile could not be loaded.</p>
      <Button variant="outline" size="sm" onClick={() => void refetch()}>Try again</Button>
    </div>
  );
  if (!coach) return <div className="p-6 text-sm text-muted-foreground">Loading coach…</div>;
  if (coach.archived || coach.status === "Archived" || coach.status === "Deleted") return (
    <div className="space-y-2 p-6"><p className="text-sm">This coaching profile is no longer active.</p></div>
  );

  // A View as preview holds the login slot until the coach sets up; read past it.
  const previewing = !!(coach.onboarding as PreparedAccount | null)?.testLogin?.preview;
  const ownLogin = previewing ? null : coach.user_id;
  const member = ownLogin ? team.data?.members.find((m) => m.user_id === ownLogin) : undefined;
  const protectedAccount = !!ownLogin && (!team.isSuccess || user?.id === ownLogin || !!member?.owner);
  const roles = member?.roles ?? ["coach"];
  // Mirrors the Team list. Before they set up, View as opens on a preview login (the server checks again).
  const canViewAs = coach.status === "Active" && !protectedAccount &&
    !roles.some((r) => r === "admin" || r === "finance" || r === "media_manager");
  const setup = setupBehindPreview(coach.onboarding as PreparedAccount | null);
  const access = onboardingSummary({
    kind: "coach",
    email: coach.email,
    phone: coach.phone,
    active: !!(setup?.activatedAt || (ownLogin && coach.status !== "Pending Invite")),
    pending: !!(setup?.key || (!setup && coach.status === "Pending Invite")),
  });
  const activeClients = assigned.filter((c) => ACTIVE_CLIENT.has(c.status ?? "")).length;
  const attention = assigned.filter((c) => ATTENTION.has(c.status ?? "")).length;
  const fmt = (v?: string | null) => (v ? new Date(v).toLocaleString() : "Never");
  const first = coach.full_name?.split(" ")[0] || "the coach";

  const clientRow = (c: (typeof allClients)[number], action: React.ReactNode, note?: string) => (
    <li key={c.id} className="flex items-center justify-between gap-2 py-2">
      <div className="flex min-w-0 items-center gap-2.5">
        <UserAvatar src={(c as any).profile_picture_url} name={c.full_name} size={36} />
        <div className="min-w-0">
          {c.assigned_coach_id === coachId
            ? <ClientNameLink clientId={c.id} className="block truncate text-sm font-semibold hover:underline">{c.full_name}</ClientNameLink>
            : <div className="truncate text-sm font-semibold">{c.full_name}</div>}
          <div className="truncate text-[12px] text-muted-foreground">{note ?? c.status}</div>
        </div>
      </div>
      {action}
    </li>
  );

  return (
    <>
      <WorkspaceIdentityHeader
        identity={{
          avatarUrl: coach.profile_picture_url,
          name: coach.full_name || "Coach",
          badges: [
            { label: "Coach" },
            ...(access.status === "Active"
              ? coach.status === "Active" ? [] : [{ label: coach.status, tone: "warn" as const }]
              : [{ label: access.status, tone: "warn" as const }]),
          ],
          meta: [coach.email || "No email yet"],
        }}
        onClose={onClose}
        primaryAction={canViewAs ? (
          <Button variant="outline" size="sm" className="h-10 gap-1.5 px-2.5 sm:h-8 sm:px-3" disabled={!!working}
            aria-label={`View as ${coach.full_name}`} onClick={() => void viewCoach(coach.id, !coach.user_id)} data-coach-view-as>
            {working ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
            <span className="hidden sm:inline">View as</span>
          </Button>
        ) : undefined}
        moreMenu={<TeamLifecycleMenu target={{ kind: "coach", id: coach.id }} name={coach.full_name || "Coach"} protectedAccount={protectedAccount} />}
      />
      <div className="mx-auto w-full max-w-5xl px-3 py-3 md:px-6 md:py-4" data-coach-workspace>
        <nav aria-label="Coach workspace" className="mb-4 flex gap-1 overflow-x-auto border-b border-border">
          {TABS.map(([id, label]) => (
            <button key={id} type="button" onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined}
              className={cn("h-11 shrink-0 border-b-2 px-3 text-[15px]", tab === id ? "border-foreground font-semibold text-foreground" : "border-transparent text-muted-foreground")}>
              {label}{id === "clients" ? ` ${assigned.length}` : ""}
            </button>
          ))}
        </nav>

        {tab === "summary" && (
          <div className="space-y-4">
            {/* Access first: inviting them, or a test login to try their account before they're in. */}
            <Card className="p-4" data-coach-access-setup>
              <AccountOnboarding kind="coach" id={coach.id} onChanged={refreshCoach} />
              {coach.status === "Active" && !ownLogin && (
                <p className="mt-3 text-[13px] text-muted-foreground">
                  Use View as to open {first}’s account now, before {first} has signed in.
                </p>
              )}
            </Card>
            <div className="grid grid-cols-3 gap-2">
              {[
                ["Clients", assigned.length],
                ["Active", activeClients],
                ["Need attention", attention],
              ].map(([label, n]) => (
                <button key={label as string} type="button" onClick={() => setTab("clients")} className="rounded-2xl border border-border bg-card p-3 text-left">
                  <div className="text-2xl font-bold tabular-nums">{n}</div>
                  <div className="text-[12px] text-muted-foreground">{label}</div>
                </button>
              ))}
            </div>
            <Card className="p-4">
              <dl className="grid gap-3 text-sm sm:grid-cols-2">
                <div><dt className="text-xs text-muted-foreground">Account</dt><dd>{access.status === "Active" ? `Signed in · last ${fmt(coach.last_login_at)}` : access.status}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Coaching status</dt><dd>{coach.status}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Started</dt><dd>{coach.start_date ?? "Not set"}</dd></div>
                <div><dt className="text-xs text-muted-foreground">Contact</dt><dd className="break-words">{[coach.email, coach.phone].filter(Boolean).join(" · ") || "None yet"}</dd></div>
              </dl>
            </Card>
            {coach.status === "Active" && !protectedAccount && assigned.length > 0 && (
              <Button asChild variant="outline" className="w-full sm:w-auto">
                <Link to="/admin/clients" search={{ kind: "clients", coachId: coach.id, service: "all", page: 1, lifecycle: "active" } as any}>
                  Open {coach.full_name?.split(" ")[0] || "their"}'s client roster
                </Link>
              </Button>
            )}
          </div>
        )}

        {tab === "clients" && (
          <div className="grid gap-4 md:grid-cols-2">
            <Card className="p-4">
              <h3 className="mb-1 text-sm font-semibold">Assigned clients ({assigned.length})</h3>
              {assigned.length === 0
                ? <p className="text-[13px] text-muted-foreground">No clients assigned yet.</p>
                : <ul className="divide-y divide-border">{assigned.map((c) => clientRow(c,
                    <Button size="sm" variant="ghost" onClick={() => void assign(c.id, null)}><UserMinus className="mr-1 h-3.5 w-3.5" />Remove</Button>))}</ul>}
            </Card>
            <Card className="p-4">
              <h3 className="mb-3 text-sm font-semibold">Assign clients</h3>
              <div className="relative mb-2">
                <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input placeholder="Search clients…" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              <ul className="max-h-96 divide-y divide-border overflow-auto">
                {filteredOther.map((c) => clientRow(c,
                  <Button size="sm" onClick={() => void assign(c.id, coach.id)}><UserPlus className="mr-1 h-3.5 w-3.5" />Assign</Button>,
                  c.service_tier === "self_serve" ? "Member · assigning makes them a coaching client" : c.assigned_coach_id ? "With another coach" : "No coach"))}
              </ul>
            </Card>
          </div>
        )}

        {tab === "details" && (
          <div className="space-y-4">
            <Card className="p-4">
              <TeamProfilePhoto kind="coach" id={coach.id} name={coach.full_name} src={coach.profile_picture_url} onChanged={refreshCoach} />
            </Card>
            <Card className="p-4">
              <h3 className="text-sm font-semibold">Coaching status</h3>
              <div className="mt-3 max-w-xs">
                <Select value={coach.status} onValueChange={changeStatus} disabled={protectedAccount}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {["Active", "Inactive", "Pending Invite", "Suspended"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <p className="mt-3 text-[13px] text-muted-foreground" data-coach-status-note>
                Only Active can coach. Anything else takes their coach access away at once, and Active gives it back.
              </p>
            </Card>
          </div>
        )}

        {tab === "record" && <CoachAccessRecord coachId={coach.id} userId={coach.user_id ?? null} />}
      </div>
    </>
  );
}
