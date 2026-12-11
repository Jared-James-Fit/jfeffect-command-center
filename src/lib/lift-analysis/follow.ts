/**
 * Following the plate through every frame (pure), by its own picture.
 *
 * The plate found in the sample frames (find.ts) gives a reference template
 * (template.ts): the plate's disc and rim, cut where it showed best. Each
 * frame, the template is looked for around where the plate should be (where
 * it was, carried on at the speed it was going), first on a half-size frame
 * over a wide window, then at full size around the best spot, to a fraction
 * of a pixel. The point followed is the same physical point every frame: the
 * plate's centre as it was in the reference frame, i.e. the end of the bar.
 *
 * A frame where the match is poor is marked lost, never guessed. After a
 * loss the search widens, and the plate is taken back only with a strong
 * match that sits where the plate's own track (the backbone from the sample
 * frames) says it could be: the tracker can't wander onto a plate on the
 * rack, a head or another bar, and never onto a plate the finder saw sit
 * still the whole clip (a decoy: the spare plate on the tree, identical to
 * the bar's).
 *
 * Every followed frame also measures the rim around the centre (fitRim):
 * its two semi-axes are the plate's size in pixels, what calibration reads.
 */
import { fitRim, type RimFit } from "@/lib/lift-analysis/circle";
import {
  circleCandidates,
  coreHits,
  trackAt,
  halfSize,
  type CircleTrack,
} from "@/lib/lift-analysis/find";
import { gradients, type Frame, type Gray } from "@/lib/lift-analysis/image";
import {
  makeTemplate,
  nccAt,
  rotatedFace,
  search,
  spunTemplate,
  type Match,
  type Template,
} from "@/lib/lift-analysis/template";
import type { TrackPoint } from "@/lib/lift-analysis/track";

/**
 * How good a match (NCC) has to be. Following frame to frame: STRONG on its
 * own, ACCEPT with the plate's rim confirmed there. Finding it again after a
 * loss: SURE on its own, REACQUIRE with the rim.
 */
export const STRONG = 0.6;
export const ACCEPT = 0.4;
export const SURE = 0.75;
export const REACQUIRE = 0.5;
/** A match of the plate's own picture this strong, where its own motion put it, isn't overruled by the backbone. */
export const SELF_SURE = 0.88;
/** The backbone is searched too only after the plate has been gone this long (s). */
export const BACKBONE_AFTER_S = 1;
const REDETECT_INTERVAL_S = 0.25;
const REDETECT_AMBIGUITY = 0.05;
type Candidate = { fine: Match; rim: RimAt | null };
type SearchRegion = { x: number; y: number; sx: number; sy: number; own: boolean };

export type FollowSeed = {
  /** The frame the template is cut from, and the plate in it. */
  frame: Gray & { t: number };
  x: number;
  y: number;
  r: number;
  a: number;
  b: number;
  /**
   * More pictures of the same plate, from other well-seen moments far up or
   * down its travel: at the bottom of a bench the plate sits in the bench's
   * shadow and looks different from the top, and each is matched too.
   */
  more?: { frame: Gray & { t: number }; x: number; y: number; r: number }[];
};

/** A circle the bar plate is never taken for (a spare plate that never moved). */
export type Decoy = { x: number; y: number; r: number };

/** Half-width of the window the rim's offset from the picture is smoothed over (s). */
export const RIM_OFFSET_WINDOW_S = 0.25;

/**
 * Each match moved by the median rim offset within ±RIM_OFFSET_WINDOW_S, and
 * never from fewer than the RIM_OFFSET_MIN nearest readings, so one bad rim
 * fit can't move a frame.
 */
export const RIM_OFFSET_MIN = 5;

