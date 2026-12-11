import { AddTeamAccountDialog } from "@/components/account/add-team-account-dialog";
import { AccountOnboarding } from "@/components/account/account-onboarding";
import { useNavigate } from "@tanstack/react-router";
import { WorkspaceIdentityHeader } from "@/components/workspace";
import { WORKSPACE_CONTAINER_CLASS } from "@/components/workspace/workspace-container";
import { ClientNameLink } from "@/components/clients/client-name-link";
import { TeamDirectory, useTeamCoaches } from "@/components/account/team-directory";
import { useViewAsCoach } from "@/components/account/coach-workspace";
import { useOpenTeamCoach } from "@/lib/open-client-profile";
import { supabase } from "@/integrations/supabase/client";
import { TeamLifecycleMenu } from "@/components/account/team-lifecycle-menu";
import { TeamProfilePhoto } from "@/components/account/team-profile-photo";
import { teamSetupSteps } from "@/lib/team-account-setup";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { resetTeammateTwoStep } from "@/lib/mfa-recovery.functions";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import {
  BookOpenCheck, Check, Copy, Crown, Eye, Link2, Loader2, Lock,
  RefreshCw, Users, X, type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { startTeamPreview } from "@/lib/team-preview";
import {
  getStaffInviteLink, getTeamAccountDetails, linkTeamMemberClient, listTeam, removeStaffRole, resendStaffInvite, revokeStaffInvite,
  type TeamInvite, type TeamMember,
} from "@/lib/staff-invites.functions";
import { ClientLinkDialog } from "@/components/tasks/client-link-dialog";
import { TeamMemberAgreements, TeamMemberAgreementsSummary } from "@/components/requirements/team-requirements";
import {
  STAFF_ROLE_INFO, STAFF_ROLE_ORDER, inviteExpiryLabel, staffRoleLabel,
  type StaffRoleKey,
} from "@/lib/staff-roles";

export function StaffRedirect() {
  const navigate = useNavigate();
  useEffect(() => {
    navigate({ to: "/admin/team", search: { tab: "staff-media" } as any, replace: true });
  }, [navigate]);
  return null;
}

const TEAM_KEY = ["team-access"];

const ROLE_ICON: Record<StaffRoleKey, LucideIcon> = {
  finance: BookOpenCheck,
  coach: Users,
  admin: Crown,
  media_manager: Lock,
};

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function initials(name: string | null | undefined, email?: string | null) {
  const src = (name || email || "?").trim();
  const parts = src.split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? "?") + (parts[1]?.[0] ?? "")).toUpperCase();
}

function RoleBadge({ role, owner }: { role: string; owner?: boolean }) {
  const label = owner && role === "admin" ? "Owner" : staffRoleLabel(role);
  const tone =
    role === "admin" ? "bg-primary/15 text-primary"
    : role === "finance" ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
    : role === "coach" ? "bg-sky-500/15 text-sky-600 dark:text-sky-400"
    : "bg-muted text-muted-foreground";
  return <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold", tone)}>{label}</span>;
}

function Avatar({ text }: { text: string }) {
  return (
    <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-secondary text-sm font-bold text-foreground/80">{text}</div>
  );
}

function deliveryLine(inv: TeamInvite): string {
  const where =
    inv.delivery_method === "messenger" ? `Sent in Messenger${inv.delivery_client_name ? ` to ${inv.delivery_client_name}` : ""}`
    : inv.delivery_method === "sms" ? (inv.delivered_at ? "Sent by email" : "Email didn't send")
    : "Link copied";
  return `${where} · ${inviteExpiryLabel(inv.expires_at)}`;
}

