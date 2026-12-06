/**
 * The plate's own picture, found again in another frame (pure): masked,
 * zero-mean normalised cross-correlation (NCC). The template is the plate's
 * disc and a thin ring around its rim, cut from a frame where the plate was
 * found clearly; in another frame, the position where the picture there
 * correlates best with it is where the plate is, to a fraction of a pixel.
 *
 * Unlike following the rim alone, this keeps the plate when its edge
 * disappears against a dark bench, a rack upright or the lifter's clothes
 * (the hub, the lettering and the rest of the face still match), and it
 * can't jump onto another round thing of the same size unless that thing
 * also looks like this plate.
 */
import type { Gray } from "@/lib/lift-analysis/image";

export type Template = {
  /** Pixel offsets from the centre, inside the disc mask. */
  dx: Int16Array;
  dy: Int16Array;
  /** The template's grey values at those offsets. */
  val: Float32Array;
  n: number;
  /** Half the template's span (px): offsets lie within ±half. */
  half: number;
  /** Horizontal and vertical semi-axes of the plate face in the picture (px). */
  a: number;
  b: number;
};

/** Bilinear grey value at (x, y); null outside the frame. */
function sample(img: Gray, x: number, y: number): number | null {
  if (x < 0 || y < 0 || x > img.w - 1 || y > img.h - 1) return null;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(img.w - 1, x0 + 1);
  const y1 = Math.min(img.h - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const p = img.px;
  const a = p[y0 * img.w + x0];
  const b = p[y0 * img.w + x1];
  const c = p[y1 * img.w + x0];
  const d = p[y1 * img.w + x1];
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}

/** How far past the rim the template reaches (share of the radius): the rim itself is the strongest feature. */
export const RIM_REACH = 1.0;

/**
 * Cut the visible plate face at its measured semi-axes. A circular mask on an
 * oblique plate includes stationary background on both sides and crops its rim.
 * Null when too little of the disc is inside the frame.
 */
export function makeTemplate(
  img: Gray,
  cx: number,
  cy: number,
  rx: number,
  ry = rx,
): Template | null {
  const a = Math.max(2, rx * RIM_REACH);
  const b = Math.max(2, ry * RIM_REACH);
  const hx = Math.ceil(a);
  const hy = Math.ceil(b);
  const dx: number[] = [];
  const dy: number[] = [];
  const val: number[] = [];
  let total = 0;
  for (let j = -hy; j <= hy; j++) {
    for (let i = -hx; i <= hx; i++) {
      if ((i / a) ** 2 + (j / b) ** 2 > 1) continue;
      total++;
      const v = sample(img, cx + i, cy + j);
      if (v == null) continue;
      dx.push(i);
      dy.push(j);
      val.push(v);
    }
  }
  if (dx.length < 0.6 * total || dx.length < 20) return null;
  return {
    dx: Int16Array.from(dx),
    dy: Int16Array.from(dy),
    val: Float32Array.from(val),
    n: dx.length,
    half: Math.max(hx, hy),
    a,
    b,
  };
}

/**
 * NCC of the template centred at integer pixel (px, py): −1…1, or −2 when
 * less than 60 % of it falls inside the frame. Pixels outside are left out
 * (a plate at the edge of the picture still matches on what shows).
 */
export function nccAt(img: Gray, t: Template, px: number, py: number): number {
  const W = img.w;
  const H = img.h;
  const p = img.px;
  let sT = 0,
    sTT = 0,
    sI = 0,
    sII = 0,
    sTI = 0,
    m = 0;
  const inside = px - t.half >= 0 && py - t.half >= 0 && px + t.half < W && py + t.half < H;
  if (inside) {
    const base = py * W + px;
    for (let k = 0; k < t.n; k++) {
      const v = p[base + t.dy[k] * W + t.dx[k]];
      const tv = t.val[k];
      sT += tv;
      sTT += tv * tv;
      sI += v;
      sII += v * v;
      sTI += tv * v;
    }
    m = t.n;
  } else {
    for (let k = 0; k < t.n; k++) {
      const x = px + t.dx[k];
      const y = py + t.dy[k];
      if (x < 0 || y < 0 || x >= W || y >= H) continue;
      const v = p[y * W + x];
      const tv = t.val[k];
      sT += tv;
      sTT += tv * tv;
      sI += v;
      sII += v * v;
      sTI += tv * v;
      m++;
    }
    if (m < 0.6 * t.n) return -2;
  }
  const vT = sTT - (sT * sT) / m;
  const vI = sII - (sI * sI) / m;
  if (vT <= 1e-6 || vI <= 1e-6) return 0;
  return (sTI - (sT * sI) / m) / Math.sqrt(vT * vI);
}

/**
 * The template spun all the way round: each pixel the mean of the template
 * at the same distance from the centre. Plates turn on the sleeve (a
 * deadlift set down, a bar rolled) and their lettering goes with them; the
 * rim, the hub and the rings don't change, and this keeps only those, so it
 * still matches a turned plate, at the same centre.
 */
export function spunTemplate(t: Template): Template {
  const bins = new Map<number, { s: number; n: number }>();
  // Points on a physical ring project to an ellipse when filmed from an angle.
  const r = Math.sqrt(t.a * t.b);
  const key = (k: number) => Math.round(2 * r * Math.hypot(t.dx[k] / t.a, t.dy[k] / t.b));
  for (let k = 0; k < t.n; k++) {
    const b = bins.get(key(k)) ?? { s: 0, n: 0 };
    b.s += t.val[k];
    b.n++;
    bins.set(key(k), b);
  }
  const val = new Float32Array(t.n);
  for (let k = 0; k < t.n; k++) {
    const b = bins.get(key(k))!;
    val[k] = b.s / b.n;
  }
  return { ...t, val };
}

/**
 * A sparse picture of the lettering as the plate turns on its sleeve. The rim
 * and the hub are already checked separately. A shaft across the middle stays
 * horizontal as the plate turns, so omit it in both orientations.
 */
export function rotatedFace(t: Template, radians: number): Template | null {
  const c = Math.cos(radians);
  const s = Math.sin(radians);
  const dx: number[] = [],
    dy: number[] = [],
    val: number[] = [];
  const step = Math.max(1, Math.floor(t.n / 700));
  for (let i = 0; i < t.n; i += step) {
    const u = t.dx[i] / t.a;
    const v = t.dy[i] / t.b;
    const radius = Math.hypot(u, v);
    const nextV = s * u + c * v;
    if (radius < 0.25 || radius > 0.91 || Math.abs(v) < 0.14 || Math.abs(nextV) < 0.14) continue;
    dx.push(Math.round(t.a * (c * u - s * v)));
    dy.push(Math.round(t.b * nextV));
    val.push(t.val[i]);
  }
  if (val.length < 24) return null;
  return {
    ...t,
    dx: Int16Array.from(dx),
    dy: Int16Array.from(dy),
    val: Float32Array.from(val),
    n: val.length,
  };
}

export type Match = { x: number; y: number; score: number };

/**
 * The best match within ±s of (cx, cy) (integer positions), then refined to
 * a fraction of a pixel by a parabola through the scores either side.
 * `step` > 1 looks at every step-th position first and then around the best.
 */
export function search(
  img: Gray,
  t: Template,
  cx: number,
  cy: number,
  sx: number,
  step = 1,
  eligible?: (x: number, y: number) => boolean,
  sy = sx,
): Match {
  const x0 = Math.round(cx);
  const y0 = Math.round(cy);
  let bx = x0;
  let by = y0;
  let best = -3;
  const X = Math.max(0, Math.round(sx));
  const Y = Math.max(0, Math.round(sy));
  const minX = Math.max(0, x0 - X),
    maxX = Math.min(img.w - 1, x0 + X);
  const minY = Math.max(0, y0 - Y),
    maxY = Math.min(img.h - 1, y0 + Y);
  for (let y = minY; y <= maxY; y += step) {
    for (let x = minX; x <= maxX; x += step) {
      if (eligible && !eligible(x, y)) continue;
      const v = nccAt(img, t, x, y);
      if (v > best) {
        best = v;
        bx = x;
        by = y;
      }
    }
  }
  if (step > 1 && best > -2) {
    const cx2 = bx;
    const cy2 = by;
    for (let y = cy2 - step + 1; y <= cy2 + step - 1; y++) {
      for (let x = cx2 - step + 1; x <= cx2 + step - 1; x++) {
        if ((x === cx2 && y === cy2) || (eligible && !eligible(x, y))) continue;
        const v = nccAt(img, t, x, y);
        if (v > best) {
          best = v;
          bx = x;
          by = y;
        }
      }
    }
  }
  const match = refine(img, t, bx, by, best);
  return eligible && !eligible(match.x, match.y) ? { x: bx, y: by, score: best } : match;
}

/** Sub-pixel peak: a parabola through the score and its neighbours, each way. */
export function refine(img: Gray, t: Template, bx: number, by: number, best: number): Match {
  if (best <= -2) return { x: bx, y: by, score: best };
  const l = nccAt(img, t, bx - 1, by);
  const r = nccAt(img, t, bx + 1, by);
  const u = nccAt(img, t, bx, by - 1);
  const d = nccAt(img, t, bx, by + 1);
  const off = (a: number, c: number) => {
    if (a <= -2 || c <= -2) return 0;
    const den = a - 2 * best + c;
    return den < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / den)) : 0;
  };
  return { x: bx + off(l, r), y: by + off(u, d), score: best };
}
