import { useEffect, useRef, useState, Suspense, type ReactNode } from "react";
import { LockKeyhole, UserRoundPlus } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { resumableWorkoutRoute } from "@/lib/route-persistence";
import { inProgressWorkoutDay } from "@/lib/workout-resume";
import {
  acknowledgeMembershipReminder,
  hasRecentMembershipAcknowledgement,
  MEMBERSHIP_REMINDER_RECEIPT_PREFIX,
  retryMembershipReminderSync,
  shouldShowMembershipReminder,
} from "@/lib/membership-reminder";
import { FullPageLoader } from "@/components/full-page-loader";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

const ReferralDialog = lazyWithRetry(() => import("@/components/community/membership-referral-dialog")
  .then(({ MembershipReferralDialog }) => ({ default: MembershipReferralDialog })));
const Agreements = lazyWithRetry(() => import("@/components/legal/agreements-sheet")
  .then(({ AgreementsSheet }) => ({ default: AgreementsSheet })));

const RESUME_AFTER_MS = 30 * 60 * 1000;
function quietLanding() {
  return /^\/(admin|portal|coach|m)(\/community)?\/?$/.test(window.location.pathname)
    && !document.querySelector('[role="dialog"], [role="alertdialog"], [contenteditable="true"]:focus, input:focus, textarea:focus')
    && !inProgressWorkoutDay();
}

export function MembershipReminderGate({ children }: { children: ReactNode }) {
  const { user, accountRole, preview } = useAuth();
  const { isImpersonating } = useClientImpersonation();
  // A read-only preview must never submit an acknowledgement for either person.
  if (!user || isImpersonating || preview) return <>{children}</>;
  const team = !!accountRole && accountRole !== "member" && accountRole !== "client";
  return <AccountReminder key={user.id} userId={user.id} team={team}>{children}</AccountReminder>;
}

function AccountReminder({ userId, team, children }: { userId: string; team: boolean; children: ReactNode }) {
  const [entered, setEntered] = useState(() => hasRecentMembershipAcknowledgement(userId));
  const [open, setOpen] = useState(false);
  const [agreements, setAgreements] = useState(false);
  const [referral, setReferral] = useState(false);
  const tapped = useRef(false);
  const primary = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let live = true;
    let hiddenAt: number | null = null;
    async function check(atEntry: boolean) {
      if (!atEntry && !quietLanding()) return;
      // Restoring an interrupted workout is part of the same session.
      const restored = atEntry && window.location.pathname.startsWith("/portal/workouts/")
        && resumableWorkoutRoute(userId)?.split("?")[0] === window.location.pathname;
      const due = !restored && await shouldShowMembershipReminder(userId).catch(() => false);
      if (!live) return;
      if (due && !hasRecentMembershipAcknowledgement(userId) && (atEntry || quietLanding())) {
        tapped.current = false;
        setOpen(true);
      } else {
        setEntered(true);
      }
    }
    const sync = () => retryMembershipReminderSync(userId);
    const onStorage = (event: StorageEvent) => {
      if (event.key === MEMBERSHIP_REMINDER_RECEIPT_PREFIX + userId && hasRecentMembershipAcknowledgement(userId)) {
        setOpen(false);
        setEntered(true);
      }
    };
    const onVisibility = () => {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      sync();
      if (hiddenAt !== null && Date.now() - hiddenAt >= RESUME_AFTER_MS) void check(false);
      hiddenAt = null;
    };
    void check(true);
    window.addEventListener("online", sync);
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      live = false;
      window.removeEventListener("online", sync);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [userId]);

  function enter(invite: boolean) {
    if (tapped.current) return;
    tapped.current = true;
    setOpen(false);
    setEntered(true);
    setReferral(invite);
    acknowledgeMembershipReminder(userId);
  }
  return <>
    {entered ? children : open ? <div className="min-h-dvh bg-background" /> : <FullPageLoader />}
    <AlertDialog open={open}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-sm gap-3 overflow-y-auto rounded-2xl p-5 sm:rounded-2xl"
        overlayClassName="bg-black/60" onEscapeKeyDown={(event) => event.preventDefault()}
        onOpenAutoFocus={(event) => { event.preventDefault(); primary.current?.focus(); }}>
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary"><LockKeyhole className="size-5" aria-hidden /></span>
          <AlertDialogTitle className="text-xl tracking-tight">Sharing and privacy</AlertDialogTitle>
        </div>
        <AlertDialogDescription className="text-[15px] leading-relaxed">
          <strong className="block font-semibold text-foreground">
            {team
              ? "Share client information only with people authorized to see it."
              : "Please don’t share JF Effect workout plans, nutrition plans or coaching materials outside the app without our permission."}
          </strong>
          <span className="mt-2 block">
            {team
              ? "Keep your login private. Don’t copy the app or share its workout plans, nutrition plans or coaching materials outside JF Effect without our permission."
              : "Keep your login private. Don’t copy the app or pass along anyone else’s private information. You can share your own progress and recaps."}
          </span>
        </AlertDialogDescription>
        <button type="button" className="min-h-11 w-fit text-sm font-medium text-muted-foreground underline underline-offset-4" onClick={() => setAgreements(true)}>View my agreements</button>
        <div className="grid gap-1">
          <Button ref={primary} type="button" className="h-12 w-full rounded-xl text-base" onClick={() => enter(false)}>Got it</Button>
          <Button type="button" variant="ghost" className="h-11 w-full text-primary" onClick={() => enter(true)}><UserRoundPlus aria-hidden />Got it &amp; invite a friend</Button>
        </div>
      </AlertDialogContent>
    </AlertDialog>
    {agreements && <Suspense fallback={null}><Agreements open onOpenChange={setAgreements} /></Suspense>}
    {referral && <Suspense fallback={null}><ReferralDialog open onOpenChange={setReferral} /></Suspense>}
  </>;
}