export function StaffPage({ embedded = false, staffDraft, openAddCoach, onAddCoachHandled, openAddPerson, onAddPersonHandled, hideDirectoryAdd = false }: {
  embedded?: boolean;
  staffDraft?: string;
  openAddCoach?: boolean;
  onAddCoachHandled?: () => void;
  openAddPerson?: boolean;
  onAddPersonHandled?: () => void;
  hideDirectoryAdd?: boolean;
} = {}) {
  const navigate = useNavigate();
  const { role, viewOnly } = useAuth();
  const canManage = role === "admin" && !viewOnly;
  const list = useServerFn(listTeam);
  const qc = useQueryClient();
  const team = useQuery({ queryKey: TEAM_KEY, queryFn: () => list() });
  const [adding, setAdding] = useState<"coach" | "staff" | null>(null);
  const [preferredAddKind, setPreferredAddKind] = useState<"coach" | "staff">("coach");
  const [draftId, setDraftId] = useState(staffDraft);
  useEffect(() => { setDraftId(staffDraft); }, [staffDraft]);
  useEffect(() => {
    if (canManage && openAddCoach) {
      setAdding("coach");
      onAddCoachHandled?.();
    }
  }, [canManage, openAddCoach, onAddCoachHandled]);
  useEffect(() => {
    if (canManage && openAddPerson) {
      setAdding(preferredAddKind);
      onAddPersonHandled?.();
    }
  }, [canManage, openAddPerson, onAddPersonHandled, preferredAddKind]);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["coaches"] });
    return qc.invalidateQueries({ queryKey: TEAM_KEY });
  };
  const draft = team.data?.invites.find(invite => invite.id === draftId);
  const closeDraft = () => {
    setDraftId(undefined);
    if (staffDraft) void navigate({ to: "/admin/team", search: { tab: "staff-media" }, replace: true });
  };
  return (
    <div className="space-y-3 p-3 sm:p-4 md:p-6">
      {!embedded && <h1 className="text-2xl font-bold">Team</h1>}
      <TeamDirectory members={team.data?.members ?? []} invites={canManage ? team.data?.invites ?? [] : []}
        onAdd={setAdding} showAdd={!hideDirectoryAdd && !onAddPersonHandled} onAddKindChange={setPreferredAddKind} openDraft={setDraftId} loading={team.isPending} failed={team.isError} retry={() => void team.refetch()} />
      <details className="rounded-xl border border-border px-4">
        <summary className="cursor-pointer py-3 text-sm font-medium">What each role can do</summary>
        <RoleGuide />
      </details>
      {canManage && adding && <AddTeamAccountDialog kind={adding} open onOpenChange={open => { if (!open) setAdding(null); }} onCreated={refresh} openStaff={setDraftId} />}
      {draft && !viewOnly && <Dialog open onOpenChange={(open) => { if (!open) closeDraft(); }}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{[draft.first_name, draft.last_name].filter(Boolean).join(" ") || "Team account"}</DialogTitle>
            <DialogDescription>Team account management</DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <RoleBadge role={draft.role} />
            <TeamLifecycleMenu target={{ kind: "staff", id: draft.id }} name={[draft.first_name, draft.last_name].filter(Boolean).join(" ") || draft.email || "team member"} onChanged={closeDraft} />
          </div>
          <TeamProfilePhoto kind="invite" id={draft.id} name={[draft.first_name, draft.last_name].filter(Boolean).join(" ") || "Team member"} src={draft.avatar_url} onChanged={refresh} />
          {draft.managed ? <>
          <AccountOnboarding kind="staff" id={draft.id} onChanged={refresh} />
          <RoleDetail role={draft.role as StaffRoleKey} />
          {draft.role === "finance" && <Button variant="outline" size="sm" onClick={() => {
            const name = [draft.first_name, draft.last_name].filter(Boolean).join(" ") || "Finance";
            startTeamPreview({ role: "finance", name, userId: null });
            void navigate({ to: "/admin/finance" });
          }}><Eye className="mr-2 h-4 w-4" />Preview Finance access</Button>}
          </> : <PendingInviteCard inv={draft} onChanged={refresh} />}
        </DialogContent>
      </Dialog>}
    </div>
  );
}