export function correctRim(
  pts: FollowPoint[],
  off: ({ t: number; dx: number; dy: number } | null)[],
): FollowPoint[] {
  const have = off.filter((o): o is { t: number; dx: number; dy: number } => !!o);
  if (!have.length) return pts;
  const med = (v: number[]) => {
    const s = [...v].sort((a, b) => a - b);
    return s[(s.length - 1) >> 1];
  };
  let lo = 0;
  return pts.map((p) => {
    if (!p.found) return p;
    while (lo < have.length && have[lo].t < p.t - RIM_OFFSET_WINDOW_S) lo++;
    let hi = lo;
    while (hi < have.length && have[hi].t <= p.t + RIM_OFFSET_WINDOW_S) hi++;
    // widen to the nearest RIM_OFFSET_MIN readings
    let a = lo;
    let b = hi;
    while (b - a < RIM_OFFSET_MIN && (a > 0 || b < have.length)) {
      const left = a > 0 ? p.t - have[a - 1].t : Infinity;
      const right = b < have.length ? have[b].t - p.t : Infinity;
      if (left <= right) a--;
      else b++;
    }
    const win = have.slice(a, b);
    return { ...p, x: p.x + med(win.map((w) => w.dx)), y: p.y + med(win.map((w) => w.dy)) };
  });
}

/** A rim measured around a match: its centre, size and how much of it showed. */
type RimAt = { x: number; y: number; r: number; a: number; b: number; coverage: number };

/** The rim gives the position when at least this much of it showed. */
export const RIM_POSITION_COVERAGE = 0.5;

export type FollowPoint = TrackPoint & {
  /** The match's NCC (−1…1; −2 when not looked for). */
  score: number;
};

/**
 * Strict following, once the plate's centre and size are known for sure (the
 * athlete confirmed them, or detection was certain): the plate is the same
 * size in every frame of a propped-up clip, and a loaded bar has limits on
 * how fast it can go. Finding it again after losing it then needs its rim
 * there at its own size (±RESIZE_TOLERANCE), never a picture match alone: a
 * picture match alone took the far end's plate (the same plate, half the
 * size, moving at half the bar's travel) on a real bench clip, and a head,
 * and another bar's plate. And no match may sit further from the last place
 * the plate was seen than the bar could have moved since.
 */
export type FollowOptions = {
  strict?: boolean;
  /** mm per px at the analysed size (from the plate's size), for the speed limits. */
  mmPerPx?: number;
  /** Horizontal scale when the plate is viewed at an angle. */
  mmPerPxX?: number;
};

/** The plate's rim must measure within this share of its known size to take it back after a loss. */
export const RESIZE_TOLERANCE = 0.12;
/**
 * The fastest a loaded bar moves: up or down (a light speed pull or a fast
 * eccentric) and sideways (a walk-out or a re-rack is ~0.3–0.5 m/s; 1.1 leaves
 * room, and keeps a lost plate from being taken back on a look-alike a
 * metre across the frame).
 */
export const MAX_BAR_SPEED_MM_S = { y: 2800, x: 1100 };

export class PlateFollower {
  private readonly ref: Template;
  private readonly refHalf: Template;
  private readonly spun: Template;
  private readonly spunHalf: Template;
  private rotations?: Template[];
  private adapt: Template | null = null;
  private adaptHalf: Template | null = null;
  private readonly r: number;
  private readonly ab: { a: number; b: number };
  private readonly backbone: CircleTrack | null;
  private pts: FollowPoint[] = [];
  private lostRun = 0;
  private lastSeen: FollowPoint | null = null;
  private previousSeen: FollowPoint | null = null;
  private lastRedetect = -Infinity;
  private since = 0;
  private readonly decoys: Decoy[];
  private readonly views: [Template, Template][] = [];
  private rimOff: ({ t: number; dx: number; dy: number } | null)[] = [];
  private readonly opts: FollowOptions;

