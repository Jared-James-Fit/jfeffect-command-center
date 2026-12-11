/**
 * Crew's video elements: made once and reused, never one per clip. The feed
 * borrows from FEED_POOL (`acquireFeedVideo` / `releaseFeedVideo`), the
 * full-screen clips keep REEL_SLOTS of their own, moved page to page
 * (`reelVideo`).
 *
 * Why: clips play with sound by default, and an iPhone (Safari and the
 * home-screen app) lets a video make sound only once that element was first
 * played from a tap. A new element per clip would go quiet on every clip.
 * Every real tap anywhere (`click`, a `touchend` that didn't move, a key)
 * allows every pooled element sound from then on (`unlockVideoSound`), and a
 * feed clip that had to start muted gets its sound on that same tap (and the
 * tap does nothing else to it, `justGaveSound`). A swipe's end tries too, in
 * case the phone counts it, until the first time it says no
 * (`swipeUnlocks`), so a feed you only swipe through gets its sound the
 * moment the phone allows it. The installed app (Capacitor) never asks, so
 * there clips have sound from the first one.
 */
import { appAudioForeground } from "@/lib/app-sounds";
import { REEL_SLOTS } from "@/lib/reels";

/**
 * Enough for the post on screen, the slides either side of it in a carousel
 * (they keep theirs, so a swipe never starts cold) and the posts within two
 * screens; past it a clip gets a new element, which waits for a tap for sound.
 */
export const FEED_POOL = 8;

/** Every element made here (pooled, plus any extra a busy feed borrowed). */
const known = new Set<HTMLVideoElement>();
/** Elements that have played with sound from a tap (the phone allows them sound now). */
const unlocked = new WeakSet<HTMLVideoElement>();
/** Feed clips playing muted only because the phone held their sound back. */
const blocked = new Set<HTMLVideoElement>();
/**
 * Feed clips that should be playing but the phone wouldn't start at all, even
 * muted, without a tap (an iPhone in Low Power Mode refuses every video that
 * starts by itself). They show a play button, and the next tap anywhere starts
 * them inside that tap (`unlockVideoSound`).
 */
const refused = new Set<HTMLVideoElement>();
let reels: HTMLVideoElement[] | null = null;
let feed: HTMLVideoElement[] | null = null;
const feedFree: HTMLVideoElement[] = [];

function make(): HTMLVideoElement {
  const v = document.createElement("video");
  v.setAttribute("playsinline", "");
  v.setAttribute("webkit-playsinline", "");
  v.setAttribute("disableremoteplayback", "");
  v.playsInline = true;
  v.loop = true;
  known.add(v);
  return v;
}

function ensure() {
  if (typeof document === "undefined") return;
  if (!reels)
    reels = Array.from({ length: REEL_SLOTS }, () => {
      // the full-screen clips buffer the ones either side whole
      const v = make();
      v.preload = "auto";
      return v;
    });
  if (!feed) {
    feed = Array.from({ length: FEED_POOL }, make);
    feedFree.push(...feed);
  }
  installUnlock();
}

/** The full-screen clips' element for a page's slot. */
export function reelVideo(slot: number): HTMLVideoElement {
  ensure();
  const all = reels!;
  return all[((slot % all.length) + all.length) % all.length];
}

/** A feed clip's element (a pooled one, else a new one, which stays quiet until a tap). */
export function acquireFeedVideo(): HTMLVideoElement {
  ensure();
  const v = feedFree.pop() ?? make();
  v.preload = "metadata";
  return v;
}

/** Done with it: stopped, emptied (its buffer and decoder go back) and returned to the pool. */
export function releaseFeedVideo(v: HTMLVideoElement) {
  v.pause();
  blocked.delete(v);
  refused.delete(v);
  refusedClocks.delete(v);
  v.removeAttribute("src");
  v.removeAttribute("data-ambient-audio");
  try {
    v.load();
  } catch {
    /* no player here (tests) */
  }
  v.remove();
  if (feed?.includes(v)) {
    if (!feedFree.includes(v)) feedFree.push(v);
  } else known.delete(v);
}

/** What `keepInHost` needs of the box a clip sits in, and of the element and canvas it moves. */
type HostBox = {
  firstChild: unknown;
  insertBefore(node: never, child: never): unknown;
  appendChild(node: never): unknown;
};
type HostChild = { parentNode: unknown };

/**
 * Keep a feed clip's element (and the canvas it plays on while decoded) in the
 * box it's shown in now. That box can be swapped under it (InlineVideo decides
 * its fit again, filling the screen or shown whole, and each way has its own
 * box; a post's sheet opening does it too), and an element left in a box
 * that's gone keeps playing off the page: black where the clip should be, its
 * poster already faded (Jarrett's deadlift, Nov 23 2026). Moves only what's
 * elsewhere, in the same commit, so a playing clip carries on: the element
 * first, its decoded canvas over it. True when it moved anything.
 */
