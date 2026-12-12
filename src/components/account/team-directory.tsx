import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useNavigate } from "@tanstack/react-router";
import { ChevronDown, Plus, Loader2, Eye } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/lib/auth";
import { startCoachPovFn, startFinancePovFn, endCoachPovFn } from "@/lib/pov/coach-pov-session.functions";
import { enterCoachPov } from "@/lib/pov/coach-pov-browser";
import { useOpenTeamCoach, useOpenTeamProfile } from "@/lib/open-client-profile";
import { listInactiveTeam, type InactiveTeamPerson } from "@/lib/team-lifecycle.functions";
import { staffRoleLabel } from "@/lib/staff-roles";
import { teamDirectory, type TeamCoach } from "@/lib/team-directory";
import { onboardingSummary, setupBehindPreview, type PreparedAccount } from "@/lib/account-onboarding";
import { startCoachPreviewFn } from "@/lib/account-onboarding.functions";
import { inviteCoach, getCoachSetupLink } from "@/lib/coaches.functions";
import type { TeamMember, TeamInvite } from "@/lib/staff-invites.functions";
import { Button } from "@/components/ui/button";
import { AccountAddButton, AccountDirectoryToolbar } from "@/components/accounts/directory-controls";
import { UserAvatar } from "@/components/user-avatar";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { TeamLifecycleMenu, type TeamTarget } from "./team-lifecycle-menu";

export function useTeamCoaches(enabled: boolean) {
  return useQuery({
    queryKey: ["coaches", "directory"],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("coaches")
        .select("id,user_id,full_name,email,phone,status,archived,profile_picture_url,onboarding")
        .order("full_name");
      if (error) throw error;
      return data;
    },
    staleTime: 30_000,
  });
}

type Filters = "all" | "coaches" | "staff" | "inactive";

