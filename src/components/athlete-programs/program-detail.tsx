import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  Bookmark,
  CalendarCheck,
  Copy,
  Flag,
  Globe2,
  Pencil,
  Play,
  ShieldOff,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { ProgramCover } from "@/components/programs/program-cover";
import { PageHeader } from "@/components/app-shell";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { CardMenu, CardMenuItem, CardMenuSeparator } from "@/components/workout-day/card-menu";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { UserAvatar } from "@/components/user-avatar";
import { ReportSheet } from "@/components/community/report-sheet";
import { StartPlanDialog, type StartPlanFn } from "@/components/programs/start-plan-dialog";
import { useServerFn } from "@tanstack/react-start";
import { startMyProgram } from "@/lib/athlete-programs.functions";
import { useServiceTier } from "@/lib/service-tier";
import { useClientImpersonation, usePortalUserId } from "@/lib/client-impersonation";
import { deleteSavedProgramCopy, programProgressLine, replacesLine } from "@/lib/my-program";
import { todayLocalISO } from "@/lib/today";
import { programHeading } from "@/components/workouts/program-roadmap";
import { ManageProgramSheet } from "./manage-program-sheet";
import { PutWorkoutOnDay } from "./put-on-day";
import { singleWorkout } from "@/lib/workouts/single-workout";
import { useMyCurrentProgram } from "./use-my-program";
import {
  authorHandle,
  goalLabel,
  levelLabel,
  programError,
  programMeta,
  useProgram,
  useProgramActions,
  detailPlan,
  type ProgramDetail,
} from "@/lib/athlete-programs";
import { PlanView } from "./plan-view";
import { prescription } from "@/lib/athlete-program-draft";
import { useImportedFrom } from "@/lib/program-import/queries";
import { IMPORTED_SHARE_WARNING } from "@/lib/program-import/rights";

