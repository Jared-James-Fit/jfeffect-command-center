import { DEFAULT_FILM_SETTINGS, FILM_SETTINGS_KEY, defaultFilmSound, readFilmSettings, sanitizeFilmSettings, touchFirst, type FilmSettings } from "./film-settings";

export type WorkoutCameraPreferences = {
  settings: FilmSettings;
  level: boolean;
  lensId: string | null;
  zoom: number | null;
  torch: boolean;
};

const PREFIX = "jf-workout-camera-v1:";
const MIGRATED = PREFIX + "legacy-owner";

function storage(): Storage | null {
  try { return typeof localStorage === "undefined" ? null : localStorage; } catch { return null; }
}

export function readWorkoutCameraPreferences(uid: string | undefined, store: Pick<Storage, "getItem"> | null = storage(), touch = touchFirst()): WorkoutCameraPreferences {
  const defaults = { ...DEFAULT_FILM_SETTINGS, sound: defaultFilmSound(touch), grid: true };
  const fallback = { settings: defaults, level: true, lensId: null, zoom: null, torch: false };
  try {
    const raw = uid ? store?.getItem(PREFIX + uid) : null;
    if (!raw) {
      // The old camera saved device-wide preferences. Adopt them once, not into every account.
      const owner = store?.getItem(MIGRATED);
      if (uid && (!owner || owner === uid) && store?.getItem(FILM_SETTINGS_KEY)) {
        const legacy = JSON.parse(store.getItem(FILM_SETTINGS_KEY)!);
        const film = readFilmSettings(store, touch);
        return { ...fallback, settings: { ...film, grid: typeof legacy?.grid === "boolean" ? film.grid : true } };
      }
      return fallback;
    }
    const value = JSON.parse(raw);
    const settings = sanitizeFilmSettings(value?.settings, defaults.sound);
    return {
      settings: { ...settings, grid: typeof value?.settings?.grid === "boolean" ? value.settings.grid : true },
      level: value?.level !== false,
      lensId: typeof value?.lensId === "string" && value.lensId ? value.lensId : null,
      zoom: typeof value?.zoom === "number" && Number.isFinite(value.zoom) && value.zoom > 0 ? value.zoom : null,
      torch: value?.torch === true,
    };
  } catch { return fallback; }
}

export function saveWorkoutCameraPreferences(uid: string | undefined, value: WorkoutCameraPreferences, store: Pick<Storage, "getItem" | "setItem"> | null = storage()): void {
  if (!uid || !store) return;
  try {
    store.setItem(PREFIX + uid, JSON.stringify(value));
    if (!store.getItem(MIGRATED)) store.setItem(MIGRATED, uid);
  } catch { /* blocked storage: preferences last for the open camera */ }
}

/** Share only framing/audio choices between cameras; never overwrite camera-specific capture settings. */
export type CameraToolPreferences = { grid: boolean; level: boolean; sound: boolean };
export function readCameraTools(uid: string | undefined): CameraToolPreferences {
  const p = readWorkoutCameraPreferences(uid);
  return { grid: p.settings.grid, level: p.level, sound: p.settings.sound };
}
export function saveCameraTools(uid: string | undefined, patch: Partial<CameraToolPreferences>, store: Pick<Storage, "getItem" | "setItem"> | null = storage()): void {
  const p = readWorkoutCameraPreferences(uid, store);
  const { level, grid, sound } = patch;
  saveWorkoutCameraPreferences(uid, {
    ...p,
    level: level ?? p.level,
    settings: { ...p.settings, grid: grid ?? p.settings.grid, sound: sound ?? p.settings.sound },
  }, store);
}