  constructor(
    seed: FollowSeed,
    backbone: CircleTrack | null,
    decoys: Decoy[] = [],
    opts: FollowOptions = {},
  ) {
    this.opts = opts;
    this.ab = { a: seed.a, b: seed.b };
    const refPair = this.cutPictures(seed.frame, seed.x, seed.y);
    if (!refPair) throw new Error("plate_off_frame");
    const [refHalf, ref] = refPair;
    this.ref = ref;
    this.refHalf = refHalf;
    this.spun = spunTemplate(ref);
    this.spunHalf = spunTemplate(refHalf);
    this.r = seed.r;
    this.backbone = backbone;
    for (const m of seed.more ?? []) {
      // cut at the main picture's size, so every picture points at the same physical centre
      const pair = this.cutPictures(m.frame, m.x, m.y);
      if (pair) this.views.push(pair);
    }
    // the plate itself is never its own decoy (a bar left in the hooks the whole clip)
    this.decoys = decoys.filter(
      (d) =>
        Math.abs(d.r - seed.r) <= 0.25 * seed.r &&
        Math.hypot(d.x - seed.x, d.y - seed.y) > 0.5 * seed.r,
    );
  }

  private cutPictures(frame: Gray, x: number, y: number): [Template, Template] | null {
    // Keep the circular footprint when no full pixel separates it from the
    // measured outline. For a resolved ellipse keep sample centers half a
    // pixel inside its rim, where they do not mix in stationary background.
    const radius = Math.sqrt(this.ab.a * this.ab.b);
    const round = Math.max(Math.abs(this.ab.a - radius), Math.abs(this.ab.b - radius)) < 1;
    const a = round ? radius : this.ab.a - 0.5;
    const b = round ? radius : this.ab.b - 0.5;
    const full = makeTemplate(frame, x, y, a, b);
    const half = makeTemplate(halfSize(frame), (x - 0.5) / 2, (y - 0.5) / 2, a / 2, b / 2);
    return half && full ? [half, full] : null;
  }

  /**
   * Every frame's position: the picture's match, moved by where the plate's
   * rim says its centre is. The picture is precise frame to frame but can
   * sit a few pixels off where the plate looks different (the bench's shadow
   * at the bottom of a press, lettering turned with the bar); the rim is
   * geometry and never biased, but noisier. So the offset between them is
   * smoothed over RIM_OFFSET_WINDOW_S and added to every match.
   */
  points(): FollowPoint[] {
    return correctRim(this.pts, this.rimOff);
  }

  /**
   * The frame the plate is known in (a key: confirmed by the athlete, or
   * where detection saw it best): recorded where it is, no search. Every
   * other frame is found from here.
   */
  seedAt(f: Frame, x: number, y: number): FollowPoint {
    const rim = this.rimAt(f, x, y);
    return this.record(f, { x, y, score: 1 }, 1, rim);
  }

  /** The last frames' positions, for the camera-shake read and the prediction. */
  last(): FollowPoint | null {
    return this.pts.length ? this.pts[this.pts.length - 1] : null;
  }

