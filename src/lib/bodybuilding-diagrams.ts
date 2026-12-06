import type { BodybuildingMechanism } from "@/lib/post-decks";
import { COLOR } from "@/lib/post-design";

export type { BodybuildingMechanism } from "@/lib/post-decks";

/** The same box in the feed's 1080 × 1350 card and its animation overlay. */
export const DIAGRAM_FEED_BOX = { x: 70, y: 405, width: 820, height: 580 } as const;

const INK = "#f3f1ec";
const MUTED = "#bcc0c8";
const PANEL = "#1b1c21";
const JOINT = { x: 238, y: 330 };
const ARM = 258;
const TOP_ANGLE = 72 * Math.PI / 180;
type Ctx = CanvasRenderingContext2D;

function line(c: Ctx, x1: number, y1: number, x2: number, y2: number, color: string, width: number) {
  c.beginPath();
  c.moveTo(x1, y1);
  c.lineTo(x2, y2);
  c.strokeStyle = color;
  c.lineWidth = width;
  c.stroke();
}

function circle(c: Ctx, x: number, y: number, r: number, color: string) {
  c.fillStyle = color;
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.fill();
}

function label(c: Ctx, value: string, x: number, y: number, color = INK, size = 32) {
  c.fillStyle = color;
  c.font = `600 ${size}px system-ui, sans-serif`;
  c.textBaseline = "middle";
  c.fillText(value, x, y);
}

/** Smooth travel with a brief hold at both endpoints to read the lines. */
function curlAngle(phase: number) {
  const travel = (1 - Math.cos(phase * 2 * Math.PI)) / 2;
  return TOP_ANGLE * Math.min(1, Math.max(0, (travel - 0.10) / 0.80));
}

function wrist(angle: number) {
  return { x: JOINT.x + ARM * Math.cos(angle), y: JOINT.y - ARM * Math.sin(angle) };
}

function plate(c: Ctx, x: number, y: number, width: number, height: number, color: string) {
  const r = Math.min(9, width * 0.25);
  c.fillStyle = color;
  c.beginPath();
  c.moveTo(x + r, y);
  c.lineTo(x + width - r, y);
  c.lineTo(x + width, y + r);
  c.lineTo(x + width, y + height - r);
  c.lineTo(x + width - r, y + height);
  c.lineTo(x + r, y + height);
  c.lineTo(x, y + height - r);
  c.lineTo(x, y + r);
  c.closePath();
  c.fill();
}

function forearm(c: Ctx, angle: number, ghost = false) {
  const armColor = ghost ? "#575a64" : "#d6d7da";
  c.save();
  c.translate(JOINT.x, JOINT.y);
  c.rotate(-angle);
  // The forearm broadens at the elbow, tapers to the wrist and wraps around the grip.
  c.fillStyle = armColor;
  c.beginPath();
  c.moveTo(-13, -6);
  c.bezierCurveTo(0, -33, 42, -30, 71, -24);
  c.bezierCurveTo(115, -22, 175, -7, 217, -7);
  c.lineTo(239, -15);
  c.quadraticCurveTo(259, -22, 270, -5);
  c.quadraticCurveTo(277, 9, 261, 20);
  c.quadraticCurveTo(243, 26, 224, 12);
  c.bezierCurveTo(171, 12, 114, 24, 60, 29);
  c.quadraticCurveTo(5, 36, -13, 13);
  c.closePath();
  c.fill();
  c.restore();
  const hand = wrist(angle);
  // Two broad end plates and a short knurled handle seen slightly obliquely.
  c.save();
  c.translate(hand.x, hand.y);
  c.rotate(-0.18 - 0.35 * angle);
  line(c, -45, 0, 45, 0, ghost ? "#646873" : "#9299a5", 13);
  plate(c, -48, -25, 20, 50, ghost ? "#626570" : "#a2a6af");
  plate(c, -35, -33, 23, 66, ghost ? "#757883" : "#c3c5cd");
  plate(c, 15, -33, 23, 66, ghost ? "#757883" : "#e0e1e5");
  plate(c, 34, -25, 18, 50, ghost ? "#626570" : "#a2a6af");
  plate(c, -10, -14, 23, 28, ghost ? "#898b92" : "#f1ece8");
  c.restore();
}

function gravity(c: Ctx, x: number, from: number, to: number, dim = false) {
  c.save();
  const color = dim ? "#6c707c" : INK;
  c.setLineDash([8, 10]);
  line(c, x, from, x, to - 10, color, dim ? 2 : 4);
  c.setLineDash([]);
  line(c, x - 7, to - 13, x, to, color, dim ? 2 : 4);
  line(c, x + 7, to - 13, x, to, color, dim ? 2 : 4);
  c.restore();
}