export function keepInHost(
  host: HostBox | null | undefined,
  el: HostChild | null | undefined,
  canvas?: HostChild | null,
): boolean {
  if (!host || !el) return false;
  let moved = false;
  if (el.parentNode !== host) {
    host.insertBefore(el as never, host.firstChild as never);
    moved = true;
  }
  if (canvas && canvas.parentNode !== host) {
    host.appendChild(canvas as never);
    moved = true;
  }
  return moved;
}

export const SOUND_BLOCKED_EVENT = "jf-sound-blocked";
/** Dispatched on a feed clip when the phone refuses (or then allows) it to start by itself. */
export const PLAY_REFUSED_EVENT = "jf-play-refused";

/** True while this clip should be playing but the phone wants a tap before it starts (Low Power Mode). */
export function playRefused(v: HTMLVideoElement | null): boolean {
  return !!v && refused.has(v);
}

function setRefused(v: HTMLVideoElement, on: boolean) {
  if (on === refused.has(v)) return;
  if (on) refused.add(v);
  else refused.delete(v);
  v.dispatchEvent(new Event(PLAY_REFUSED_EVENT));
}

/**
 * Where a refused clip really is while it plays decoded (decoded-clip.ts: the
 * clip drawn from its own frames, since the element can't start): the tap that
 * starts the element starts it there, never back at its first frame.
 */
const refusedClocks = new WeakMap<HTMLVideoElement, () => number | null>();
export function setRefusedClock(v: HTMLVideoElement, clock: (() => number | null) | null) {
  if (clock) refusedClocks.set(v, clock);
  else refusedClocks.delete(v);
}

/** The caller stops wanting it to play (off screen, held, scrubbed): paused, and no tap will start it or give it sound. */
export function pauseFeedVideo(v: HTMLVideoElement) {
  v.pause();
  setRefused(v, false);
  // nor gets its sound from one (a tap gives sound only to a clip that's playing)
  setBlocked(v, false);
}

/** When a tap last started a clip the phone had refused: that tap is for starting it, nothing else. */
let startedAt = 0;
/** True for the tap that just started a clip the phone wouldn't start by itself (its click comes right after). */
export function justStartedPlay(now = Date.now()): boolean {
  return now - startedAt < 600;
}

/**
 * Inside a tap: start a clip the phone refused, with its sound when the feed's
 * speaker is on (a tap allows both). A swipe the phone doesn't count leaves it
 * refused, waiting for a real tap.
 */
export function startRefused(v: HTMLVideoElement, swipe = false) {
  const withSound = soundWanted();
  v.muted = !withSound;
  const at = refusedClocks.get(v)?.();
  if (at != null && Number.isFinite(at) && Math.abs(v.currentTime - at) > 0.05) {
    try {
      v.currentTime = at;
    } catch {
      /* not seekable yet: from the start */
    }
  }
  if (!swipe) startedAt = Date.now();
  const p = v.play() as Promise<void> | undefined;
  p?.then?.(
    () => {
      setRefused(v, false);
      if (!v.muted) {
        unlocked.add(v);
        setBlocked(v, false);
      }
    },
    (e: unknown) => {
      if (!isNotAllowed(e) || v.muted) return;
      // sound held back but the picture allowed: play it muted, "Tap for sound"
      v.muted = true;
      void (v.play() as Promise<void> | undefined)?.then?.(
        () => {
          setRefused(v, false);
          setBlocked(v, true);
        },
        () => undefined,
      );
    },
  );
}

/** True while this clip plays muted because the phone wanted a tap before its sound. */
export function soundBlocked(v: HTMLVideoElement | null): boolean {
  return !!v && blocked.has(v);
}

function setBlocked(v: HTMLVideoElement, on: boolean) {
  if (on === blocked.has(v)) return;
  if (on) blocked.add(v);
  else blocked.delete(v);
  v.dispatchEvent(new Event(SOUND_BLOCKED_EVENT));
}

function isNotAllowed(e: unknown) {
  return (e as { name?: string } | null)?.name === "NotAllowedError";
}

/**
 * Play a feed clip, with sound when `sound` (else muted). Sound the phone
 * refuses without a tap: it plays muted, marked blocked, and the next tap
 * anywhere gives it its sound (or its own speaker does).
 */
export function playFeedVideo(v: HTMLVideoElement, sound: boolean) {
  if (!appAudioForeground()) return;
  v.muted = !sound;
  if (!sound) setBlocked(v, false);
  const p = v.play() as Promise<void> | undefined;
  p?.then?.(
    () => {
      setRefused(v, false);
      if (!v.muted) {
        unlocked.add(v);
        setBlocked(v, false);
      }
    },
    (e: unknown) => {
      if (!isNotAllowed(e) || !appAudioForeground()) return;
      // refused even muted: the phone starts nothing by itself (Low Power Mode) until a tap
      if (v.muted) return setRefused(v, true);
      v.muted = true;
      setBlocked(v, true);
      void (v.play() as Promise<void> | undefined)?.then?.(
        () => setRefused(v, false),
        (e2: unknown) => {
          if (isNotAllowed(e2)) setRefused(v, true);
        },
      );
    },
  );
}