  push(f: Frame): FollowPoint {
    const R = this.r;
    const p = this.lastSeen;
    const prev = this.previousSeen;
    const bb = this.backbone ? trackAt(this.backbone, f.t) : null;
    const tracking = !!p && this.lostRun === 0;
    const elapsed = p ? f.t - p.t : 0;
    const regions: SearchRegion[] = [];
    if (p) {
      const dt = prev ? p.t - prev.t : 0;
      const vx = prev && dt > 0 && dt < 0.2 ? (p.x - prev.x) / dt : 0;
      const vy = prev && dt > 0 && dt < 0.2 ? (p.y - prev.y) / dt : 0;
      const carry = Math.min(elapsed, 0.12);
      const base = Math.max(4, 0.2 * R);
      regions.push({
        x: p.x + vx * carry,
        y: p.y + vy * carry,
        sx: Math.min(base + 0.3 * Math.abs(vx) * elapsed + 30 * R * elapsed ** 2, 3 * R),
        sy: Math.min(base + 0.3 * Math.abs(vy) * elapsed + 66.5 * R * elapsed ** 2, 3 * R),
        own: true,
      });
    }
    if (
      bb &&
      (!p ||
        (elapsed > BACKBONE_AFTER_S &&
          Math.hypot(regions[0].x - bb.x, regions[0].y - bb.y) >
            bb.slack + Math.max(regions[0].sx, regions[0].sy)))
    ) {
      const s = Math.min(Math.max(0.5 * R, bb.slack), 3 * R);
      regions.push({ x: bb.x, y: bb.y, sx: s, sy: s, own: false });
    }
    if (!regions.length) return this.record(f, null, -2, null);

    // During a sustained loss, retry several times a second on the clip's clock.
    const retryInterval = elapsed > 2 ? 0.75 : REDETECT_INTERVAL_S;
    if (elapsed > 2 && f.t - this.lastRedetect < retryInterval)
      return this.record(f, null, -2, null);
    const small = halfSize(f);
    const pictures: [Template, Template][] = [
      [this.refHalf, this.ref],
      [this.spunHalf, this.spun],
      ...this.views,
    ];
    if (this.adaptHalf && this.adapt) pictures.push([this.adaptHalf, this.adapt]);
    const eligible = (x: number, y: number) => this.eligible(x, y, p, elapsed);
    let bestScore = -3;
    const check = (
      fine: Match,
      own: boolean,
      requireIdentity: boolean,
      originalMissed = false,
    ): Candidate | null => {
      bestScore = Math.max(bestScore, fine.score);
      if (fine.score < ACCEPT || !eligible(fine.x, fine.y)) return null;
      const rim = this.rimAt(f, fine.x, fine.y);
      // A turned face keeps its hub and rim, but averaged rings can score
      // below the cutoff against raw lettering. Confirm the actual face at
      // this center under rotation, only when its measured outline agrees.
      const required = requireIdentity ? SURE : REACQUIRE;
      if (
        !tracking &&
        (originalMissed || fine.score < required) &&
        rim &&
        this.sizedRim(rim) &&
        rim.coverage >= 0.5 &&
        Math.abs(rim.a / this.ab.a - 1) <= 0.18 &&
        Math.abs(rim.b / this.ab.b - 1) <= 0.18
      ) {
        const rotated = this.rotationScore(f, fine.x, fine.y);
        if (rotated >= Math.max(STRONG, required)) {
          fine = { ...fine, score: rotated };
          originalMissed = false;
        }
      }
      if (originalMissed) return null;
      if (
        requireIdentity &&
        !(fine.score >= SURE && rim && this.sizedRim(rim) && rim.coverage >= 0.4)
      )
        return null;
      return this.accepts(fine, rim, bb, tracking, own) ? { fine, rim } : null;
    };

    for (const region of regions) {
      const matches = this.matches(f, small, pictures, region, eligible);
      for (const fine of matches) {
        const candidate = check(fine, region.own, !region.own && !!p);
        if (candidate) return this.record(f, candidate.fine, candidate.fine.score, candidate.rim);
      }
    }

    // Local evidence was exhausted. Search the entire frame at the known size,
    // then require both the original appearance and a matching rim.
    if (p && elapsed >= REDETECT_INTERVAL_S && f.t - this.lastRedetect >= retryInterval) {
      this.lastRedetect = f.t;
      const candidates = circleCandidates(small, { rMin: R * 0.39, rMax: R * 0.62, max: 8 })
        .map(({ x, y }) => ({ x: x * 2 + 0.5, y: y * 2 + 0.5 }))
        .filter(({ x, y }) => eligible(x, y))
        .flatMap(({ x, y }) => {
          const s = Math.max(2, 0.18 * R);
          const matches = this.matches(
            f,
            small,
            pictures,
            { x, y, sx: s, sy: s, own: true },
            eligible,
          );
          const original = search(f, this.ref, x, y, s, 1, eligible);
          for (const match of matches) {
            const sameFace =
              original.score >= REACQUIRE &&
              Math.hypot(match.x - original.x, match.y - original.y) <= 0.25 * R;
            const candidate = check(match, true, true, !sameFace);
            if (candidate) return [candidate];
          }
          return [];
        })
        .sort((a, b) => b.fine.score - a.fine.score);
      const best = candidates[0];
      const other =
        best &&
        candidates.find(
          ({ fine }) => Math.hypot(fine.x - best.fine.x, fine.y - best.fine.y) > 0.5 * R,
        );
      if (best && (!other || best.fine.score - other.fine.score > REDETECT_AMBIGUITY))
        return this.record(f, best.fine, best.fine.score, best.rim);
    }
    return this.record(f, null, bestScore, null);
  }