/** One program: what's in it, who made it, and what you can do with it. */
export function ProgramDetailPage({
  programId,
  autoStart = false,
}: {
  programId: string;
  autoStart?: boolean;
}) {
  const { data: p, isLoading, isError, refetch } = useProgram(programId);

  if (isLoading) {
    return (
      <div className="mx-auto w-full max-w-2xl pb-28">
        <PageHeader title="Program" backTo="/portal/programs" />
        <div className="space-y-3 px-4 py-3 md:px-8" aria-hidden>
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-5 w-1/2" />
          <Skeleton className="h-40 w-full rounded-2xl" />
          <Skeleton className="h-40 w-full rounded-2xl" />
        </div>
      </div>
    );
  }
  if (isError || !p) {
    return (
      <div className="mx-auto w-full max-w-2xl pb-28">
        <PageHeader title="Program" backTo="/portal/programs" />
        <div className="px-4 py-6 md:px-8">
          <div className="rounded-2xl border border-border bg-card px-6 py-10 text-center">
            <div className="text-[16px] font-semibold">
              {isError ? "Couldn't load this program" : "This program isn't available"}
            </div>
            <p className="mx-auto mt-1 max-w-[300px] text-sm text-muted-foreground">
              {isError ? "Check your connection." : "It may have been made private or removed."}
            </p>
            <div className="mt-5 flex justify-center gap-2">
              {isError && (
                <Button variant="secondary" onClick={() => refetch()}>
                  Try again
                </Button>
              )}
              <Button asChild variant={isError ? "ghost" : "default"}>
                <Link to="/portal/programs">Browse programs</Link>
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }
  return <Loaded key={p.id} p={p} autoStart={autoStart} />;
}

function Loaded({ p, autoStart }: { p: ProgramDetail; autoStart: boolean }) {
  const navigate = useNavigate();
  const { isSelfServe, clientId } = useServiceTier();
  const { isImpersonating } = useClientImpersonation();
  const userId = usePortalUserId();
  const { share, copy, remove, restore, moderate } = useProgramActions();
  const startFn = useServerFn(startMyProgram);
  const [reporting, setReporting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [managing, setManaging] = useState(false);
  // is this the program on their calendar? (started from it, still running)
  const current = useMyCurrentProgram(isSelfServe ? clientId : null, userId);
  const running =
    p.is_mine && current.origin.origin.kind === "own" && current.origin.origin.programId === p.id && !!current.roadmap;
  // another program they started is on their calendar: starting this one switches
  const replaces =
    !running && current.roadmap && current.origin.owned ? programHeading(current.roadmap.program) : null;
  // "Save a copy and start" lands here on the new copy: open the days picker once the tier is known
  const autoOpened = useRef(false);
  useEffect(() => {
    if (autoOpened.current || !autoStart || !p.is_mine || !isSelfServe || isImpersonating) return;
    autoOpened.current = true;
    setStarting(true);
  }, [autoStart, p.is_mine, isSelfServe, isImpersonating]);
  const tags = [goalLabel(p.goal), levelLabel(p.level)].filter(Boolean) as string[];
  const preview = isImpersonating;
  // one workout (a pasted session, say): it goes on a day, it isn't started as a program
  const oneWorkout = p.is_mine && !running && clientId ? singleWorkout(p.plan, p.title) : null;

  const onCopy = async (thenStart = false) => {
    if (preview) return toast.message("Preview only: this is how it looks to them.");
    try {
      const id = await copy.mutateAsync(p.id);
      toast.success(p.is_mine ? "Duplicated. It's in My programs." : "Saved to My programs. It's your copy to change.");
      navigate({
        to: "/portal/programs/$programId",
        params: { programId: id },
        search: thenStart ? { start: 1 } : {},
      } as any);
    } catch (e) {
      toast.error(programError(e, "Couldn't save a copy."));
    }
  };

  // an imported program: sharing it asks first whether they may (buying one rarely includes it)
  const imported = useImportedFrom(p.is_mine ? p.id : null);
  const [shareAsk, setShareAsk] = useState(false);
  const onShare = async (shared: boolean, confirmed = false) => {
    if (preview) return;
    if (shared && imported.data && !confirmed) {
      setShareAsk(true);
      return;
    }
    try {
      await share.mutateAsync({ id: p.id, shared });
      toast.success(shared ? "Shared with the crew" : "Only you can see it now");
    } catch (e) {
      toast.error(programError(e, "Couldn't change sharing."));
    }
  };

  const onDelete = async () => {
    try {
      await remove.mutateAsync(p.id);
      const id = p.id;
      const title = p.title;
      toast.success(`${title} deleted.`, {
        duration: 8000,
        action: {
          label: "Undo",
          onClick: () =>
            void restore
              .mutateAsync(id)
              .then(() => toast.success(`${title} is back in My programs.`))
              .catch((e) => toast.error(programError(e, "Couldn't undo it."))),
        },
      });
      navigate({ to: "/portal/programs", search: { tab: "mine" }, replace: true } as any);
    } catch (e) {
      toast.error(programError(e, "Couldn't delete it."));
    }
  };
  const deleteCopy = deleteSavedProgramCopy({
    title: p.title,
    shared: p.visibility === "community" && !p.hidden,
    running,
  });

  const onModerate = async (hide: boolean) => {
    try {
      await moderate.mutateAsync({
        id: p.id,
        hide,
        reason: hide ? "Taken down by the JF Effect team" : undefined,
      });
      toast.success(hide ? "Taken down" : "Back up");
    } catch (e) {
      toast.error(programError(e, "Couldn't change it."));
    }
  };

  // start opens the days picker; it reads like a library plan to the dialog
  const startPlan = { id: p.id, name: p.title, weeks: p.weeks, days_per_week: p.days_per_week };
  const startWith: StartPlanFn = (args) => startFn(args as any) as any;

  return (
    <div className="mx-auto w-full max-w-2xl pb-28">
      <PageHeader
        title={p.title}
        backTo="/portal/programs"
        actionsInline
        actions={
          <CardMenu
            name={p.title}
            ariaLabel="More"
            description="What you can do with this program"
            align="end"
            iconClassName="h-5 w-5"
            buttonClassName="h-10 w-10 p-0"
          >
            {p.is_mine ? (
              <>
                <CardMenuItem
                  onSelect={() => navigate({ to: "/portal/programs/new", search: { edit: p.id } } as any)}
                >
                  <Pencil className="mr-2 h-4 w-4" />
                  Edit program
                </CardMenuItem>
                <CardMenuItem onSelect={() => onCopy()}>
                  <Copy className="mr-2 h-4 w-4" />
                  Duplicate
                </CardMenuItem>
                <CardMenuSeparator />
                {/* deletes the saved program; what's on the calendar is ended from Manage */}
                <CardMenuItem
                  className="text-destructive focus:text-destructive"
                  onSelect={() => (preview ? toast.message("Preview only: this is how it looks to them.") : setDeleting(true))}
                  data-testid="program-delete"
                >
                  <Trash2 className="mr-2 h-4 w-4" />
                  Delete program
                </CardMenuItem>
              </>
            ) : (
              <CardMenuItem onSelect={() => setReporting(true)}>
                <Flag className="mr-2 h-4 w-4" />
                Report
              </CardMenuItem>
            )}
            {p.can_moderate && !p.is_mine && (
              <CardMenuItem onSelect={() => onModerate(!p.hidden)}>
                <ShieldOff className="mr-2 h-4 w-4" />
                {p.hidden ? "Put it back up" : "Take it down"}
              </CardMenuItem>
            )}
          </CardMenu>
        }
      />

      <div className="space-y-5 px-4 py-2 md:px-8">
        <ProgramCover program={p} priority className="rounded-2xl" />
        <div className="flex items-center gap-2.5">
          <UserAvatar
            src={p.author?.avatar_url ?? null}
            name={p.author?.name ?? "?"}
            size={32}
            expandable={false}
          />
          <div className="min-w-0">
            <div className="truncate text-[14px] font-medium">
              {p.is_mine ? (p.forked_from ? "Your copy" : "Built by you") : authorHandle(p.author)}
            </div>
            <div className="text-[13px] text-muted-foreground">{programMeta(p)}</div>
          </div>
        </div>

        {p.forked_from?.author && (
          <p className="text-[13px] text-muted-foreground">
            Based on a program by {authorHandle(p.forked_from.author)}
          </p>
        )}

        {p.hidden && (
          <div className="rounded-xl border border-border bg-muted px-3 py-2 text-[13px]">
            {p.is_mine
              ? "The JF Effect team took this program down from the crew. You can still use it yourself."
              : "Taken down. Only staff and the author can see it."}
            {p.hidden_reason ? ` (${p.hidden_reason})` : ""}
          </div>
        )}

        {p.description && (
          <p className="whitespace-pre-line text-[15px] leading-relaxed">{p.description}</p>
        )}

        {(tags.length > 0 || p.save_count > 0 || p.start_count > 0) && (
          <div className="flex flex-wrap items-center gap-1.5 text-[12px]">
            {tags.map((t) => (
              <span key={t} className="rounded-full bg-muted px-2.5 py-1 text-muted-foreground">
                {t}
              </span>
            ))}
            {p.save_count > 0 && (
              <span className="inline-flex items-center gap-1 px-1 text-muted-foreground">
                <Bookmark className="h-3.5 w-3.5" aria-hidden />
                {p.save_count} saved
              </span>
            )}
            {p.start_count > 0 && (
              <span className="inline-flex items-center gap-1 px-1 text-muted-foreground">
                <Play className="h-3.5 w-3.5" aria-hidden />
                {p.start_count} started
              </span>
            )}
          </div>
        )}

        {/* the one main action */}
        {p.is_mine ? (
          <div className="space-y-3">
            {running ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 rounded-xl bg-muted px-3 py-2.5 text-[14px]">
                  <CalendarCheck className="h-4 w-4 shrink-0" aria-hidden />
                  It's on your calendar. Edits reach the workouts you haven't done.
                </div>
                <div className="flex gap-2">
                  <Button asChild className="h-12 flex-1 text-[16px]">
                    <Link to="/portal/workouts">Open workouts</Link>
                  </Button>
                  {isSelfServe && current.origin.owned && (
                    <Button variant="outline" className="h-12 flex-1 text-[16px]" onClick={() => setManaging(true)}>
                      Manage
                    </Button>
                  )}
                </div>
              </div>
            ) : oneWorkout && clientId ? (
              <div className="space-y-1.5">
                <PutWorkoutOnDay clientId={clientId} programId={p.id} disabled={preview} />
                {isSelfServe && (
                  <Button
                    variant="ghost"
                    className="h-11 w-full text-muted-foreground"
                    onClick={() => (preview ? null : setStarting(true))}
                    disabled={preview}
                    data-start-as-program
                  >
                    {replaces ? "Switch to it as your program" : "Start it as a program"}
                  </Button>
                )}
              </div>
            ) : isSelfServe ? (
              <div className="space-y-1.5">
                <Button
                  className="h-12 w-full text-[16px]"
                  onClick={() => (preview ? null : setStarting(true))}
                  disabled={preview}
                >
                  <Play className="mr-2 h-4 w-4" aria-hidden />
                  {replaces ? "Switch to this program" : "Start this program"}
                </Button>
                {replaces && (
                  <p className="text-center text-[12px] text-muted-foreground" data-replaces-line>
                    {replacesLine(replaces)}
                  </p>
                )}
              </div>
            ) : (
              <p className="rounded-xl bg-muted px-3 py-2.5 text-[13px] text-muted-foreground">
                Your coach writes the program on your calendar. Show them this one in Messages if
                you want it in your plan.
              </p>
            )}
            <label className="flex min-h-[52px] items-center justify-between gap-3 rounded-2xl border border-border bg-card px-4">
              <span className="flex items-center gap-2 text-[15px]">
                <Globe2 className="h-4 w-4 text-muted-foreground" aria-hidden />
                Share with the crew
              </span>
              <Switch
                checked={p.visibility === "community" && !p.hidden}
                disabled={share.isPending || preview || p.hidden}
                onCheckedChange={(v) => void onShare(v)}
                aria-label="Share with the crew"
              />
            </label>
          </div>
        ) : (
          <div className="space-y-2">
            <Button
              className="h-12 w-full text-[16px]"
              onClick={() => onCopy(isSelfServe)}
              disabled={copy.isPending}
            >
              <Bookmark className="mr-2 h-4 w-4" aria-hidden />
              {isSelfServe ? (replaces ? "Save a copy and switch" : "Save a copy and start") : "Save a copy"}
            </Button>
            {isSelfServe && (
              <Button
                variant="secondary"
                className="h-11 w-full"
                onClick={() => onCopy(false)}
                disabled={copy.isPending}
              >
                Just save a copy
              </Button>
            )}
            <p className="text-center text-[12px] text-muted-foreground">
              {p.copied
                ? "You saved this before. A new copy is yours to change."
                : "Your copy is yours to change. The original stays as it is."}
              {isSelfServe && replaces ? ` ${replacesLine(replaces)}` : ""}
            </p>
          </div>
        )}

        <PlanView plan={detailPlan(p)} />
      </div>

      <ReportSheet kind="program" targetId={p.id} open={reporting} onOpenChange={setReporting} />
      {running && current.roadmap && current.origin.owned && (
        <ManageProgramSheet
          open={managing}
          onOpenChange={setManaging}
          name={programHeading(current.roadmap.program)}
          progressLine={programProgressLine({
            programWeek: current.roadmap.programWeek,
            totalWeeks: current.roadmap.totalWeeks,
            start: current.roadmap.start,
            end: current.roadmap.end,
            today: todayLocalISO(),
          })}
          origin={current.origin}
        />
      )}
      <StartPlanDialog
        plan={starting ? startPlan : null}
        open={starting}
        onOpenChange={setStarting}
        startWith={startWith}
      />
      <AlertDialog open={shareAsk} onOpenChange={setShareAsk}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Share an imported program?</AlertDialogTitle>
            <AlertDialogDescription>{IMPORTED_SHARE_WARNING}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it private</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setShareAsk(false);
                void onShare(true, true);
              }}
            >
              I may share it
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{deleteCopy.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2" data-delete-lines>
                {deleteCopy.lines.map((l) => (
                  <p key={l}>{l}</p>
                ))}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground"
              onClick={onDelete}
            >
              {deleteCopy.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Kept here too for older imports; it lives with the builder's helpers. */
export { prescription };