/**
 * Inside a tap: give a blocked feed clip its sound (its own speaker). Should
 * the phone still say no (a swipe it didn't count), it goes back to playing
 * muted and blocked, and `refused` hears it.
 */
export function unmuteBlocked(v: HTMLVideoElement, refused?: () => void) {
  v.muted = false;
  setBlocked(v, false);
  const p = v.play() as Promise<void> | undefined;
  p?.then?.(
    () => unlocked.add(v),
    (e: unknown) => {
      if (!isNotAllowed(e)) return;
      v.muted = true;
      setBlocked(v, true);
      void (v.play() as Promise<void> | undefined)?.catch?.(() => undefined);
      refused?.();
    },
  );
}

/** When a tap last gave a held-back clip its sound: that tap is for the sound, not a pause or a mute. */
let soundGivenAt = 0;
/** True for the tap that just gave a clip the phone held quiet its sound (its click comes right after). */
export function justGaveSound(now = Date.now()): boolean {
  return now - soundGivenAt < 600;
}

/**
 * Whether a swipe's end counts as a tap for sound on this phone: unknown until
 * one is tried, false (for the visit) the first time the phone says no, so a
 * phone that doesn't count them is asked once, never on every swipe.
 */
let swipeUnlocks: boolean | null = null;
/** What the phone said to a swipe so far (null: not asked yet). */
export function swipeGivesSound(): boolean | null {
  return swipeUnlocks;
}

/** Whether a tap may give blocked feed clips their sound (the feed's speaker isn't off). */
let soundWanted: () => boolean = () => true;
export function setSoundWanted(fn: () => boolean) {
  soundWanted = fn;
}

/**
 * Call inside a tap: every element made here may play with sound from now
 * on. A blocked feed clip gets its sound now (unless the tap was on its own
 * speaker, `skip`, which decides for itself).
 */
export function unlockVideoSound(skip?: Element | null, swipe = false) {
  if (!appAudioForeground()) return;
  if (typeof document === "undefined") return;
  ensure();
  const swipeRefused = () => {
    if (swipe) swipeUnlocks = false;
  };
  for (const v of known) {
    // wanted but refused even muted (Low Power Mode): this tap starts it (its own play button decides for itself)
    if (refused.has(v)) {
      if (skip && skip.contains(v)) continue;
      startRefused(v, swipe);
      continue;
    }
    if (blocked.has(v)) {
      if (skip && skip.contains(v)) continue;
      if (soundWanted()) {
        if (!swipe) soundGivenAt = Date.now();
        unmuteBlocked(v, swipeRefused);
      }
      continue;
    }
    if (unlocked.has(v) || !v.paused) continue;
    const muted = v.muted;
    v.muted = false;
    try {
      const p = v.play() as Promise<void> | undefined;
      // refused: it wasn't a tap the phone counts, so it's tried again on the next one
      p?.then?.(
        () => {
          unlocked.add(v);
          if (swipe) swipeUnlocks = true;
        },
        (e: unknown) => {
          if (!isNotAllowed(e)) unlocked.add(v);
          else swipeRefused();
        },
      );
    } catch {
      /* no player here (tests) */
    }
    v.pause();
    v.muted = muted;
  }
}

let installed = false;
function installUnlock() {
  if (installed || typeof window === "undefined") return;
  installed = true;
  const onTap = (e: Event) => {
    const t = e.target as Element | null;
    unlockVideoSound(
      t?.closest?.("[data-inline-video]") &&
        (t?.closest?.("[data-video-sound]") || t?.closest?.("[data-video-refused]"))
        ? t.closest("[data-inline-video]")
        : null,
    );
  };
  // a touch that stayed put is a tap; one that moved (a swipe) is tried too, until the phone says no
  let start: { x: number; y: number } | null = null;
  window.addEventListener(
    "touchstart",
    (e) => {
      const t = e.touches[0];
      start = t ? { x: t.clientX, y: t.clientY } : null;
    },
    { capture: true, passive: true },
  );
  window.addEventListener(
    "touchend",
    (e) => {
      const t = e.changedTouches[0];
      if (start && t && Math.hypot(t.clientX - start.x, t.clientY - start.y) < 10) onTap(e);
      else if (start && t && swipeUnlocks !== false) unlockVideoSound(null, true);
      start = null;
    },
    { capture: true, passive: true },
  );
  window.addEventListener("click", onTap, true);
  window.addEventListener("keydown", onTap, true);
}

if (typeof window !== "undefined") installUnlock();

/** For tests: start again. */
export function resetVideoPool() {
  for (const v of known) {
    v.pause();
    v.removeAttribute("src");
    v.remove();
  }
  known.clear();
  blocked.clear();
  refused.clear();
  startedAt = 0;
  feedFree.length = 0;
  soundGivenAt = 0;
  swipeUnlocks = null;
  reels = null;
  feed = null;
}