  private rotationScore(f: Frame, x: number, y: number): number {
    this.rotations ??= Array.from({ length: 36 }, (_, i) =>
      rotatedFace(this.ref, (i * Math.PI) / 18),
    ).filter((picture): picture is Template => picture !== null);
    let best = -2;
    for (const picture of this.rotations)
      best = Math.max(best, nccAt(f, picture, Math.round(x), Math.round(y)));
    return best;
  }

  private matches(
    f: Frame,
    small: Gray,
    pictures: [Template, Template][],
    region: SearchRegion,
    eligible: (x: number, y: number) => boolean,
  ): Match[] {
    const { x, y, sx, sy } = region;
    const hx = Math.ceil(sx / 2),
      hy = Math.ceil(sy / 2);
    const step = Math.max(hx, hy) > 10 ? 2 : 1;
    const eligibleHalf = (px: number, py: number) => eligible(px * 2 + 0.5, py * 2 + 0.5);
    const matches = pictures.map(([th, tf]) => {
      const m = search(small, th, (x - 0.5) / 2, (y - 0.5) / 2, hx, step, eligibleHalf, hy);
      return m.score <= -2 ? m : search(f, tf, m.x * 2 + 0.5, m.y * 2 + 0.5, 2, 1, eligible);
    });
    return matches.sort((a, b) => b.score - a.score);
  }

  private eligible(x: number, y: number, p: FollowPoint | null, dt: number): boolean {
    const R = this.r;
    if (this.decoys.some((d) => Math.hypot(x - d.x, y - d.y) < 0.5 * R)) return false;
    if (!p || !this.opts.strict) return true;
    // Unknown plate size still allows a conservative image-space motion bound.
    const mm = this.opts.mmPerPx;
    const mmX = this.opts.mmPerPxX ?? mm;
    const vx = mmX ? MAX_BAR_SPEED_MM_S.x / mmX : 8 * this.ab.a;
    const vy = mm ? MAX_BAR_SPEED_MM_S.y / mm : 20 * this.ab.b;
    return (
      Math.abs(x - p.x) <= vx * dt + 0.25 * this.ab.a &&
      Math.abs(y - p.y) <= vy * dt + 0.25 * this.ab.b
    );
  }

  /**
   * Whether a match is the plate. A strong match counts; a weaker one only
   * with the plate's rim there at its size (or the backbone's sighting right
   * there). Never further than the bar could have moved since it was last
   * seen, never on a plate that sat still the whole clip. The backbone vetoes
   * a match that's far from it only when the match isn't sure on its own (the
   * plate's own picture, its rim at its own size): it's the weaker evidence.
   */
  private accepts(
    fine: { x: number; y: number; score: number },
    rim: RimAt | null,
    bb: { x: number; y: number; slack: number } | null,
    tracking: boolean,
    own: boolean,
  ): boolean {
    const R = this.r;
    // the plate's own track saw it right here just now: a second, independent sighting
    const bbClose =
      !!bb && bb.slack <= 1.2 * R && Math.hypot(fine.x - bb.x, fine.y - bb.y) <= 0.5 * R;
    // strict: the rim there at the plate's own size (a far plate or a head is a different size)
    const sized = this.sizedRim(rim);
    let ok: boolean;
    if (this.opts.strict) {
      ok = tracking
        ? fine.score >= STRONG ||
          (fine.score >= ACCEPT && ((sized && rim!.coverage >= 0.3) || bbClose))
        : fine.score >= REACQUIRE &&
          ((sized && rim!.coverage >= 0.4) || (bbClose && fine.score >= SURE));
    } else {
      ok = tracking
        ? fine.score >= STRONG ||
          (fine.score >= ACCEPT && ((!!rim && rim.coverage >= 0.3) || bbClose))
        : fine.score >= SURE ||
          (fine.score >= REACQUIRE && ((!!rim && rim.coverage >= 0.4) || bbClose));
    }
    // sure of itself: the plate's own picture matched strongly where its own motion put it, its rim
    // at its size (or, while following, a near-perfect match)
    const selfSure =
      own &&
      (fine.score >= SELF_SURE || (fine.score >= SURE && sized && !!rim && rim.coverage >= 0.4));
    // the backbone only ever vetoes taking a plate back after a loss (where a look-alike could be
    // taken): while the plate is followed frame to frame its own picture, where its own motion put
    // it, is the stronger evidence, and a backbone gone to another round thing dropped it
    if (
      ok &&
      bb &&
      !tracking &&
      !selfSure &&
      Math.hypot(fine.x - bb.x, fine.y - bb.y) > bb.slack + 0.6 * R
    )
      ok = false;
    return ok;
  }

