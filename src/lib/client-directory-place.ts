import { restorePlace } from "@/lib/tab-places";

// A profile is a modal over the directory, not a new list visit. Router scroll
// restoration and the modal's scroll lock can both change the window position
// during its exit, so capture the list's position before opening the modal.
type DirectoryPlace = { key: string; y: number };
let place: DirectoryPlace | null = null;
let cancelRestore: (() => void) | undefined;

const OVERLAY_PARAMS = ["clientId", "clientTab", "teamUserId", "teamCoachId", "memberId", "memberTab", "peek"];
// The directory's validated defaults may be written to the URL on navigation.
const DIRECTORY_DEFAULTS = {
  search: "", status: "all", flags: "", coachingType: "all", sort: "name",
  service: "all", handlingView: "active", page: "1", size: "15", lifecycle: "active", kind: "clients",
};

export function clientDirectoryPlaceKey(pathname: string, search: string): string | null {
  if (pathname.replace(/\/$/, "") !== "/admin/clients") return null;
  const params = new URLSearchParams(search);
  for (const name of OVERLAY_PARAMS) params.delete(name);
  for (const [name, value] of Object.entries(DIRECTORY_DEFAULTS)) {
    if (params.get(name) === value) params.delete(name);
  }
  params.sort();
  return params.toString();
}

function hasOverlay(search: string): boolean {
  const params = new URLSearchParams(search);
  return ["clientId", "teamUserId", "teamCoachId", "memberId", "peek"].some((name) => params.has(name));
}

export function captureClientDirectoryPlace(): void {
  if (typeof window === "undefined") return;
  cancelRestore?.();
  cancelRestore = undefined;
  const { pathname, search } = window.location;
  const key = clientDirectoryPlaceKey(pathname, search);
  if (key === null) {
    place = null;
    return;
  }
  // Switching profiles or moving from the workout peek into a profile must
  // not replace the background list position with the overlay's scroll.
  if (hasOverlay(search)) return;
  place = { key, y: window.scrollY };
}

export function restoreClientDirectoryPlace(): void {
  if (typeof window === "undefined") return;
  const { pathname, search } = window.location;
  if (hasOverlay(search)) return;
  const saved = place;
  place = null;
  if (!saved || clientDirectoryPlaceKey(pathname, search) !== saved.key) return;
  cancelRestore?.();
  // Called after Radix has removed its focus scope and scroll lock. The
  // existing bounded restore handles layout settling and yields to user input.
  cancelRestore = restorePlace(saved.y);
}
