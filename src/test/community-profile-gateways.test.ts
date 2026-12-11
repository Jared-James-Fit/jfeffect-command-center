import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const read = (f: string) => readFileSync(f, "utf8");

describe("ways into a profile (Instagram, TikTok, Strava)", () => {
  it("opens someone's profile from their story: the photo and the name, the story sliding away first", () => {
    const stories = read("src/components/community/crew-stories.tsx");
    expect(stories).toContain("onOpenPerson?: (a: CommunityAuthor) => void;");
    expect(stories).toContain("window.setTimeout(() => onOpenPerson(a), 230);");
    expect(stories).toContain('aria-label={group.mine ? "Open your profile" : `Open ${who.name}\'s profile`} data-story-profile');
    expect(stories).toContain("data-story-profile-name");
    // who saw your story (its viewers), and who answered its sticker, open the same way
    expect(stories).toContain("onOpenAuthor={onOpenPerson}\n        renderPreview={(m) => <StoryFrame post={m} unit={unit} />}");
    expect(stories).toContain("<StorySticker\n                post={post}\n                onComposing={setComposing}\n                onOpenPerson={openPerson}");
    expect(read("src/components/community/story-sticker.tsx")).toContain("data-sticker-answer-person");
    expect(read("src/components/community/community-screen.tsx")).toContain("onOpenPerson={openAuthor}");
  });

  it("opens a commenter's profile from the comments, in the sheet and on the post page", () => {
    const comments = read("src/components/community/comments-sheet.tsx");
    expect(comments).toContain("onOpenAuthor={onOpenAuthor ? (a) => { onClose(); onOpenAuthor(a); } : undefined}");
    expect(comments).toContain("const toProfile = onOpenAuthor && !c.pending ? () => onOpenAuthor(c.author) : undefined;");
    expect(read("src/components/community/community-screen.tsx")).toContain("onClose={() => setCommentsFor(null)} onOpenAuthor={openAuthor} />");
    expect(read("src/components/community/post-detail.tsx")).toContain("<CommentThread post={post} viewerIsStaff={viewerIsStaff} inline onOpenAuthor={onOpenAuthor} />");
  });

  it("opens your own profile from your photo at the top right of Crew's bar (not while a coach views as a client)", () => {
    const screen = read("src/components/community/community-screen.tsx");
    expect(screen).toContain('type Tab = "feed" | "rankings" | "you" | "members" | "activity" | "manage" | CrewPrivateSection;');
    // no Feed · Rankings · You toggle any more: your photo in the bar is the way in
    expect(screen).not.toContain('role="tablist" aria-label="Crew view"');
    expect(screen).toContain('<BarButton label="Your profile" onClick={openMe} data-my-profile>');
    expect(screen).toContain("<MyTabPhoto size={27} />");
    // it keeps its place in the URL (#you), and Crew's own button (no hash) brings you back to the feed
    expect(screen).toContain('void navigate({ to: ".", hash: "you", replace: true, resetScroll: false });');
    expect(screen).toContain('else if (!routeHash || routeHash === "feed") setScope((sc) => (sc.kind === "rankings" || sc.kind === "you" || sc.kind === "manage" || isCrewPrivateSection(sc.kind) ? { kind: "feed" } : sc));');
    // a page with ‹ back to the feed, and the app's ☰ (Instagram's profile menu)
    expect(screen).toContain('const youAsPage = scope.kind === "you";');
    expect(screen).toContain('<BarButton label="Crew settings" onClick={openCrewSettings} data-crew-more>');
    // the coach's Crew page is the same screen, so the same photo button (Nov 14 2026)
    const hub = read("src/components/community/admin-community-hub.tsx");
    expect(hub).toContain("<CommunityScreen\n        coach={{");
    expect(hub).not.toContain("<MyTabPhoto");
  });

  it("sends your own id to your own profile (edit photo and bio), anyone else's to theirs", () => {
    const screen = read("src/components/community/community-screen.tsx");
    // the portal user (the client a coach is viewing as), never the coach's own login
    expect(screen).toContain("meRef.current = [portalUserId, myId];");
    expect(screen).toContain('return meRef.current.includes(id) ? { kind: "you" } : { kind: "author"');
  });
});
