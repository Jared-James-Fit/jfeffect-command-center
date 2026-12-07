import { CoachingRosterDialog } from "@/components/account/coaching-roster";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { ArrowRightLeft } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { useState, type ReactElement, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { UserAvatar } from "@/components/user-avatar";
import { ClientNameLink } from "@/components/clients/client-name-link";
import { Button, buttonVariants } from "@/components/ui/button";
import { MoreHorizontal, CheckCircle2, Plus, Bell, Loader2, AlertTriangle, ListChecks, Dumbbell, Eye, Star } from "lucide-react";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { blockEnd } from "./clients-status";
import { rowMetaLine, rowStatusSummary, type RowAction, type RowStatus } from "./row-status";
import { StatusTip } from "./status-tip";
import { adminRemindAgreement } from "@/lib/coaching-agreement.functions";
import type { DirectoryRow } from "@/lib/clients-directory.functions";
import { format, parseISO, differenceInDays } from "date-fns";
import { ManageServicesDialog } from "./manage-services-dialog";
import { ClientMoreMenu } from "./quick-actions";
import { ClientQuickSheet, type QuickPanelKind } from "./client-quick-sheet";
import { AssignProgramDialog } from "./assign-program-dialog";
import { useAuth } from "@/lib/auth";
import { useEnterClientPov, clientWorkoutHref } from "@/components/clients/use-enter-client-pov";
import { toast } from "sonner";
import { markClientReviewsReviewed, refreshReviewQueries } from "@/lib/checkin-review";

/** Buttons inside a status explanation. The first is the main one. */
const actionClass = (primary: boolean) =>
  cn(buttonVariants({ variant: primary ? "default" : "secondary", size: "sm" }), "h-10 w-full text-sm");

/** Amber = needs the coach, red = failing or overdue. */
const CHIP_TONE: Record<RowStatus["tone"], string> = {
  warn: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  danger: "border-destructive/30 bg-destructive/10 text-destructive",
};
const DOT_TONE: Record<RowStatus["tone"], string> = {
  warn: "bg-amber-500",
  danger: "bg-destructive",
};
/** The chip looks small; the button around it is a full 40px tap. */
const CHIP_BUTTON = "inline-flex min-h-10 max-w-full shrink-0 cursor-pointer items-center";
const CHIP = "inline-flex h-7 max-w-full items-center gap-1 truncate rounded-full border px-2.5 text-xs font-medium";

/** One-tap reminder to sign the Coaching Agreement (admins only; the server holds a 24 hour cooldown). */
function RemindButton({ r, primary, close }: { r: DirectoryRow; primary: boolean; close: () => void }) {
  const remindFn = useServerFn(adminRemindAgreement);
  const queryClient = useQueryClient();
  const remind = useMutation({
    mutationFn: () => remindFn({ data: { clientIds: [r.id] } }),
    onSuccess: (res) => {
      if (res.reminded > 0) toast.success(`Reminder sent to ${r.full_name ?? "the client"}`);
      else if (res.skippedRecent > 0) toast.message("Already reminded in the last 24 hours");
      else toast.message("They aren't waiting to sign, so nothing was sent");
      queryClient.invalidateQueries({ queryKey: ["clients-directory"] });
      close();
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Couldn't send the reminder"),
  });
  return (
    <button type="button" className={actionClass(primary)} disabled={remind.isPending} onClick={() => remind.mutate()}>
      {remind.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Bell aria-hidden />}
      Send reminder
    </button>
  );
}

/** One-tap "this is handled": closes everything Review Due counts for the client. */
function MarkReviewedButton({ r, primary, close }: { r: DirectoryRow; primary: boolean; close: () => void }) {
  const queryClient = useQueryClient();
  const mark = useMutation({
    mutationFn: () => markClientReviewsReviewed(r.id),
    onSuccess: (n) => {
      toast.success(n > 0 ? `Marked reviewed for ${r.full_name ?? "the client"}` : "Nothing was waiting");
      refreshReviewQueries(queryClient);
      close();
    },
    onError: (e: unknown) => toast.error(e instanceof Error ? e.message : "Couldn't mark this reviewed"),
  });
  return (
    <button type="button" className={actionClass(primary)} disabled={mark.isPending} onClick={() => mark.mutate()}>
      {mark.isPending ? <Loader2 className="animate-spin" aria-hidden /> : <CheckCircle2 aria-hidden />}
      Mark reviewed
    </button>
  );
}

/** The buttons a status explanation offers, by kind. */
function ChipActions({
  r, actions, isAdmin, close, onAssign,
}: { r: DirectoryRow; actions: RowAction[]; isAdmin: boolean; close: () => void; onAssign: () => void }) {
  const shown = actions.filter((a) => a !== "remind" || isAdmin);
  return (
    <>
      {shown.map((a, i) => {
        const cls = actionClass(i === 0);
        switch (a) {
          case "remind":
            return <RemindButton key={a} r={r} primary={i === 0} close={close} />;
          case "billing":
            return <ClientNameLink key={a} clientId={r.id} tab="billing" className={cls} onClick={close}>Open billing</ClientNameLink>;
          case "setup":
            return <ClientNameLink key={a} clientId={r.id} tab="summary" className={cls} onClick={close}>Open setup checklist</ClientNameLink>;
          case "profile":
            return <ClientNameLink key={a} clientId={r.id} className={cls} onClick={close}>Open profile</ClientNameLink>;
          case "agreement":
            return <ClientNameLink key={a} clientId={r.id} tab="agreements" className={cls} onClick={close}>Open agreement</ClientNameLink>;
          case "reviews":
            return <Link key={a} to="/admin/messages" search={{ client: r.id }} className={cls} onClick={close}>Open check-in</Link>;
          case "mark_reviewed":
            return <MarkReviewedButton key={a} r={r} primary={i === 0} close={close} />;
          case "program":
            return <Link key={a} to="/admin/program-assign/$clientId" params={{ clientId: r.id }} className={cls} onClick={close}>Build next block</Link>;
          case "assign_program":
            return (
              <button key={a} type="button" className={cls} onClick={() => { close(); onAssign(); }}>
                Assign program
              </button>
            );
        }
      })}
    </>
  );
}

function fmtRange(start: string | null, end: string | null) {
  if (!start && !end) return null;
  try {
    const s = start ? format(parseISO(start), "MMM d") : "?";
    const e = end ? format(parseISO(end), "MMM d") : "?";
    return `${s} → ${e}`;
  } catch { return null; }
}

function blockProgress(start: string | null, end: string | null) {
  if (!start || !end) return null;
  try {
    const s = parseISO(start); const e = parseISO(end); const t = new Date();
    const total = Math.max(1, differenceInDays(e, s) + 1);
    const elapsed = Math.max(0, differenceInDays(t, s) + 1);
    const pct = Math.min(100, Math.max(0, Math.round((elapsed / total) * 100)));
    const left = Math.max(0, differenceInDays(e, t));
    const totalWeeks = Math.max(1, Math.ceil(total / 7));
    const week = Math.max(1, Math.min(totalWeeks, Math.floor(Math.max(0, differenceInDays(t, s)) / 7) + 1));
    return { pct, left, week, totalWeeks };
  } catch { return null; }
}

function nextBlockWhen(iso: string | null) {
  if (!iso) return null;
  try {
    const d = parseISO(iso);
    return differenceInDays(d, new Date()) <= 0 ? "starts today" : format(d, "MMM d");
  } catch { return null; }
}

/** A neutral hint on hover / focus (the design system's tooltip is the brand red, kept for the screen's one action). */
function IconTip({ label, children }: { label: string; children: ReactElement }) {
  return (
    <TooltipProvider delayDuration={350}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent className="bg-foreground text-background">{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * One client in the Clients list: photo and name with the coach's star, one plain line of facts,
 * at most one status chip (the most important thing waiting on the coach, "+N" for the rest), the
 * program's dates and progress, then Open profile, View as (their app as they see it), the
 * dumbbell (the workout quick view, a drawer over the list: their workout and a profile summary,
 * read-only, never leaving the page) and ⋯ (every other action, grouped).
 */
export function ClientRow({
  r, showCoach = false, showHandlingSetup = false, onQuickView, onQuickViewIntent, starred = false, onToggleStar, memberAccount,
}: {
  r: DirectoryRow;
  showCoach?: boolean;
  showHandlingSetup?: boolean;
  /** Opens the workout quick view on this client; without it the dumbbell opens client view on today's workout. */
  onQuickView?: (r: DirectoryRow) => void;
  /** A pointer or focus on the dumbbell: load the drawer's code ahead of the tap. */
  onQuickViewIntent?: () => void;
  /** On the coach's own starred list. */
  starred?: boolean;
  /** Star / unstar (absent: this login can't star). */
  onToggleStar?: () => void;
  memberAccount?: { accountClass: string; nameAdornment?: ReactNode; statusAdornment?: ReactNode; menuItems?: ReactNode; canMessage: boolean; canView: boolean; readOnly: boolean; metaSuffix?: string };
}) {
  const { primary, more } = rowStatusSummary(r);
  const meta = [rowMetaLine(r, { showCoach, primary }), memberAccount?.metaSuffix].filter(Boolean).join(" · ");
  const { role, viewOnly } = useAuth();
  const isAdmin = role === "admin";
  const pov = useEnterClientPov();
  const canView = pov.canPov && (memberAccount?.canView ?? true);
  const readOnly = !!memberAccount?.readOnly;
  const canOpenServices = !readOnly && (isAdmin || role === "coach");
  const [servicesOpen, setServicesOpen] = useState(false);
  const [handoffOpen, setHandoffOpen] = useState(false);
  const canHandoff = !viewOnly && !memberAccount && (isAdmin || role === "coach") && !["Archived", "Deactivated", "Deleted", "Inactive", "Suspended", "Cancelled", "Lead", "Member"].includes(r.client_status ?? "");
  const enterPov = () => pov.enter(r.id, { fallbackName: r.full_name });
  // The workout quick view (a drawer over the list), or without one client view straight onto
  // today's workout as the client sees it. Only with a program to open.
  const canOpenWorkout = r.service_kind !== "nutrition" && canView && !!(r.block_id || r.next_block_id);
  const openWorkout = () => (onQuickView ? onQuickView(r) : pov.enter(r.id, { to: clientWorkoutHref(), fallbackName: r.full_name, ...(memberAccount ? { mode: "view" as const } : {}) }));
  const who = r.full_name ?? "the client";
  const [sheet, setSheet] = useState<QuickPanelKind | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const openAssign = () => setAssignOpen(true);

  return (
    <li
      className={cn(
        "group relative grid gap-3 rounded-2xl border border-border bg-card p-4 transition-colors",
        "hover:border-foreground/20",
        // desktop 4-area grid: identity | status | program | actions. Only at true desktop widths;
        // tablets keep the stacked layout so nothing overlaps.
        "xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.3fr)_auto] xl:items-center",
      )}
      data-member-row={memberAccount?.accountClass}
    >
      {/* Identity: photo, name, one plain line of facts, and the coach's own star */}
      <div className="flex min-w-0 items-center gap-3">
        <UserAvatar src={r.profile_picture_url} name={r.full_name ?? "Client"} size={40} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <ClientNameLink clientId={r.id} className="block min-w-0 truncate text-[15px] font-semibold leading-snug hover:underline">
              {r.full_name || "(no name)"}
            </ClientNameLink>
            {memberAccount?.nameAdornment}
          </div>
          {meta && (canOpenServices ? (
            <button type="button" className="block max-w-full truncate rounded-sm text-left text-xs text-muted-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={`Manage Services for ${who}. ${meta}`} aria-haspopup="dialog" onClick={() => setServicesOpen(true)}
              data-row-meta data-member-meta={memberAccount ? "" : undefined}>{meta}</button>
          ) : <div className="truncate text-xs text-muted-foreground" data-row-meta data-member-meta={memberAccount ? "" : undefined}>{meta}</div>)}
          {showHandlingSetup && <span className="block text-[11px] text-muted-foreground">Handling setup required</span>}
        </div>
        {onToggleStar ? (
          <button
            type="button"
            onClick={onToggleStar}
            aria-pressed={starred}
            aria-label={starred ? `Unstar ${who}` : `Star ${who}`}
            title={starred ? "Starred" : "Star"}
            data-row-star
            className={cn(
              "-my-1 -mr-1.5 grid h-10 w-10 shrink-0 cursor-pointer touch-manipulation place-items-center rounded-full transition-colors hover:bg-muted",
              starred ? "text-foreground" : "text-muted-foreground/50 hover:text-foreground",
            )}
          >
            <Star className={cn("h-[18px] w-[18px]", starred && "fill-foreground")} aria-hidden />
          </button>
        ) : starred ? (
          <Star className="h-4 w-4 shrink-0 fill-foreground text-foreground" aria-label="Starred" />
        ) : null}
      </div>

      {/* The one status that needs the coach most, then "+N" for the rest */}
      {primary || more.length ? (
        <div className="-my-1.5 flex min-w-0 items-center gap-1.5" data-row-status>
          {primary && (readOnly ? <span className={cn(CHIP, CHIP_TONE[primary.tone])}>{primary.label}</span> : <StatusChip r={r} s={primary} isAdmin={isAdmin} onAssign={openAssign} />)}
          {more.length > 0 && !readOnly && <MoreStatuses r={r} statuses={more} />}
        </div>
      ) : memberAccount?.statusAdornment ? (
        <div className="-my-1 flex min-w-0 items-center gap-1.5" data-member-status>{memberAccount.statusAdornment}</div>
      ) : (
        <div className="hidden xl:block" aria-hidden />
      )}

      {/* Program: what's running, its dates and how far through */}
      <ProgramSummary r={r} onSchedule={() => setSheet("program-view")} onAssign={openAssign} readOnly={readOnly} />

      {/* Universal account entry points; keep the workout quick view one tap away. */}
      <div className="flex items-center justify-end gap-1.5 max-xl:w-full" data-row-actions>
        <Button asChild variant="secondary" size="sm" className="h-10 min-w-0 flex-1 px-2.5 font-semibold sm:min-w-[7rem] xl:flex-none">
          <ClientNameLink clientId={r.id}>Open profile</ClientNameLink>
        </Button>
        {canView && (
          <Button
            variant="outline"
            size="sm"
            className="h-10 min-w-0 flex-1 px-2.5 font-semibold sm:min-w-[7rem] xl:flex-none"
            disabled={pov.busy}
            onClick={enterPov}
            aria-label={`See ${r.full_name ?? "the client"}'s app as they see it`}
            data-client-view
            data-member-view-as={memberAccount ? "" : undefined}
          >
            {pov.busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
            View as
          </Button>
        )}
        {canOpenWorkout && (
          <IconTip label={onQuickView ? "Workout quick view" : "Today's workout, as they see it"}>
            <Button
              variant="outline"
              size="icon"
              className="h-10 w-10 shrink-0"
              disabled={!onQuickView && pov.busy}
              onClick={openWorkout}
              onPointerEnter={onQuickViewIntent}
              onFocus={onQuickViewIntent}
              aria-label={onQuickView ? `Quick view: ${who}'s workout` : `Open ${who}'s workout for today, as they see it`}
              aria-haspopup={onQuickView ? "dialog" : undefined}
              data-row-workout
            >
              <Dumbbell className="h-4 w-4" aria-hidden />
            </Button>
          </IconTip>
        )}
        {!readOnly && <ClientMoreMenu
          r={r}
          onAssignProgram={openAssign}
          onManageServices={canOpenServices ? () => setServicesOpen(true) : undefined}
          showMessage={!viewOnly && (memberAccount?.canMessage ?? !["Archived", "Deactivated", "Deleted"].includes(r.client_status ?? ""))}
          showBilling={isAdmin && !viewOnly}
          extraItems={<>{memberAccount?.menuItems}{canHandoff && <DropdownMenuItem onSelect={() => setHandoffOpen(true)}><ArrowRightLeft className="h-4 w-4" /> Assign coach</DropdownMenuItem>}</>}
          trigger={
            <Button variant="ghost" size="icon" className="h-10 w-10 shrink-0" aria-label="More account actions">
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          }
        />}
      </div>

      {handoffOpen && <CoachingRosterDialog clientId={r.id} onClose={() => setHandoffOpen(false)} />}
      {servicesOpen && <ManageServicesDialog clientId={r.id} name={r.full_name} onClose={() => setServicesOpen(false)} />}
      {!readOnly && <><ClientQuickSheet kind={sheet} clientId={r.id} clientName={r.full_name} onClose={() => setSheet(null)} />
      <AssignProgramDialog open={assignOpen} onOpenChange={setAssignOpen} clientId={r.id} clientName={r.full_name} />
      </>}
    </li>
  );
}

/** The row's one chip. "No program" is the way to assign one; anything else explains itself on a tap. */
function StatusChip({ r, s, isAdmin, onAssign }: { r: DirectoryRow; s: RowStatus; isAdmin: boolean; onAssign: () => void }) {
  if (s.id === "no_program") {
    return (
      <button type="button" onClick={onAssign} className={CHIP_BUTTON} aria-label={`No program. Assign one to ${r.full_name ?? "this client"}`}>
        <span className={cn(CHIP, CHIP_TONE[s.tone])}>
          {s.label}
          <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden />
        </span>
      </button>
    );
  }
  return (
    <StatusTip
      title={s.label}
      body={s.hint}
      next={s.next}
      icon={s.tone === "danger" ? AlertTriangle : undefined}
      tone={s.tone}
      footer={s.actions?.length ? (close) => <ChipActions r={r} actions={s.actions!} isAdmin={isAdmin} close={close} onAssign={onAssign} /> : undefined}
      className={CHIP_BUTTON}
    >
      <span className={cn(CHIP, CHIP_TONE[s.tone])}>{s.label}</span>
    </StatusTip>
  );
}

/** "+2": what else applies, one tap away, with the profile to deal with it. */
function MoreStatuses({ r, statuses }: { r: DirectoryRow; statuses: RowStatus[] }) {
  return (
    <StatusTip
      title="Also needs you"
      label={`${statuses.length} more: ${statuses.map((s) => s.label).join(", ")}`}
      icon={ListChecks}
      body={
        <span className="mt-1 block space-y-2">
          {statuses.map((s) => (
            <span key={s.id} className="flex items-start gap-2">
              <span aria-hidden className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", DOT_TONE[s.tone])} />
              <span className="min-w-0">
                <span className="block font-semibold text-foreground">{s.label}</span>
                <span className="block">{s.hint}</span>
              </span>
            </span>
          ))}
        </span>
      }
      footer={(close) => <ClientNameLink clientId={r.id} className={actionClass(true)} onClick={close}>Open profile</ClientNameLink>}
      className={cn(CHIP_BUTTON, "px-1 text-xs font-semibold text-muted-foreground hover:text-foreground")}
    >
      +{statuses.length}
    </StatusTip>
  );
}

/* ---------- Program ---------- */

function ProgramSummary({ r, onSchedule, onAssign, readOnly = false }: { r: DirectoryRow; onSchedule: () => void; onAssign: () => void; readOnly?: boolean }) {
  const hasProgram = !!r.block_id;
  const prog = blockProgress(r.block_start, r.block_end);
  const range = fmtRange(r.block_start, r.block_end);
  const end = hasProgram ? blockEnd(r.block_end, r.next_block_id) : null;
  const nextWhen = nextBlockWhen(r.next_block_start);

  if (!hasProgram && !r.next_block_id) return <div className="hidden xl:block" aria-hidden />;

  return (
    <div className="min-w-0 space-y-1.5" data-row-program>
      {hasProgram && (
        <>
          <button
            type="button"
            onClick={onSchedule}
            disabled={readOnly}
            className={cn("block w-full truncate text-left text-[13px] font-medium", !readOnly && "hover:underline")}
            aria-label={`Open ${r.full_name ?? "the client"}'s training schedule`}
          >
            {r.block_name ?? "Program"}
            {prog && <span className="text-muted-foreground"> · Week {prog.week} of {prog.totalWeeks}</span>}
          </button>
          {(range || end) && (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 truncate">{range}</span>
              {end?.needsNext && !readOnly && r.program_expected !== false ? (
                // Ending (or ended) with nothing after it: said where the dates are, with the fix one tap away.
                <button
                  type="button"
                  onClick={onAssign}
                  className={cn(
                    "-my-2 inline-flex shrink-0 items-center gap-0.5 py-2 font-semibold hover:underline",
                    end.state === "ended" ? "text-destructive" : "text-amber-700 dark:text-amber-400",
                  )}
                >
                  {end.label} · Next block
                  <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden />
                </button>
              ) : end ? (
                <span className="shrink-0 tabular-nums">{end.state === "today" ? "Last day" : end.label}</span>
              ) : null}
            </div>
          )}
          {prog && (
            <span className="block h-1.5 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Block progress" aria-valuenow={prog.pct} aria-valuemin={0} aria-valuemax={100}>
              <span
                className={cn(
                  "block h-full rounded-full",
                  end?.needsNext ? (end.state === "ended" ? "bg-destructive" : "bg-amber-500") : "bg-foreground/60",
                )}
                style={{ width: `${prog.pct}%` }}
              />
            </span>
          )}
        </>
      )}
      {r.next_block_id && (
        <p className="truncate text-xs text-muted-foreground">
          Next: <span className="font-medium text-foreground">{r.next_block_name ?? "Next block"}</span>
          {nextWhen && <> · {nextWhen}</>}
        </p>
      )}
    </div>
  );
}

export function ClientRowSkeleton() {
  return (
    <li className="grid jf-skeleton gap-3 rounded-2xl border border-border bg-card p-4 xl:grid-cols-[1.4fr_1fr_1.3fr_auto]">
      <div className="flex items-center gap-3">
        <div className="h-10 w-10 rounded-full bg-muted" />
        <div className="space-y-2">
          <div className="h-3 w-32 rounded bg-muted" />
          <div className="h-3 w-44 rounded bg-muted/60" />
        </div>
      </div>
      <div className="h-6 w-28 rounded-full bg-muted" />
      <div className="space-y-2">
        <div className="h-3 w-40 rounded bg-muted" />
        <div className="h-1.5 w-full rounded bg-muted/60" />
      </div>
      <div className="h-10 w-32 rounded-lg bg-muted" />
    </li>
  );
}
