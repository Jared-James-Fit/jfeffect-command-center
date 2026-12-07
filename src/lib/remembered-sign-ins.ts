// Local sign-in convenience only. Each address is an independent Auth identity.
// Never store a password, infer permissions, or discover another person's accounts here.
export type SignInKind = "personal" | "team";
export type SavedSignIns = Partial<Record<SignInKind, string>>;
export const SAVED_SIGN_INS_KEY = "jf:remembered-sign-ins:v1";
export const SIGN_IN_OPTIONS = [
  { kind: "personal", label: "Personal", description: "My training & coaching" },
  { kind: "team", label: "Coach / team", description: "My clients & business" },
] as const;

export function signInKindForRole(role: string): SignInKind | null {
  if (role === "client" || role === "member") return "personal";
  if (["admin", "coach", "media_manager", "finance", "specialist"].includes(role)) return "team";
  return null;
}
export function readSavedSignIns(storage?: Pick<Storage, "getItem">): SavedSignIns {
  try {
    const raw = JSON.parse((storage ?? localStorage).getItem(SAVED_SIGN_INS_KEY) ?? "{}");
    const result: SavedSignIns = {};
    for (const kind of ["personal", "team"] as const) {
      if (typeof raw?.[kind] === "string" && raw[kind].trim()) result[kind] = raw[kind].trim().toLowerCase();
    }
    return result;
  } catch { return {}; }
}
export function rememberSignIn(email: string | null | undefined, role: string, storage?: Pick<Storage, "getItem" | "setItem">) {
  const kind = signInKindForRole(role);
  const normalized = email?.trim().toLowerCase();
  if (!kind || !normalized) return;
  try {
    const store = storage ?? localStorage;
    const saved = readSavedSignIns(store);
    // An address moved to another role must not become two apparent logins.
    const other = kind === "personal" ? "team" : "personal";
    if (saved[other] === normalized) delete saved[other];
    saved[kind] = normalized;
    store.setItem(SAVED_SIGN_INS_KEY, JSON.stringify(saved));
  } catch { /* sign-in works even with storage blocked */ }
}
export function forgetSavedSignIns(storage?: Pick<Storage, "removeItem">) {
  try {
    const store = storage ?? localStorage;
    store.removeItem(SAVED_SIGN_INS_KEY);
    store.removeItem("jf:last-email");
  } catch { /* storage unavailable */ }
}
export function hasSeparateSignIns(saved: SavedSignIns): boolean {
  return !!(saved.personal && saved.team && saved.personal !== saved.team);
}