export function TeamDirectory({
  members,
  invites,
  onAdd,
  showAdd = true,
  onAddKindChange,
  openDraft,
  loading,
  failed,
  retry,
}: {
  members: TeamMember[];
  invites: TeamInvite[];
  onAdd: (kind: "coach" | "staff") => void;
  showAdd?: boolean;
  onAddKindChange?: (kind: "coach" | "staff") => void;
  openDraft: (id: string) => void;
  loading: boolean;
  failed: boolean;
  retry: () => void;
}) {
  const { role, viewOnly, user } = useAuth();
  const canManage = role === "admin" && !viewOnly;
  const navigate = useNavigate();
  const open = useOpenTeamProfile();
  const [search, setSearch] = useState("");
  const [selectedFilter, setFilter] = useState<Filters>("all");
  const filter = !canManage && selectedFilter === "inactive" ? "all" : selectedFilter;
  const coaches = useTeamCoaches(canManage);
  const getInactive = useServerFn(listInactiveTeam);
  const inactive = useQuery({
    queryKey: ["team-inactive"],
    queryFn: () => getInactive(),
    enabled: canManage,
    staleTime: 15_000,
  });
  const workload = useQuery({
    queryKey: ["clients-for-coach-workload"],
    enabled: canManage && !!coaches.data?.length,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("clients")
        .select("assigned_coach_id,status")
        .eq("archived", false)
        .eq("service_tier", "coaching");
      if (error) throw error;
      return data;
    },
  });
  const inviteLegacy = useServerFn(inviteCoach);
  const getLegacyLink = useServerFn(getCoachSetupLink);
  const [working, setWorking] = useState("");
  const openPov = useServerFn(startCoachPovFn);
  const openFinancePov = useServerFn(startFinancePovFn);
  const owner = members.some(m=>m.user_id===user?.id && m.owner);
  const closePov = useServerFn(endCoachPovFn);
  const previewCoach = useServerFn(startCoachPreviewFn);
  const qc = useQueryClient();
  /** `noLogin`: the coach hasn't set up yet, so View as opens on a preview login first. */
  async function viewCoach(id:string, noLogin=false) {
    if (working || !user?.id) return;
    setWorking(id);
    let opened:string|undefined;
    try {
      if (noLogin) {
        await previewCoach({data:{coachId:id}});
        void qc.invalidateQueries({queryKey:["coaches"]});
      }
      const grant=await openPov({data:{coachId:id}});
      opened=grant.id;
      enterCoachPov(grant,user.id);
    } catch(error) {
      if(opened)void closePov({data:{sessionId:opened}}).catch(()=>{});
      toast.error(error instanceof Error?error.message:"Could not open coach POV.");
    } finally {setWorking("");}
  }
  async function viewFinance(uid:string) {
    if (working || !user?.id || !owner) return;
    setWorking(uid);
    let opened:string|undefined;
    try {
      const grant=await openFinancePov({data:{userId:uid}});
      opened=grant.id;
      enterCoachPov(grant,user.id);
    } catch(error) {
      if(opened)void closePov({data:{sessionId:opened}}).catch(()=>{});
      toast.error(error instanceof Error?error.message:"Could not open finance POV.");
    } finally {setWorking("");}
  }
  async function legacySetup(coach: TeamCoach, copy: boolean) {
    if (working) return;
    setWorking(coach.id);
    try {
      const args = { data: { coachId: coach.id, redirectTo: `${window.location.origin}/setup` } };
      if (copy) {
        const { url } = await getLegacyLink(args);
        await navigator.clipboard.writeText(url);
        toast.success("Setup link copied");
      } else {
        await inviteLegacy(args);
        toast.success("Invite sent");
      }
      await coaches.refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn’t prepare the invitation.");
    } finally {
      setWorking("");
    }
  }
  // A coach opens over the list like a client does (one without a login has no team account yet).
  const openCoach = useOpenTeamCoach();
  const viewCoachRoster = (id: string) => void navigate({ to: "/admin/clients", search: { kind: "clients", coachId: id, service: "all", page: 1, lifecycle: "active" } });
  const needle = search.trim().toLocaleLowerCase();
  const inactivePeople = canManage ? (inactive.data?.people ?? []) : [];
  const pendingChanges = inactivePeople.filter((person) => !!person.pendingAction);
  const displayedPending = new Set<string>();
  function inactiveRow(person: InactiveTeamPerson) {
    return (
      <li
        key={`${person.kind}-${person.id}`}
        className="flex items-center gap-3 rounded-2xl border bg-card p-3 sm:p-4"
      >
        <UserAvatar src={person.avatarUrl} name={person.name} size={40} expandable={false} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold">{person.name}</p>
          <p className="text-xs text-muted-foreground">
            {[
              person.roles.map(staffRoleLabel).join(" · "),
              person.pendingAction
                ? "Change in progress"
                : person.state === "archived"
                  ? "Archived"
                  : "Access removed",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <TeamLifecycleMenu
          target={person}
          name={person.name}
          inactive
          releaseAssignments={person.state === "archived"}
          pendingAction={person.pendingAction}
        />
      </li>
    );
  }
  const cards = teamDirectory(
    members,
    canManage ? invites : [],
    canManage ? (coaches.data ?? []) : [],
  )
    .flatMap(({ member, coach, invite }) => {
      // A View as preview login stands in for a coach who hasn't set up: the row reads as before it.
      const previewing = !!(coach?.onboarding as PreparedAccount | null)?.testLogin?.preview;
      const m = previewing ? undefined : member;
      const testLogin = m?.email?.endsWith("@staff.jfeffect.invalid") ?? false;
      const email = [m?.email, coach?.email, invite?.email].find(
        (value) => value && !value.endsWith("@staff.jfeffect.invalid"),
      );
      const name =
        m?.name ||
        coach?.full_name ||
        [invite?.first_name, invite?.last_name].filter(Boolean).join(" ") ||
        email ||
        (testLogin ? "Team test login" : "Team member");
      const roles = [
        ...new Set([
          ...(m?.roles ?? []),
          ...(coach ? ["coach"] : []),
          ...(invite ? [invite.role] : []),
        ]),
      ];
      const roleLabels = roles
        .filter((r) => r !== "coach" || !roles.includes("admin"))
        .map((r) => (m?.owner && r === "admin" ? "Owner" : staffRoleLabel(r)));
      const searchable = [
        name,
        email,
        coach?.phone,
        coach?.full_name,
        m?.client?.name,
        ...roleLabels,
      ]
        .filter(Boolean)
        .join(" ")
        .toLocaleLowerCase();
      if (
        (filter === "coaches" && !roles.includes("coach")) ||
        (filter === "staff" && roles.every((r) => r === "coach")) ||
        !searchable.includes(needle)
      )
        return [];
      const target: TeamTarget = m
        ? { kind: "member", id: m.user_id }
        : coach
          ? { kind: "coach", id: coach.id }
          : { kind: "staff", id: invite!.id };
      const pending = pendingChanges.find(
        (person) =>
          (person.kind === target.kind && person.id === target.id) ||
          (person.kind === "coach" && person.id === coach?.id) ||
          (!!m && person.userId === m.user_id),
      );
      if (pending) displayedPending.add(`${pending.kind}-${pending.id}`);
      const setup = setupBehindPreview(coach?.onboarding as PreparedAccount | null);
      const ownLogin = previewing ? null : coach?.user_id;
      // A coach without an active login of their own yet: what the admin does next.
      const coachAccess = coach && !m && (coach.status === "Active" || coach.status === "Pending Invite")
        ? onboardingSummary({
            kind: "coach",
            email: coach.email,
            phone: coach.phone,
            active: !!(setup?.activatedAt || (ownLogin && coach.status !== "Pending Invite")),
            pending: !!(setup?.key || (!setup && coach.status === "Pending Invite")),
          })
        : null;
      const state = pending
        ? "Change in progress"
        : testLogin
          ? "Test login ready"
          : invite
            ? invite.status === "redeemed"
              ? "Finish test setup"
              : invite.status === "pending"
                ? "Invited"
                : "Not invited"
            : coach && !m
              ? coachAccess
                ? coachAccess.status
                : coach.status
              : "Active";
      const assigned =
        coach && workload.data?.filter((client) => client.assigned_coach_id === coach.id);
      const activeClients = assigned?.filter(
        (client) => client.status === "Active" || client.status === "New Client",
      ).length;
      const attention =
        assigned?.filter(
          (client) => client.status === "Needs Attention" || client.status === "Check-In Overdue",
        ).length ?? 0;
      const meta = [roleLabels.join(" · "), email].filter(Boolean).join(" · ");
      const info = [
        state !== "Active" ? state : null,
        assigned ? `${assigned.length} client${assigned.length === 1 ? "" : "s"}` : null,
        assigned && activeClients !== assigned.length ? `${activeClients} active` : null,
        attention ? `${attention} need attention` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      const openRecord = () =>
        m ? open(m.user_id) : coach ? openCoach(coach.id) : openDraft(invite!.id);
      const legacy =
        canManage &&
        coach &&
        !setup &&
        (coach.status === "Pending Invite" || (coach.status === "Inactive" && !!coach.user_id));
      // Roster inspection and the genuine linked coach account are different actions.
      const canViewRoster = canManage && !!coach && coach.status === "Active" && !pending && !m?.owner && coach.user_id !== user?.id;
      // Before they set up, View as opens on a preview login (the server checks again).
      const canViewCoach = canViewRoster && !roles.some(r=>r==="admin"||r==="finance"||r==="media_manager");
      const canViewFinance = canManage && owner && !!m?.user_id && m.user_id!==user?.id && !pending && !m.owner && !testLogin && roles.includes("finance") && roles.every(r=>r==="finance"||r==="client");
      const more = !!(m && coach) || !!legacy || canViewRoster;
      const protectedAccount =
        !canManage ||
        !!m?.owner ||
        !!(user?.id && (user.id === m?.user_id || user.id === coach?.user_id));
      return [
        {
          name,
          priority: m?.owner ? 0 : state === "Active" ? 1 : 2,
          node: (
            <li
              key={`${target.kind}-${target.id}`}
              className="flex items-center gap-2 rounded-2xl border border-border bg-card p-3 sm:gap-3 sm:p-4"
              data-team-account-row
            >
              <button
                type="button"
                onClick={openRecord}
                aria-label={`Open profile for ${name}`}
                className="flex min-h-11 min-w-0 flex-1 items-center gap-3 text-left"
              >
                <UserAvatar
                  src={m?.avatar_url || coach?.profile_picture_url || invite?.avatar_url}
                  name={name}
                  size={40}
                  expandable={false}
                  className="shrink-0"
                />
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-semibold leading-snug">
                    {name}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{meta}</span>
                  {info && <span className="block text-xs text-muted-foreground">{info}</span>}
                </span>
              </button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="hidden h-10 sm:inline-flex"
                onClick={openRecord}
              >
                Open profile
              </Button>
              {canViewCoach && coach && (
                <Button type="button" variant="outline" size="sm" className="h-10 shrink-0 gap-1.5 px-2.5 sm:px-3"
                  disabled={!!working} aria-label={`View as ${name}`} title="Open coach POV" onClick={() => void viewCoach(coach.id, !coach.user_id)}>
                  {working===coach.id?<Loader2 className="h-4 w-4 animate-spin" aria-hidden />:<Eye className="h-4 w-4" aria-hidden />}
                  <span className="hidden sm:inline">View as</span><span className="sr-only sm:hidden">View as</span>
                </Button>
              )}
              {/* Not set up yet: the next step sits beside View as. */}
              {canManage && !pending && coachAccess && coachAccess.status !== "Active" && coach && (
                <Button type="button" variant="outline" size="sm" className="hidden h-10 shrink-0 px-3 sm:inline-flex"
                  onClick={() => openCoach(coach.id)} data-team-setup-access>
                  {coachAccess.action}
                </Button>
              )}
              {canViewFinance && m && (
                <Button type="button" variant="outline" size="sm" className="h-10 shrink-0 gap-1.5 px-2.5 sm:px-3"
                  disabled={!!working} aria-label={`View as ${name}`} title="Open finance POV" onClick={() => void viewFinance(m.user_id)}>
                  {working===m.user_id?<Loader2 className="h-4 w-4 animate-spin" aria-hidden />:<Eye className="h-4 w-4" aria-hidden />}
                  <span className="hidden sm:inline">View as</span><span className="sr-only sm:hidden">View as</span>
                </Button>
              )}
              {(!protectedAccount || more) && (
                <TeamLifecycleMenu
                  target={pending || target}
                  name={name}
                  protectedAccount={protectedAccount}
                  pendingAction={pending?.pendingAction}
                >
                  {more ? (
                    <>
                      {canViewRoster && coach && <DropdownMenuItem onSelect={() => viewCoachRoster(coach.id)}>View client roster</DropdownMenuItem>}
                      {m && coach && (
                        <DropdownMenuItem onSelect={() => openCoach(coach.id)}>
                          Coaching profile &amp; clients
                        </DropdownMenuItem>
                      )}
                      {legacy && (
                        <>
                          <DropdownMenuItem
                            disabled={!!working}
                            onSelect={() => void legacySetup(coach, false)}
                          >
                            Send invite
                          </DropdownMenuItem>
                          {coach.status === "Pending Invite" && (
                            <DropdownMenuItem
                              disabled={!!working}
                              onSelect={() => void legacySetup(coach, true)}
                            >
                              Copy setup link
                            </DropdownMenuItem>
                          )}
                        </>
                      )}
                    </>
                  ) : undefined}
                </TeamLifecycleMenu>
              )}
            </li>
          ),
        },
      ];
    })
    .sort((a, b) => a.priority - b.priority || a.name.localeCompare(b.name));
  const inactiveCards = inactivePeople.filter((person) =>
    [person.name, ...person.roles.map(staffRoleLabel), person.state]
      .join(" ")
      .toLocaleLowerCase()
      .includes(needle),
  );
  const unfinished = inactiveCards.filter(
    (person) =>
      person.pendingAction &&
      !displayedPending.has(`${person.kind}-${person.id}`) &&
      (filter === "all" ||
        (filter === "coaches" && person.roles.includes("coach")) ||
        (filter === "staff" && person.roles.some((r) => r !== "coach"))),
  );
  const isInactive = filter === "inactive";
  const waiting = isInactive ? inactive.isPending : loading || (canManage && coaches.isPending);
  const error = isInactive ? inactive.isError : failed || (canManage && coaches.isError);
  return (
    <section className="space-y-3" aria-label="Team directory">
      <AccountDirectoryToolbar search={search} onSearch={setSearch} searchLabel="Search team">
        <div className="relative">
          <select
            aria-label="Filter team"
            value={filter}
            onChange={(event) => {
              const next = event.target.value as Filters;
              setFilter(next);
              onAddKindChange?.(next === "staff" ? "staff" : "coach");
            }}
            className="h-11 min-w-28 appearance-none rounded-lg border border-input bg-background pl-3 pr-8 text-sm font-medium"
          >
            <option value="all">All</option>
            <option value="coaches">Coaches</option>
            <option value="staff">Staff</option>
            {canManage && <option value="inactive">Inactive</option>}
          </select>
          <ChevronDown
            className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
            aria-hidden
          />
        </div>
        {canManage && showAdd && (
          <AccountAddButton onClick={() => onAdd(filter === "staff" ? "staff" : "coach")} aria-label="Add person">
            <Plus aria-hidden className="h-4 w-4" />
            <span>Add person</span>
          </AccountAddButton>
        )}
      </AccountDirectoryToolbar>
      {error ? (
        <div className="rounded-2xl border p-4 text-center text-sm">
          Couldn’t load the team.{" "}
          <Button
            variant="link"
            onClick={() => {
              if (isInactive) void inactive.refetch();
              else {
                retry();
                if (canManage) void coaches.refetch();
              }
            }}
          >
            Try again
          </Button>
        </div>
      ) : waiting ? (
        <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading team…
        </p>
      ) : isInactive && inactiveCards.length ? (
        <ul className="space-y-2">{inactiveCards.map(inactiveRow)}</ul>
      ) : !isInactive && (cards.length > 0 || unfinished.length > 0) ? (
        <ul className="space-y-2">
          {unfinished.map(inactiveRow)}
          {cards.map((row) => row.node)}
        </ul>
      ) : (
        <p className="rounded-2xl border p-5 text-center text-sm text-muted-foreground">
          {search
            ? "No team members match your search."
            : isInactive
              ? "No archived or removed team members."
              : "No team members in this view."}
        </p>
      )}
    </section>
  );
}
