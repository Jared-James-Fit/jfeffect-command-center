import { Suspense, useState, type ReactNode } from "react";
import { Archive, Bookmark, ChevronRight, Lock, ShieldCheck, UserX, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { ErrorState, OfflineState } from "@/components/loading";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { useCommunityProfile, useMyArchived, useMyCommunitySettings, usePostMediaUrls } from "@/lib/community.queries";
import { useSetDiscoverable } from "@/lib/community-discover";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { lazyWithRetry } from "@/lib/lazy-chunk";
import { useAuth } from "@/lib/auth";
import { CoachPublicRow, PostMyFilmRow, PrivateAccountRow } from "@/components/community/privacy-settings";
import { CrewGuidelinesSheet } from "@/components/community/crew-rules-sheet";
import { CloseFriendsButton, FollowRequestsButton } from "@/components/community/follow-button";
import { GridSkeleton, PostGrid } from "@/components/community/post-grid";
import { SavedView } from "@/components/community/saved-view";
import { PageHelpButton } from "@/components/tutorials/page-help";
import { CrewPreferencesRow } from "@/components/community/crew-preferences-sheet";
import { CoachSnapshotEditRow } from "@/components/community/coach-snapshot";
import { useCrewPreferencesReady } from "@/lib/crew-preferences.queries";
import { gridPostIds, type ProfilePostGrid } from "@/lib/profile-post-navigation";
import type { CommunityAuthor, CommunityPost } from "@/lib/community";

const BlockedPeopleSheet = lazyWithRetry(() => import("@/components/messages/inbox-parts").then((m) => ({ default: m.BlockedPeopleSheet })));

export type CrewPrivateSection = "crew-settings" | "crew-privacy" | "saved" | "archived";
export function isCrewPrivateSection(kind: string): kind is CrewPrivateSection {
  return kind === "crew-settings" || kind === "crew-privacy" || kind === "saved" || kind === "archived";
}

type PrivatePageProps = {
  userId: string;
  section: CrewPrivateSection;
  unit: "kg" | "lb";
  previewOnly: boolean;
  onNavigate: (section: CrewPrivateSection) => void;
  onOpenPost: (post: CommunityPost, grid?: ProfilePostGrid) => void;
  onOpenPerson: (person: CommunityAuthor) => void;
};

/** Never mount an owner-only query from a different person's profile. */
export function CrewPrivatePage({ userId, section, unit, previewOnly, onNavigate, onOpenPost, onOpenPerson }: PrivatePageProps) {
  const profile = useCommunityProfile(userId);
  const { isImpersonating } = useClientImpersonation();
  const { viewOnly } = useAuth();
  const readOnly = previewOnly || isImpersonating || viewOnly;
  if (profile.isError && !profile.data) return <ErrorState error={profile.error} what="your Crew settings" onRetry={() => profile.refetch()} retrying={profile.isFetching} />;
  if (profile.fetchStatus === "paused" && !profile.data) return <OfflineState what="your Crew settings" />;
  if (profile.isLoading || !profile.data) return <Skeleton className="mt-4 h-28 w-full rounded-xl" />;
  if (!profile.data.is_me || profile.data.blocked) return <p className="px-3 py-8 text-center text-sm text-muted-foreground">Open your own Crew profile to use these settings.</p>;
  if (section === "saved") return <SavedView unit={unit} onOpenPost={onOpenPost} readOnly={!!readOnly} />;
  if (section === "archived") return <ArchiveView userId={userId} unit={unit} onOpenPost={onOpenPost} readOnly={!!readOnly} />;
  if (section === "crew-privacy") return <CrewPrivacyView isCoach={profile.data.author.is_coach} readOnly={!!readOnly} />;
  return <CrewSettingsView author={profile.data.author} bio={profile.data.bio} specialties={profile.data.disciplines} isCoach={profile.data.author.is_coach} readOnly={!!readOnly} onNavigate={onNavigate} onOpenPerson={onOpenPerson} />;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="space-y-1.5">
    <h2 className="px-3 text-[12px] font-semibold text-muted-foreground">{title}</h2>
    <div className="divide-y divide-border/50 overflow-hidden rounded-xl border border-border/60 bg-card">{children}</div>
  </section>;
}

function SettingRow({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick: () => void }) {
  return <button type="button" onClick={onClick} className="flex min-h-[48px] w-full items-center gap-3 px-3 py-2 text-left text-[14px] font-medium active:bg-muted">
    <Icon className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
    <span className="min-w-0 flex-1">{label}</span>
    <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
  </button>;
}

function CrewSettingsView({ author, bio, specialties, isCoach, readOnly, onNavigate, onOpenPerson }: { author: CommunityAuthor; bio: string | null; specialties?: string[]; isCoach: boolean; readOnly: boolean; onNavigate: PrivatePageProps["onNavigate"]; onOpenPerson: PrivatePageProps["onOpenPerson"] }) {
  const [blocked, setBlocked] = useState(false);
  const [guidelines, setGuidelines] = useState(false);
  const preferencesReady = useCrewPreferencesReady(!readOnly);
  return <div className="space-y-5 pt-2" data-crew-settings>
    <Section title="Your content">
      <SettingRow icon={Bookmark} label="Saved" onClick={() => onNavigate("saved")} />
      <SettingRow icon={Archive} label="Archive" onClick={() => onNavigate("archived")} />
    </Section>
    {!readOnly && preferencesReady && <Section title="Personalization">
      <CrewPreferencesRow />
      {isCoach && <CoachSnapshotEditRow userId={author.user_id} bio={bio} specialties={specialties} />}
    </Section>}
    <Section title="Privacy & connections">
      <SettingRow icon={Lock} label="Account privacy" onClick={() => onNavigate("crew-privacy")} />
      {!isCoach && !readOnly && <CloseFriendsButton variant="menu" />}
      {!isCoach && !readOnly && <FollowRequestsButton variant="menu" onOpen={onOpenPerson} />}
      {!readOnly && <SettingRow icon={UserX} label="Blocked accounts" onClick={() => setBlocked(true)} />}
    </Section>
    {readOnly && <p className="px-3 text-xs text-muted-foreground">Account and connection changes are only available from your own login.</p>}
    <Section title="Help">
      <PageHelpButton placement="menu" menuLabel="Crew guide & FAQ" />
      <SettingRow icon={ShieldCheck} label="Community guidelines" onClick={() => setGuidelines(true)} />
    </Section>
    {blocked && !readOnly && <Suspense fallback={null}><BlockedPeopleSheet open={blocked} onOpenChange={setBlocked} /></Suspense>}
    {guidelines && <CrewGuidelinesSheet open={guidelines} onOpenChange={setGuidelines} />}
  </div>;
}

function CrewPrivacyView({ isCoach, readOnly }: { isCoach: boolean; readOnly: boolean }) {
  const q = useMyCommunitySettings(!readOnly);
  const setDiscoverable = useSetDiscoverable();
  if (readOnly) return <p className="px-3 py-8 text-center text-sm text-muted-foreground">Privacy settings can only be changed from your own login.</p>;
  if (q.isError && !q.data) return <ErrorState error={q.error} what="privacy settings" onRetry={() => q.refetch()} retrying={q.isFetching} />;
  if (!q.data) return <Skeleton className="mt-3 h-28 w-full rounded-xl" />;
  return <div className="space-y-2 pt-2">
    <p className="px-3 text-[13px] text-muted-foreground">Control who sees your posts and how people find you.</p>
    <div className="overflow-hidden rounded-xl border border-border/70 bg-card" data-privacy-settings>
      {isCoach ? <CoachPublicRow /> : <PrivateAccountRow />}
      <PostMyFilmRow />
      {!isCoach && <label className="flex min-h-[52px] items-center justify-between gap-3 px-3.5 py-3" data-discoverable-switch>
        <span className="min-w-0">
          <span className="block text-[13px] font-bold">Suggest my account</span>
          <span className="block text-[11.5px] leading-snug text-muted-foreground">Show me in Search and suggestions to people I’m not connected with. People I follow or who follow me can always find me.</span>
        </span>
        <Switch checked={q.data.discoverable !== false} disabled={setDiscoverable.isPending} aria-label="Suggest my account" onCheckedChange={(on) => setDiscoverable.mutate(on, { onError: (e: any) => toast.error(e?.message ?? "Couldn't save that") })} />
      </label>}
    </div>
  </div>;
}

function ArchiveView({ userId, unit, onOpenPost, readOnly }: { userId: string; unit: "kg" | "lb"; onOpenPost: PrivatePageProps["onOpenPost"]; readOnly: boolean }) {
  const q = useMyArchived(true);
  const posts = q.data ?? [];
  const { data: urls } = usePostMediaUrls(posts);
  return <div className="space-y-3 pt-1" data-crew-archive>
    <p className="flex items-center gap-1.5 text-[12px] font-semibold text-muted-foreground">
      <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden /> {readOnly ? "Only the account owner can manage archived posts." : "Only you can see these. Open a post to restore it to your profile."}
    </p>
    {q.isLoading ? <GridSkeleton /> : q.isError && !q.data ? (
      <ErrorState error={q.error} what="archived posts" onRetry={() => q.refetch()} retrying={q.isFetching} />
    ) : posts.length ? (
      <PostGrid posts={posts} urls={urls} unit={unit} onTap={(post) => onOpenPost(post, { userId, kind: "archived", ids: gridPostIds(posts, "archived") })} />
    ) : <div className="rounded-xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">Nothing archived yet.</div>}
  </div>;
}
