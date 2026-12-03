import { Suspense, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { Archive, ArchiveRestore, Ban, Download, Flag, ImagePlus, Instagram, MoreHorizontal, Pencil, Sticker, Trash2, UserMinus } from "lucide-react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { NoteEditor } from "@/components/community/note-editor";
import { attachOfPost } from "@/components/community/post-attach";
import { EditPostSheet } from "@/components/community/edit-post-sheet";
import { WorkoutCoverEditor } from "@/components/community/workout-cover-editor";
import { isFilmPath } from "@/lib/workout-film";
import { PREVIEW_ONLY_MESSAGE, type CommunityPost } from "@/lib/community";
import { useClientImpersonation } from "@/lib/client-impersonation";
import { POST_LIST_KEYS, useArchivePost, useDeletePost, useLeavePost, useMyCommunityId, useRemoveNoteScene, useSetPostMedia, useUpdateNote } from "@/lib/community.queries";
import { makePostPicture } from "@/lib/post-pictures.functions";
import { extraScene, postSlides } from "@/lib/community";
import { isSpiritScene } from "@/components/community/spirit-scenes";
import { pictureKind } from "@/lib/post-pictures";
import { PostStickerEditor } from "@/components/community/sticker-editor";
import { InstagramShareSheet } from "@/components/community/lazy-sheets";
import { ReportSheet } from "@/components/community/report-sheet";
import { BlockConfirmSheet } from "@/components/community/block-person-sheet";
import { postArtCard, sendToInstagram } from "@/lib/instagram-export";
import { peekPostArt, postArtKey } from "@/lib/post-art";
import { deckOf } from "@/lib/post-decks";
import { useWeightUnit } from "@/lib/use-weight-unit";
import { useOpenedOnce } from "@/hooks/use-opened-once";

/**
 * The "…" on a post, Instagram-style. Your own post: Edit, Archive (only you
 * see it, in Archived on your profile, until you restore it) or Delete.
 * Coaches can also remove anyone's post and edit coach notes.
 * Named on someone else's post: Remove me (off the post and your profile).
 * Coaches, on any post: Share to Instagram, and on an automated post Save
 * image (its picture, the same file the feed shows: the share sheet's Save
 * Image on a phone, a download on a computer), and on Saturday's scene post
 * New picture (made by an image model, post-pictures.server.ts). Never in
 * View as client.
 * `onGone` runs after an archive or delete (e.g. to close the detail view).
 * `unit`: the one the feed painted its picture in.
 */
export function PostActions({ post, viewerIsStaff, onGone, className, unit: shownUnit }: { post: CommunityPost; viewerIsStaff: boolean; onGone?: () => void; className?: string; unit?: "kg" | "lb" }) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editingCover, setEditingCover] = useState(false);
  const [sticker, setSticker] = useState(false);
  // every post in the feed carries this menu: its dialogs mount the first time they open (then stay, for their exit)
  const deleteMounted = useOpenedOnce(confirmDelete);
  const editMounted = useOpenedOnce(editing);
  const stickerMounted = useOpenedOnce(sticker);
  // mounted on first tap, like Instagram
  const [reporting, setReporting] = useState<boolean | null>(null);
  const [blocking, setBlocking] = useState<boolean | null>(null);
  // mounted on first open (a feed of posts never runs it for nothing), kept for its closing slide
  const [ig, setIg] = useState<boolean | null>(null);
  const del = useDeletePost();
  const archive = useArchivePost();
  const updateNote = useUpdateNote();
  const setMedia = useSetPostMedia();
  const removeScene = useRemoveNoteScene();
  // Saturday's drawn scene (only while there's no photo: a photo is the cover)
  const drawn = post.series === "saturday_spirit" && !post.media_type ? extraScene(post.series_extra) : null;
  const sceneKey = drawn && isSpiritScene(drawn) ? drawn : null;
  const leave = useLeavePost();
  const me = useMyCommunityId();
  // a coach viewing as a client sees the client's menu, but nothing in it acts as them
  const { isImpersonating } = useClientImpersonation();
  const act = (fn: () => void) => () => (isImpersonating ? void toast.message(PREVIEW_ONLY_MESSAGE) : fn());
  const { unit: myUnit } = useWeightUnit();
  const unit = shownUnit ?? myUnit;

  const mine = post.is_mine;
  const isNote = post.kind === "note";
  const archived = !!post.archived_at;
  const canEdit = mine || (isNote && viewerIsStaff);
  const canDelete = mine || viewerIsStaff;
  const onIt = !mine && !!me && (post.mentions ?? []).some((m) => m.user_id === me);
  const canInstagram = viewerIsStaff && !isImpersonating && !post.story;
  // an automated post's painted picture (a post with its own photo saves those from Share to Instagram)
  const artCard = canInstagram ? postArtCard(post) : null;
  // an automated post's photo: one made for it (or another one), unless the coach put their own photo on
  const canPicture = canInstagram && !!pictureKind(post) && (!post.media_path || post.media_path.includes("/post-pictures/"));
  const qc = useQueryClient();
  const makePicture = useServerFn(makePostPicture);
  const [making, setMaking] = useState(false);
  // anyone can report someone else's post to the team (staff remove it instead), and block its author (never a coach)
  const canReport = !mine && !viewerIsStaff;
  const canBlock = canReport && !post.author.is_coach;
  if (!canEdit && !canDelete && !onIt && !canInstagram && !canReport) return null;

  const newPicture = async () => {
    setMaking(true);
    const id = toast.loading("Making a new picture…", { description: "About half a minute." });
    try {
      const r = await makePicture({ data: { postId: post.id } });
      if (!r.ok) return void toast.error("Couldn't make a picture", { id, description: r.reason });
      // a daily picture is remade in the background, checked first, and swapped in place
      if ("queued" in r && r.queued) return void toast.success("A new picture is being made", { id, description: "It replaces this one in a few minutes, once it passes its check." });
      for (const queryKey of POST_LIST_KEYS) await qc.invalidateQueries({ queryKey: [...queryKey] });
      void qc.invalidateQueries({ queryKey: ["community-post"] });
      toast.success("New picture is up", { id, description: "Not it? Tap New picture again." });
    } catch (e: any) {
      toast.error("Couldn't make a picture", { id, description: e?.message ?? undefined });
    } finally {
      setMaking(false);
    }
  };

  // the file is already made (it's the picture on screen), so the share sheet opens from this tap
  const saveImage = () => {
    // a deck: every slide that's ready (the cover first); anything else: its one card
    const count = artCard === "deck" ? (deckOf(post)?.slides.length ?? 1) : 1;
    const arts = artCard ? Array.from({ length: count }, (_, i) => peekPostArt(postArtKey(post, artCard, unit, i))) : [];
    if (!arts.length || arts.some((a) => !a)) return void toast.message("The picture is still being made. Try again in a second.");
    void sendToInstagram(arts.map((a) => a!.file), null).then(({ outcome }) => {
      if (outcome === "again") toast.message("Tap Save image once more.");
      else if (outcome === "saved") toast.success("Picture saved");
      else if (outcome === "failed") toast.error("Couldn't save the picture");
    });
  };

  const setArchived = (on: boolean) =>
    archive.mutate(
      { postId: post.id, archive: on },
      {
        onSuccess: () => {
          if (on) {
            toast.success("Archived. Only you can see it now.", {
              description: "Find it in Archived on your profile.",
              action: { label: "Undo", onClick: () => archive.mutate({ postId: post.id, archive: false }) },
            });
            onGone?.();
          } else toast.success("Restored to your profile");
        },
        onError: (e: any) => toast.error(e?.message ?? "Couldn't do that"),
      },
    );

  const remove = () =>
    del.mutate(post, {
      onSuccess: () => {
        toast.success(mine ? "Post deleted" : "Post removed");
        onGone?.();
      },
      onError: (e: any) => toast.error(e?.message ?? "Couldn't remove that post"),
    });

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" className={className ?? "grid h-9 w-9 place-items-center rounded-full text-muted-foreground hover:bg-muted"} aria-label="Post options">
            <MoreHorizontal className="h-4 w-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-[180px]">
          {canInstagram && (
            <>
              <DropdownMenuItem onSelect={act(() => setIg(true))} data-share-instagram>
                <Instagram className="mr-2 h-4 w-4" /> Share to Instagram
              </DropdownMenuItem>
              {artCard && (
                <DropdownMenuItem onSelect={act(saveImage)} data-save-image>
                  <Download className="mr-2 h-4 w-4" /> Save image
                </DropdownMenuItem>
              )}
              {canPicture && (
                <DropdownMenuItem onSelect={act(() => void newPicture())} disabled={making} data-new-picture>
                  <ImagePlus className="mr-2 h-4 w-4" /> New picture
                </DropdownMenuItem>
              )}
              {(onIt || canEdit || canDelete) && <DropdownMenuSeparator />}
            </>
          )}
          {onIt && (
            <DropdownMenuItem
              disabled={leave.isPending}
              onSelect={act(() =>
                leave.mutate(post.id, {
                  onSuccess: () => toast.success("You're off this post", { description: "It's no longer on your profile." }),
                  onError: (e: any) => toast.error(e?.message ?? "Couldn't do that"),
                }),
              )}
            >
              <UserMinus className="mr-2 h-4 w-4" /> Remove me from this post
            </DropdownMenuItem>
          )}
          {canEdit && (
            <DropdownMenuItem onSelect={act(() => setEditing(true))}>
              <Pencil className="mr-2 h-4 w-4" /> Edit
            </DropdownMenuItem>
          )}
          {mine && post.media_type === "video" && !!post.completion_id && isFilmPath(post.media_path) && (
            <DropdownMenuItem onSelect={act(() => setEditingCover(true))}>
              <ImagePlus className="mr-2 h-4 w-4" /> Edit cover
            </DropdownMenuItem>
          )}
          {mine && post.visibility === "community" && !archived && (
            <DropdownMenuItem onSelect={act(() => setSticker(true))}>
              <Sticker className="mr-2 h-4 w-4" /> {post.sticker ? "Story sticker" : "Add a story sticker"}
            </DropdownMenuItem>
          )}
          {mine && (
            <DropdownMenuItem onSelect={act(() => setArchived(!archived))} disabled={archive.isPending}>
              {archived ? <ArchiveRestore className="mr-2 h-4 w-4" /> : <Archive className="mr-2 h-4 w-4" />}
              {archived ? "Show on profile" : "Archive"}
            </DropdownMenuItem>
          )}
          {canDelete && (
            <>
              {canEdit && <DropdownMenuSeparator />}
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={act(() => setConfirmDelete(true))}>
                <Trash2 className="mr-2 h-4 w-4" /> {mine ? "Delete" : "Remove post"}
              </DropdownMenuItem>
            </>
          )}
          {canReport && (
            <>
              {onIt && <DropdownMenuSeparator />}
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={act(() => setReporting(true))} data-report-post>
                <Flag className="mr-2 h-4 w-4" /> Report
              </DropdownMenuItem>
              {canBlock && (
                <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={act(() => setBlocking(true))} data-block-post-author>
                  <Ban className="mr-2 h-4 w-4" /> Block {post.author.name.split(" ")[0]}
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      {editingCover && <WorkoutCoverEditor post={post} onClose={() => setEditingCover(false)} />}
      {deleteMounted && <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{mine ? "Delete this post?" : "Remove this post?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {mine
                ? `It's gone for good, fire and comments too.${isNote ? "" : " Your workout itself isn't touched."}${archived ? "" : " You can archive it instead to just hide it."}`
                : isNote
                  ? "It disappears from the community for everyone."
                  : "It disappears from the community for everyone. The athlete's workout isn't touched."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            {mine && !archived && (
              <AlertDialogAction className="bg-secondary text-secondary-foreground hover:bg-secondary/80" onClick={() => setArchived(true)}>
                Archive instead
              </AlertDialogAction>
            )}
            <AlertDialogAction className="bg-destructive text-destructive-foreground hover:bg-destructive/90" onClick={remove}>
              {mine ? "Delete" : "Remove"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>}

      {!editMounted ? null : isNote ? (
        <NoteEditor
          open={editing}
          title="Edit post"
          initial={post.caption ?? ""}
          quote={post.quote ? { text: post.quote, author: post.quote_author ?? null } : null}
          saving={updateNote.isPending || setMedia.isPending || removeScene.isPending}
          onClose={() => setEditing(false)}
          media={{ initial: postSlides(post), key: post.id }}
          scene={sceneKey ? { key: sceneKey, onRemove: () => removeScene.mutateAsync(post.id) } : undefined}
          // a GIF / voice memo is the author's own (staff can fix the words of anyone's note)
          attach={mine ? { initial: attachOfPost(post), key: post.id } : undefined}
          // a member's photo post can lose its words; a coach's text post can't
          wordsOptional={!post.author.is_coach}
          onSave={async (body, _poll, media) => {
            await updateNote.mutateAsync({ postId: post.id, body });
            if (media) await setMedia.mutateAsync({ postId: post.id, media });
            toast.success("Post updated");
            return post.id;
          }}
        />
      ) : (
        <EditPostSheet post={editing ? post : null} onClose={() => setEditing(false)} />
      )}
      {mine && stickerMounted && <PostStickerEditor post={post} open={sticker} onClose={() => setSticker(false)} />}
      {canInstagram && ig !== null && (
        <Suspense fallback={null}>
          <InstagramShareSheet post={post} open={ig} onOpenChange={setIg} unit={unit} />
        </Suspense>
      )}
      {canReport && reporting !== null && (
        <ReportSheet kind={post.story ? "story" : "post"} targetId={post.id} author={post.author} open={reporting} onOpenChange={setReporting} onReported={onGone} />
      )}
      {canBlock && blocking !== null && <BlockConfirmSheet author={post.author} blocked={false} open={blocking} onOpenChange={setBlocking} onDone={onGone} />}
    </>
  );
}