function curl(c: Ctx, phase?: number) {
  const reference = wrist(TOP_ANGLE);
  const angle = phase === undefined ? 0 : curlAngle(phase);
  const hand = wrist(angle);
  const yMeasure = 454;

  // Shoulder, sleeve and upper arm hold their places as the forearm rotates.
  c.fillStyle = "#353940";
  c.beginPath();
  c.moveTo(57, 293);
  c.lineTo(68, 136);
  c.quadraticCurveTo(77, 74, 123, 63);
  c.quadraticCurveTo(159, 56, 184, 84);
  c.lineTo(192, 142);
  c.quadraticCurveTo(151, 135, 122, 168);
  c.lineTo(107, 292);
  c.closePath();
  c.fill();
  c.fillStyle = "#a4a7af";
  c.beginPath();
  c.moveTo(125, 150);
  c.quadraticCurveTo(139, 107, 181, 111);
  c.quadraticCurveTo(192, 136, 191, 163);
  c.bezierCurveTo(221, 201, 221, 269, 254, 310);
  c.quadraticCurveTo(270, 342, 241, 352);
  c.quadraticCurveTo(202, 351, 185, 303);
  c.bezierCurveTo(156, 253, 144, 203, 125, 150);
  c.fill();

  forearm(c, TOP_ANGLE, true);
  if (phase === undefined) {
    gravity(c, reference.x, reference.y + 38, yMeasure - 14, true);
    label(c, "Near the top", reference.x + 70, 79, MUTED);
  }
  forearm(c, angle);
  circle(c, JOINT.x, JOINT.y, 14, PANEL);
  circle(c, JOINT.x, JOINT.y, 7, COLOR.redOnDark);
  line(c, 170, 375, JOINT.x - 12, JOINT.y + 16, MUTED, 2.5);
  label(c, "Elbow", 63, 381, MUTED);

  gravity(c, hand.x, hand.y + 40, yMeasure - 16);
  label(c, "Gravity", hand.x + 18, 404);
  // Both ends project onto the same horizontal measuring line.
  c.save();
  c.setLineDash([5, 9]);
  line(c, JOINT.x, JOINT.y + 19, JOINT.x, yMeasure, "#858993", 2);
  c.restore();
  line(c, JOINT.x, yMeasure, hand.x, yMeasure, COLOR.redOnDark, 7);
  for (const x of [JOINT.x, hand.x]) line(c, x, yMeasure - 10, x, yMeasure + 10, COLOR.redOnDark, 5);
  label(c, "Moment arm", JOINT.x - 2, yMeasure + 48, COLOR.redOnDark, 36);
}

/** A selector engages the plates above it. Only the selected plates move on a rep. */
function stack(c: Ctx, x: number, count: number, rise: number) {
  const total = 8, pitch = 28, width = 177;
  const top = 205;
  for (const guide of [x + 39, x + width - 39]) line(c, guide, 102, guide, 454, "#69717f", 6);
  for (let i = total - 1; i >= 0; i--) {
    const engaged = i < count;
    const y = top + i * pitch - (engaged ? rise : 0);
    plate(c, x, y, width, 26, engaged ? "#bdc0c9" : "#494d57");
    circle(c, x + width * 0.50, y + 13, 4, PANEL);
    if (i === count - 1) {
      line(c, x + width * 0.50, y + 13, x + width + 17, y + 13, COLOR.redOnDark, 7);
      circle(c, x + width + 17, y + 13, 12, COLOR.redOnDark);
    }
  }
  line(c, x - 13, 436, x + width + 13, 436, "#737887", 4);
}

function dropSet(c: Ctx, phase?: number) {
  const rep = (t: number) => (1 - Math.cos(Math.min(1, Math.max(0, t)) * 2 * Math.PI)) / 2;
  // A still image shows both stacks partway through a rep so the selected loads are visible.
  const riseA = phase === undefined ? 61 : 72 * rep(phase * 2);
  const riseB = phase === undefined ? 61 : 72 * rep((phase - 0.5) * 2);
  label(c, "Working set", 58, 64, INK, 39);
  label(c, "After the drop", 445, 64, INK, 39);
  // Seven equal plates to five is a 29% reduction, a concrete example of a 20–30% drop.
  stack(c, 70, 7, riseA);
  stack(c, 470, 5, riseB);
  line(c, 307, 284, 398, 284, COLOR.redOnDark, 6);
  line(c, 380, 266, 398, 284, COLOR.redOnDark, 6);
  line(c, 380, 302, 398, 284, COLOR.redOnDark, 6);
  label(c, "More plates", 73, 497, MUTED);
  label(c, "Fewer plates", 470, 497, MUTED);
}

/** Draw the entire local 820 × 580 panel. Omit phase for the static export and reduced-motion poster. */
export function paintBodybuildingDiagram(c: Ctx, mechanism: BodybuildingMechanism, phase?: number) {
  c.save();
  c.fillStyle = PANEL;
  c.fillRect(0, 0, DIAGRAM_FEED_BOX.width, DIAGRAM_FEED_BOX.height);
  c.lineJoin = "round";
  c.lineCap = "round";
  const frame = phase !== undefined && Number.isFinite(phase) ? ((phase % 1) + 1) % 1 : undefined;
  if (mechanism === "curl_moment_arm") curl(c, frame);
  else dropSet(c, frame);
  c.restore();
}
