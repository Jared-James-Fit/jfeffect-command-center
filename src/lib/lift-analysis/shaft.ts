import type { Gray } from "@/lib/lift-analysis/image";

/** A thin bright or dark shaft with two edges continues out from the centre of this plate. */
export function hasBarShaft(frame: Gray, plate: { x: number; y: number; a: number; b: number }): boolean {
  const { x, y, a, b } = plate;
  if (![x, y, a, b].every(Number.isFinite) || a < 3 || b < 5) return false;
  const { w, h, px } = frame;
  // On a 450 mm plate the shaft is ~0.13 radii thick and a sleeve is ~0.22.
  // Read both flanks: a shoulder, bench edge or floor horizon has only one.
  const halfWidths = [Math.max(1, b * 0.06), Math.max(1.5, b * 0.115)];
  for (const side of [-1, 1]) {
    for (const slope of [0, -0.08, 0.08, -0.17, 0.17, -0.3, 0.3, -0.45, 0.45]) {
      for (const shift of [0, -0.09, 0.09, -0.18, 0.18]) {
        for (const halfWidth of halfWidths) {
          const flank = Math.max(2, Math.round(1.8 * halfWidth));
          const core = Math.floor(halfWidth * 0.4);
          let bright = 0, dark = 0, brightRun = 0, darkRun = 0, longest = 0;
          for (let i = 0; i < 11; i++) {
            const dx = side * (a + b * (0.12 + i * 0.115));
            const col = Math.round(x + dx);
            const row = Math.round(y + shift * b + slope * dx);
            if (col < 0 || col >= w || row < flank || row + flank >= h) break;
            const j = row * w + col;
            const centre = (px[j - core * w] + px[j + core * w]) / 2;
            const above = px[j - flank * w], below = px[j + flank * w];
            const light = centre - Math.max(above, below) >= 11;
            const shade = Math.min(above, below) - centre >= 11;
            if (light) bright++;
            if (shade) dark++;
            brightRun = light ? brightRun + 1 : 0;
            darkRun = shade ? darkRun + 1 : 0;
            longest = Math.max(longest, brightRun, darkRun);
          }
          if (Math.max(bright, dark) >= 8 && longest >= 5) return true;
        }
      }
    }
  }
  return false;
}