  /**
   * The rim there is the plate's own size. Judged by the longer axis: a
   * plate seen off side-on (turned or tilted) narrows one way and keeps its
   * full size the other, so the longer axis is its size whatever the angle,
   * where the mean of the two shrank a plate turned 38° by 11 % and a sure
   * match of it was refused.
   */
  private sizedRim(rim: RimAt | null): boolean {
    if (!rim) return false;
    const major = (a: number, b: number, r: number) =>
      Number.isFinite(a) && Number.isFinite(b) ? Math.max(a, b) : r;
    const want = major(this.ab.a, this.ab.b, this.r);
    return Math.abs(major(rim.a, rim.b, rim.r) / want - 1) <= RESIZE_TOLERANCE;
  }

  /** The rim around a centre: the plate's measured size there, and how much of it shows (null: no rim of its size). */
  private rimAt(f: Frame, x: number, y: number): RimAt | null {
    const R = this.r;
    const padX = Math.ceil(this.ab.a + 0.35 * R) + 3;
    const padY = Math.ceil(this.ab.b + 0.35 * R) + 3;
    const g = gradients(f, x - padX, y - padY, x + padX, y + padY);
    const rim = fitRim(
      g,
      { x, y, r: R },
      { rTol: 0.15, ellipse: true, axes: this.ab, edgeMin: 12 },
    );
    if (!rim || Math.hypot(rim.x - x, rim.y - y) > 0.12 * R) return null;
    return rim;
  }

  private record(
    f: Frame,
    m: { x: number; y: number; score: number } | null,
    score: number,
    rim: RimAt | null,
  ): FollowPoint {
    if (!m) {
      this.lostRun++;
      const p: FollowPoint = {
        t: f.t,
        x: NaN,
        y: NaN,
        r: this.r,
        a: NaN,
        b: NaN,
        conf: 0,
        found: false,
        score,
      };
      this.pts.push(p);
      this.rimOff.push(null);
      return p;
    }
    this.lostRun = 0;
    const R = this.r;
    // the picture's match, and (when the rim showed clearly) how far the rim's own centre sits from
    // it: points() moves every match by that offset, smoothed over time (correctRim)
    const useRim = !!rim && rim.coverage >= RIM_POSITION_COVERAGE;
    this.rimOff.push(useRim ? { t: f.t, dx: rim!.x - m.x, dy: rim!.y - m.y } : null);
    const p: FollowPoint = {
      t: f.t,
      x: m.x,
      y: m.y,
      r: rim ? rim.r : R,
      a: rim ? rim.a : NaN,
      b: rim ? rim.b : NaN,
      conf: rim ? rim.coverage : 0,
      found: true,
      score,
    };
    this.previousSeen = this.lastSeen;
    this.lastSeen = p;
    this.pts.push(p);
    // a fresh copy of the plate now and then (lighting, a turned plate): never instead of the reference
    this.since++;
    if (score >= 0.8 && this.since >= 8) {
      const pair = this.cutPictures(f, m.x, m.y);
      if (pair) {
        [this.adaptHalf, this.adapt] = pair;
        this.since = 0;
      }
    }
    return p;
  }
}

