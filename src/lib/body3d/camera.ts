/** Camera gestures in CSS pixels, shared with the WebGL projection. */
export type CameraState = { yaw: number; pitch: number; zoom: number; panX: number; panY: number };
export type Point = { x: number; y: number };
export type Viewport = { width: number; height: number };
export type DragMode = "auto" | "rotate" | "pan";
export const PAN_ZOOM = 1.15;
export const BODY_FOV = (26 * Math.PI) / 180;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
export const midpoint = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
export function cameraDistance(zoom: number, aspect: number, fov = BODY_FOV) {
  const t = Math.tan(fov / 2);
  return Math.max(1.08 / t, 0.55 / (t * Math.max(0.001, aspect))) / zoom;
}
function unitsPerPixel(zoom: number, v: Viewport) {
  const h = Math.max(1, v.height);
  return 2 * cameraDistance(zoom, v.width / h) * Math.tan(BODY_FOV / 2) / h;
}
function bounded(cam: CameraState): CameraState {
  return { ...cam, panX: clamp(cam.panX, -0.55, 0.55), panY: clamp(cam.panY, -0.95, 0.95) };
}
/** One-finger/left drag rotates at fit and pans when enlarged unless explicitly overridden. */
export function dragCamera(cam: CameraState, dx: number, dy: number, viewport: Viewport, mode: DragMode = "auto", forcePan = false): CameraState {
  if (forcePan || mode === "pan" || (mode === "auto" && cam.zoom > PAN_ZOOM)) {
    const scale = unitsPerPixel(cam.zoom, viewport);
    return bounded({ ...cam, panX: cam.panX - dx * scale, panY: cam.panY + dy * scale });
  }
  return { ...cam, yaw: cam.yaw + dx * 0.012, pitch: clamp(cam.pitch + dy * 0.006, -0.35, 0.35) };
}
/** Simultaneous pinch and pan around the moving centroid, in viewport-local coordinates. */
export function zoomCamera(cam: CameraState, ratio: number, before: Point, after: Point, v: Viewport): CameraState {
  const zoom = clamp(cam.zoom * (Number.isFinite(ratio) && ratio > 0 ? ratio : 1), 1, 3.2);
  const oldScale = unitsPerPixel(cam.zoom, v), newScale = unitsPerPixel(zoom, v);
  const cx = v.width / 2, cy = v.height / 2;
  return bounded({
    ...cam, zoom,
    panX: cam.panX + (before.x - cx) * oldScale - (after.x - cx) * newScale,
    panY: cam.panY - (before.y - cy) * oldScale + (after.y - cy) * newScale,
  });
}
