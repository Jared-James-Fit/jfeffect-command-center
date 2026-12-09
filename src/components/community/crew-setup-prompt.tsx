import { useEffect, useState } from "react";
import { useAuth } from "@/lib/auth";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { useCommunityProfile } from "@/lib/community.queries";
import { useCrewPreferences, useCoachSnapshot } from "@/lib/crew-preferences.queries";
import { crewSetupPrompt } from "@/lib/crew-preferences";
import { CrewPreferencesSheet } from "@/components/community/crew-preferences-sheet";
import { CoachSnapshotSheet } from "@/components/community/coach-snapshot";

const promptedAt = new Map<string, number>();
const QUIET_MS = 12 * 60 * 60 * 1000;
export function CrewSetupPrompt({ eligible, userId }: { eligible: boolean; userId?: string | null }) {
  const { user, role, viewOnly } = useAuth();
  const { isImpersonating } = useClientImpersonation();
  const account = user?.id ?? null;
  const canShow = eligible && !!account && !viewOnly && !isImpersonating;
  const prefs = useCrewPreferences(canShow);
  const profile = useCommunityProfile(canShow ? userId ?? account : null);
  const isCoach = role === "coach" || role === "admin" || !!profile.data?.author.is_coach;
  const canonical = profile.data?.author.user_id ?? userId ?? account ?? "";
  const snapshot = useCoachSnapshot(canonical, canShow && !!prefs.data && isCoach);
  const resolved = profile.isSuccess && (!isCoach || snapshot.isSuccess);
  const next = crewSetupPrompt(prefs.data, snapshot.data, resolved);
  const [open, setOpen] = useState<"coach"|"preferences"|null>(null);
  useEffect(() => {
    if (!canShow || !account || !next || (promptedAt.has(account) && Date.now()-(promptedAt.get(account)??0)<QUIET_MS)) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState !== "visible" || document.querySelector('[role="dialog"][data-state="open"]') || window.scrollY > window.innerHeight * 0.5) return;
      promptedAt.set(account,Date.now());
      setOpen(next);
    }, 1200);
    return () => window.clearTimeout(timer);
  }, [canShow,account,next]);
  useEffect(()=>{if(!canShow)setOpen(null);},[canShow]);
  if(!canShow||!open)return null;
  return open==="coach" ? <CoachSnapshotSheet key={canonical} userId={canonical} open onOpenChange={v=>{if(!v)setOpen(null);}} editFirst automatic initialBio={profile.data?.bio} initialSpecialties={profile.data?.disciplines}/> :
    <CrewPreferencesSheet open onOpenChange={v=>{if(!v)setOpen(null);}} automatic/>;
}