/**
 * The reference frame and the plate's size. A sighting's own circle can be a
 * halo (the rack and the bench behind the plate at lockout can make a bigger
 * circle than the plate), so each sighting's rim is measured from several
 * starting sizes and the fit that runs most of the way round wins; the seed
 * is the sighting whose rim showed most completely, at a size at least one
 * other sighting agrees with.
 */
/** How many of the best-seen sightings are tried as the reference picture. */
export const SEED_CANDIDATES = 6;

export function bestSeed(track: CircleTrack, samples: (Gray & { t: number })[]): FollowSeed | null {
  type Fit = { frame: Gray & { t: number }; fit: RimFit };
  const fits: Fit[] = [];
  for (const h of coreHits(track)) {
    const frame = samples[h.fi];
    if (!frame) continue;
    const pad = Math.ceil(h.r * 1.6) + 3;
    const g = gradients(frame, h.x - pad, h.y - pad, h.x + pad, h.y + pad);
    let best: RimFit | null = null;
    for (const k of [0.72, 0.84, 0.96, 1.08, 1.2]) {
      const fit = fitRim(
        g,
        { x: h.x, y: h.y, r: h.r * k },
        { rTol: 0.12, ellipse: true, edgeMin: 12 },
      );
      if (fit && fit.rms <= 1.5 && (!best || fit.coverage > best.coverage)) best = fit;
    }
    if (best && best.coverage >= 0.45) fits.push({ frame, fit: best });
  }
  fits.sort((a, b) => b.fit.coverage - a.fit.coverage);
  // the candidates: the best-seen sightings at a size another one agrees with
  const cands = fits
    .filter((c) => {
      const R = c.fit.r;
      const agree = fits.filter((o) => o !== c && Math.abs(o.fit.r - R) <= 0.08 * R).length;
      return (
        (agree >= 1 || fits.length <= 1) &&
        !!makeTemplate(c.frame, c.fit.x, c.fit.y, c.fit.a, c.fit.b)
      );
    })
    .slice(0, SEED_CANDIDATES);
  // of those, the picture most like the plate everywhere else it was seen: a moment of motion
  // blur or a hand on the plate can show the whole rim and still be a poor likeness
  if (cands.length > 1) {
    const likeness = new Map<Fit, number>();
    for (const c of cands) {
      const tpl = makeTemplate(c.frame, c.fit.x, c.fit.y, c.fit.a, c.fit.b)!;
      const scores = fits
        .filter((o) => o !== c)
        .map((o) => search(o.frame, tpl, o.fit.x, o.fit.y, 2).score)
        .sort((a, b) => a - b);
      likeness.set(c, scores.length ? scores[scores.length >> 1] : 0);
    }
    cands.sort((a, b) => likeness.get(b)! - likeness.get(a)! || b.fit.coverage - a.fit.coverage);
  }
  for (const c of cands) {
    const R = c.fit.r;
    // up to two more pictures: the best-seen sightings of the same size, each at least a radius
    // up or down the travel from every picture already taken
    const more: NonNullable<FollowSeed["more"]> = [];
    const taken = [c.fit.y];
    for (const o of fits) {
      if (more.length >= 2) break;
      if (o === c || Math.abs(o.fit.r - R) > 0.08 * R || o.fit.coverage < 0.6) continue;
      if (taken.some((y) => Math.abs(o.fit.y - y) < R)) continue;
      more.push({ frame: o.frame, x: o.fit.x, y: o.fit.y, r: o.fit.r });
      taken.push(o.fit.y);
    }
    return { frame: c.frame, x: c.fit.x, y: c.fit.y, r: R, a: c.fit.a, b: c.fit.b, more };
  }
  return null;
}
