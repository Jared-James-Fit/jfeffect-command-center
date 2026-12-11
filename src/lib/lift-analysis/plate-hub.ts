import { sampleGray, type Gray } from "@/lib/lift-analysis/image";

type Plate = { x: number; y: number; a: number; b: number };

const directions = Array.from({ length: 12 }, (_, i) => {
  const angle = (i * Math.PI) / 12;
  return [Math.cos(angle), Math.sin(angle)];
});

/** Count opposite arcs with the same inward-to-outward contrast at this radius. */
function concentricEdge(
  f: Gray,
  x: number,
  y: number,
  a: number,
  b: number,
  scale: number,
  outer = false,
): boolean {
  const band = Math.max(1.2, 0.035 * Math.min(a, b)) / Math.min(a, b);
  const grayAt = (u: number, v: number) => sampleGray(f, u, v) ?? NaN;
  let bright = 0,
    dark = 0,
    edge = 0;
  for (const [u, v] of directions) {
    const ox = a * u * (scale + band),
      oy = b * v * (scale + band);
    const ix = a * u * (scale - band),
      iy = b * v * (scale - band);
    const one = grayAt(x + ix, y + iy) - grayAt(x + ox, y + oy);
    const opposite = grayAt(x - ix, y - iy) - grayAt(x - ox, y - oy);
    if (Math.abs(one) >= 12) edge++;
    if (Math.abs(opposite) >= 12) edge++;
    if (Math.min(one, opposite) >= 12) bright++;
    if (Math.max(one, opposite) <= -12) dark++;
  }
  return outer ? edge >= 20 : bright >= 8 || dark >= 8;
}

/** A sleeve-sized concentric ring inside a separate, plate-size rim. */
export function hasPlateHub(f: Gray, plate: Plate): boolean {
  const { x, y, a, b } = plate;
  if (!(Math.min(a, b) >= 5)) return false;
  // Coarse circle detections can sit a few pixels off the common center.
  const offsets = [0, -0.08, 0.08];
  for (const dy of offsets) {
    for (const dx of offsets) {
      const cx = x + a * dx;
      const cy = y + b * dy;
      const hub = [0.1, 0.14, 0.18, 0.22, 0.26, 0.3].some(
        (scale) => scale * Math.min(a, b) >= 2.5 && concentricEdge(f, cx, cy, a, b, scale),
      );
      if (
        hub &&
        [0.8, 0.84, 0.88, 0.92, 0.96, 1, 1.04, 1.08, 1.12].some((scale) =>
          concentricEdge(f, cx, cy, a, b, scale, true),
        )
      )
        return true;
    }
  }
  return false;
}