function PendingInviteCard({ inv, onChanged }: { inv: TeamInvite; onChanged: () => void }) {
  const resend = useServerFn(resendStaffInvite);
  const revoke = useServerFn(revokeStaffInvite);
  const getLink = useServerFn(getStaffInviteLink);
  const [busy, setBusy] = useState<null | "copy" | "resend" | "revoke">(null);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const name = [inv.first_name, inv.last_name].filter(Boolean).join(" ") || inv.email;
  const expired = inviteExpiryLabel(inv.expires_at) === "Expired";

  async function run(kind: "copy" | "resend" | "revoke") {
    setBusy(kind);
    try {
      if (kind === "copy") {
        const { link } = await getLink({ data: { inviteId: inv.id } });
        if (await copyText(link)) toast.success("Setup link copied");
        else toast.message(link);
      } else if (kind === "resend") {
        const r: any = await resend({ data: { inviteId: inv.id } });
        if (r.delivery?.sent) toast.success(r.delivery.method === "messenger" ? "Sent again in Messenger" : "Sent again by email");
        else {
          const copied = await copyText(r.link);
          toast.success(copied ? "New link copied" : "New link ready");
        }
      } else {
        await revoke({ data: { inviteId: inv.id } });
        toast.success("Invite revoked");
      }
      onChanged();
    } catch (e: any) {
      toast.error(e?.message ?? "Something went wrong");
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="p-3">
      <div className="flex items-start gap-3">
        <Avatar text={initials(name, inv.email)} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate font-semibold">{name}</span>
            <RoleBadge role={inv.role} />
          </div>
          <div className="truncate text-xs text-muted-foreground">{inv.email}</div>
          <div className={cn("mt-1 text-xs", expired ? "text-destructive" : "text-muted-foreground")}>{deliveryLine(inv)}</div>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        <Button size="sm" variant="outline" disabled={!!busy || expired} onClick={() => void run("copy")}>
          {busy === "copy" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Copy className="mr-1.5 h-4 w-4" />} Copy link
        </Button>
        <Button size="sm" variant="outline" disabled={!!busy} onClick={() => void run("resend")}>
          {busy === "resend" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />} Resend
        </Button>
        <Button size="sm" variant="outline" className="text-destructive hover:text-destructive" disabled={!!busy} onClick={() => setConfirmRevoke(true)}>
          <X className="mr-1.5 h-4 w-4" /> Revoke
        </Button>
      </div>
      <AlertDialog open={confirmRevoke} onOpenChange={setConfirmRevoke}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {name}'s invite?</AlertDialogTitle>
            <AlertDialogDescription>The setup link stops working. You can send a new invite any time.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction onClick={() => void run("revoke")}>Revoke</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/** Same overlay and identity header as a client; staff security and athlete data remain separate. */
export function TeamAccountWorkspace({ userId, onClose }: { userId: string; onClose: () => void }) {
  const qc = useQueryClient();
  const list = useServerFn(listTeam);
  const read = useServerFn(getTeamAccountDetails);
  const team = useQuery({ queryKey: TEAM_KEY, queryFn: () => list() });
  const details = useQuery({ queryKey: ["team-account-details", userId], queryFn: () => read({ data: { userId } }), retry: false });
  const [chosenTab, setTab] = useState<string | null>(null);
  const { role, viewOnly } = useAuth();
  const coaches = useTeamCoaches(role === "admin" && !viewOnly);
  const coachLoad = useQuery({
    queryKey: ["clients-for-coach-workload"],
    enabled: role === "admin" && !viewOnly,
    queryFn: async () => {
      const { data, error } = await supabase.from("clients").select("assigned_coach_id,status").eq("archived", false).eq("service_tier", "coaching");
      if (error) throw error;
      return data;
    },
  });
  const member = team.data?.members.find(item => item.user_id === userId);
  const coach = role === "admin" && !viewOnly ? coaches.data?.find(item => item.user_id === userId && !item.archived) : undefined;
  const m = member && { ...member, name: member.name || coach?.full_name || null, avatar_url: member.avatar_url || coach?.profile_picture_url || null };
  const openCoachProfile = useOpenTeamCoach();
  const { viewCoach, working } = useViewAsCoach();
  const refresh = () => { void qc.invalidateQueries({ queryKey: TEAM_KEY }); void qc.invalidateQueries({ queryKey: ["team-account-details", userId] }); };
  if (team.isError || details.isError) return <div className="p-6 space-y-3"><p>Couldn't load this team account.</p><Button onClick={refresh}>Retry</Button></div>;
  if (team.isPending || details.isPending) return <div className="p-6 text-sm text-muted-foreground">Loading account…</div>;
  if (!m || !details.data) return <div className="p-6 text-sm text-muted-foreground">This team account is no longer available.</div>;
  const d = details.data;
  const tab = chosenTab ?? (d.testAccount && role === "admin" && !viewOnly ? "account" : "summary");
  const steps = teamSetupSteps(d);
  // Same rule as the Team list's eye: the coach's own active login, never the owner or another admin's.
  const canViewCoach = !!coach && role === "admin" && !viewOnly && coach.status === "Active" && !!coach.user_id && !m.owner &&
    !m.roles.some(r => r === "admin" || r === "finance" || r === "media_manager");
  const coachClients = coach ? (coachLoad.data ?? []).filter(c => c.assigned_coach_id === coach.id).length : 0;
  const completed = steps.filter(s => s.state === "Completed").length;
  const fmt = (value: string | null) => value ? new Date(value).toLocaleString() : "Not recorded";
  // Team agreements and engagement are the admin's to see and set (never the view-only login's); the owner signs nothing to himself.
  const showAgreements = role === "admin" && !viewOnly && !m.owner;
  const tabs: [string, string][] = [["summary", "Summary"], ["account", "Account details"], ["access", "Roles & access"], ...(showAgreements ? [["agreements", "Agreements"] as [string, string]] : [])];
  const fields = [["Team login", m.email || "Not recorded"], ["Name", m.name || "Not recorded"], ["Phone", d.phone || "Not recorded"], ["Created", fmt(d.createdAt)], ["Last sign-in", fmt(d.lastSignInAt)], ["Email verification", d.emailConfirmed ? "Confirmed" : "Not confirmed"], ["Two-step sign-in", d.twoStepEnrolled == null ? "Check status" : d.twoStepEnrolled ? "Configured" : "Not configured"]];
  return <>
    <WorkspaceIdentityHeader identity={{ avatarUrl: m.avatar_url, name: m.name || m.email || "Team member", badges: [...m.roles.map(r => ({ label: m.owner && r === "admin" ? "Owner" : staffRoleLabel(r) })), ...(d.testAccount ? [{ label: "Test login" }] : [])], meta: d.testAccount ? [] : [m.email] }} onClose={onClose}
      primaryAction={canViewCoach && coach ? (
        <Button variant="outline" size="sm" className="h-10 gap-1.5 px-2.5 sm:h-8 sm:px-3" disabled={!!working} aria-label={`View as ${m.name || "coach"}`} onClick={() => void viewCoach(coach.id)} data-team-view-as>
          {working ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}<span className="hidden sm:inline">View as</span>
        </Button>
      ) : undefined} />
    <div className={cn(WORKSPACE_CONTAINER_CLASS, "px-3 py-3 md:px-6 md:py-4")}>
      <Tabs value={tab} onValueChange={setTab}>
        <div className="mb-4 bg-background" data-team-workspace-tabs>
          <div className="pb-1 text-xs font-medium text-muted-foreground">Workspace</div>
          <nav aria-label="Team account workspace" className="flex gap-1 overflow-x-auto border-b border-border">
            {tabs.map(([id,label]) => <button key={id} type="button" onClick={() => setTab(id)} aria-current={tab === id ? "page" : undefined} className={cn("h-11 shrink-0 border-b-2 px-3 text-[15px]", tab === id ? "border-foreground font-semibold text-foreground" : "border-transparent text-muted-foreground")}>{label}</button>)}
          </nav>
        </div>
        <TabsContent value="summary" className="space-y-4">
          {coach && (
            <Card className="flex flex-wrap items-center justify-between gap-3 p-4" data-team-coaching-card>
              <div><p className="text-xs text-muted-foreground">Coaching</p><p className="text-sm font-semibold">{coachClients} client{coachClients === 1 ? "" : "s"} · {coach.status}</p><p className="text-xs text-muted-foreground">Their clients, assignments and access record.</p></div>
              <Button size="sm" variant="outline" onClick={() => openCoachProfile(coach.id)}>Coaching profile</Button>
            </Card>
          )}
          <Card className="space-y-3 p-4">
            <div><h3 className="text-sm font-semibold">Account setup <span className="font-normal text-muted-foreground">{completed}/{steps.length}</span></h3><p className="text-xs text-muted-foreground">Saved staff account requirements.</p></div>
            <ul className="divide-y divide-border">{steps.map(step => <li key={step.label}><button type="button" onClick={() => setTab(step.tab)} className="flex min-h-10 w-full items-center justify-between gap-3 py-2 text-left text-sm"><span className={cn(step.state === "Completed" && "line-through text-muted-foreground")}>{step.label}</span><span className={cn("shrink-0 text-xs",step.state === "Completed" ? "text-emerald-500" : "text-muted-foreground")}>{step.state === "Completed" ? "✓ Completed" : step.state + " ›"}</span></button></li>)}</ul>
          </Card>
          {showAgreements && <TeamMemberAgreementsSummary userId={m.user_id} name={m.name || m.email || "Team member"} onOpen={() => setTab("agreements")} />}
          <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div><p className="text-xs text-muted-foreground">Linked client account</p><p className="text-sm font-semibold">{m.client?.name || "Not linked"}</p><p className="text-xs text-muted-foreground">Separate login and athlete history.</p></div>
            {m.client ? <Button asChild size="sm" variant="outline"><ClientNameLink clientId={m.client.id}>Open client</ClientNameLink></Button> : <Button size="sm" variant="outline" onClick={() => setTab("account")}>Manage link</Button>}
          </Card>
        </TabsContent>
        <TabsContent value="account" className="space-y-4">
          {role === "admin" && !viewOnly && d.testAccount && <AccountOnboarding {...d.testAccount} onChanged={refresh} />}
          {role === "admin" && !viewOnly && <TeamProfilePhoto kind="member" id={m.user_id} name={m.name || m.email || "Team member"} src={m.avatar_url} onChanged={refresh} />}
          <Card className="p-4"><h3 className="mb-3 text-sm font-semibold">Staff account information</h3><dl className="grid gap-4 text-sm sm:grid-cols-2">{fields.map(([label,value]) => <div key={label} className="min-w-0"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="break-words">{value}</dd></div>)}</dl></Card>
          <Card className="space-y-3 p-4"><h3 className="text-sm font-semibold">Linked client account</h3><ClientAccountLine m={m} onChanged={refresh} />{m.client && <Button asChild variant="outline" size="sm"><ClientNameLink clientId={m.client.id}>Open client</ClientNameLink></Button>}</Card>
        </TabsContent>
        <TabsContent value="access" className="space-y-4">
          {m.roles.map(r => <Card key={r} className="space-y-2 p-4"><RoleBadge role={r} owner={m.owner}/><p className="text-sm text-muted-foreground">{STAFF_ROLE_INFO[r as StaffRoleKey]?.summary}</p><ul className="space-y-1 text-sm">{STAFF_ROLE_INFO[r as StaffRoleKey]?.can.map(item => <li key={item}>✓ {item}</li>)}</ul></Card>)}
          <TeamAccountControls m={m} onChanged={refresh} />
        </TabsContent>
        {showAgreements && (
          <TabsContent value="agreements" className="space-y-4">
            <TeamMemberAgreements userId={m.user_id} name={m.name || m.email || "Team member"} clientId={m.client?.id ?? null} />
          </TabsContent>
        )}
      </Tabs>
    </div>
  </>;
}

function TeamAccountControls({ m, onChanged }: { m: TeamMember; onChanged: () => void }) {
  const navigate = useNavigate();
  const { role, viewOnly } = useAuth();
  // The owner can look at a finance login's workspace exactly as it's laid
  // out for them, with every change switched off (src/lib/team-preview.ts).
  const canViewAs = role === "admin" && !viewOnly && m.roles.includes("finance");
  const viewAs = () => {
    const name = m.name || m.email || "Finance";
    startTeamPreview({ role: "finance", name, userId: m.user_id });
    toast.success(`Viewing as ${name}. Changes are off.`);
    navigate({ to: "/admin/finance" as any });
  };
  const [busy, setBusy] = useState(false);
  // A teammate who lost their phone and has no other way left: the owner turns
  // their two-step off and they set it up again at their next sign-in.
  const { user } = useAuth();
  const removeOneRole = useServerFn(removeStaffRole);
  const [roleToRemove, setRoleToRemove] = useState<"finance" | "media_manager" | null>(null);
  const removableRoles = role === "admin" && !viewOnly && !m.owner && user?.id !== m.user_id && m.roles.length > 1
    ? (["finance", "media_manager"] as const).filter(r => m.roles.includes(r)) : [];
  const resetTwoStep = useServerFn(resetTeammateTwoStep);
  const canResetTwoStep = role === "admin" && !viewOnly && m.user_id !== user?.id && !m.roles.includes("admin");
  const [confirmReset, setConfirmReset] = useState(false);

  return (
    <Card className="flex flex-wrap items-center gap-2 p-4"><h3 className="w-full text-sm font-semibold">Account actions</h3>
      {canViewAs && (
        <Button size="sm" variant="outline" className="h-9 shrink-0 px-2.5" onClick={viewAs} aria-label={`View as ${m.name || m.email || "this team member"}`}>
          <Eye className="h-4 w-4" /><span className="ml-1 text-xs">View as</span>
        </Button>
      )}
      {canResetTwoStep && (
        <Button size="sm" variant="ghost" className="shrink-0" disabled={busy} onClick={() => setConfirmReset(true)}
          data-reset-two-step>
          Reset two-step
        </Button>
      )}
      {role === "admin" && !viewOnly && !m.owner && user?.id !== m.user_id && (
        <TeamLifecycleMenu target={{ kind: "member", id: m.user_id }} name={m.name || m.email || "Team member"} onChanged={onChanged} />
      )}
      {removableRoles.map(r => <Button key={r} size="sm" variant="ghost" disabled={busy} onClick={() => setRoleToRemove(r)}>Remove {staffRoleLabel(r)} role</Button>)}
      <AlertDialog open={!!roleToRemove} onOpenChange={open => { if (!open && !busy) setRoleToRemove(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the {staffRoleLabel(roleToRemove)} role?</AlertDialogTitle>
            <AlertDialogDescription>{m.name || "This person"} keeps their other team roles.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={async event => {
              event.preventDefault();
              if (!roleToRemove || busy) return;
              setBusy(true);
              try {
                await removeOneRole({ data: { userId: m.user_id, role: roleToRemove } });
                toast.success("Role removed"); setRoleToRemove(null); onChanged();
              } catch (error) {
                toast.error(error instanceof Error ? error.message : "Couldn’t remove this role.");
              } finally { setBusy(false); }
            }}>Remove role</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={confirmReset} onOpenChange={setConfirmReset}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset {m.name || "this person"}'s two-step sign-in?</AlertDialogTitle>
            <AlertDialogDescription>
              For a lost phone. Every way they confirm with (texts, Face ID, an authenticator, trusted
              devices) stops working and they're signed out everywhere. They sign in with their password and set up two-step on their new phone. Only do this
              once you've confirmed it's really them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={async () => {
              setBusy(true);
              try {
                const r = await resetTwoStep({ data: { userId: m.user_id } });
                toast.success(r.removed ? "Two-step reset. They'll set it up again when they sign in." : "Two-step reset completed."); onChanged();
              } catch (e: any) { toast.error(e?.message ?? "Couldn't reset it"); }
              finally { setBusy(false); }
            }}>Reset</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

    </Card>
  );
}

/**
 * The person's own client account, linked to this login: their staff home
 * shows its sessions and their calendar subscription carries them. Only the
 * owner links or unlinks.
 */
function ClientAccountLine({ m, onChanged }: { m: TeamMember; onChanged: () => void }) {
  const { role, viewOnly } = useAuth();
  const link = useServerFn(linkTeamMemberClient);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const canLink = role === "admin" && !viewOnly;
  const save = async (clientId: string | null, name?: string) => {
    setBusy(true);
    try {
      await link({ data: { userId: m.user_id, clientId } });
      toast.success(clientId ? `Linked to ${name}` : "Client account unlinked");
      onChanged();
    } catch (e: any) {
      toast.error(e?.message ?? "Couldn't link the client account");
    } finally {
      setBusy(false);
    }
  };
  if (!m.client && !canLink) return null;
  return (
    <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
      {m.client ? (
        <span className="min-w-0 truncate text-muted-foreground">Client account: <span className="font-semibold text-foreground">{m.client.name}</span></span>
      ) : null}
      {canLink && (
        <>
          <button type="button" disabled={busy} onClick={() => setPicking(true)} className="inline-flex min-h-8 items-center gap-1 font-semibold text-primary disabled:opacity-50">
            <Link2 className="h-3.5 w-3.5" /> {m.client ? "Change" : "Link their client account"}
          </button>
          {m.client && (
            <button type="button" disabled={busy} onClick={() => save(null)} className="min-h-8 font-semibold text-muted-foreground disabled:opacity-50">Unlink</button>
          )}
          <ClientLinkDialog
            open={picking}
            noteText={m.name ?? ""}
            currentClientId={m.client?.id}
            title={`${m.name?.split(" ")[0] || "Their"} client account`}
            description="Their home shows this account's sessions and workouts, and their calendar subscription carries them into Google."
            suggestedLabel="Same name"
            onPick={(c) => { setPicking(false); void save(c.id, c.name); }}
            onClose={() => setPicking(false)}
          />
        </>
      )}
    </div>
  );
}

function RoleGuide() {
  return (
    <Card className="px-4">
      <Accordion type="single" collapsible>
        {STAFF_ROLE_ORDER.map((key) => {
          const info = STAFF_ROLE_INFO[key];
          const Icon = ROLE_ICON[key];
          return (
            <AccordionItem key={key} value={key} className="last:border-b-0">
              <AccordionTrigger className="py-3 hover:no-underline">
                <span className="flex min-w-0 items-center gap-3 text-left">
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">{info.label}</span>
                    <span className="block text-xs font-normal text-muted-foreground">{info.summary}</span>
                  </span>
                </span>
              </AccordionTrigger>
              <AccordionContent><RoleDetail role={key} /></AccordionContent>
            </AccordionItem>
          );
        })}
      </Accordion>
    </Card>
  );
}

function RoleDetail({ role }: { role: StaffRoleKey }) {
  const info = STAFF_ROLE_INFO[role];
  return (
    <div className="grid gap-3 text-sm sm:grid-cols-2">
      {info.can.length > 0 && (
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Can</div>
          <ul className="space-y-1">
            {info.can.map((c) => <li key={c} className="flex gap-2"><Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />{c}</li>)}
          </ul>
        </div>
      )}
      {info.cannot.length > 0 && (
        <div>
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Can't</div>
          <ul className="space-y-1">
            {info.cannot.map((c) => <li key={c} className="flex gap-2"><X className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />{c}</li>)}
          </ul>
        </div>
      )}
    </div>
  );
}
