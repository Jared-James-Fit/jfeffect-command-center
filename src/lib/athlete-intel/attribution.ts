/**
 * Who information is from, said right (pure but for one name lookup): the
 * person uploading is never mistaken for the person it came from. A name
 * typed for one role never follows the coach to another chip; a name is
 * remembered only with a role that takes one; and "Me (handler)" is only the
 * picker's word for the person picking. What's stored, and what everyone else
 * reads (other staff, Cleo, the athlete's gameplan), is the handler's own name
 * ("Coach Jared"), worked out on the server from who's signed in, never typed,
 * else "Game day handler" (types.ts PROVIDER_LABEL).
 */
import { PROVIDER_LABEL, type Provider } from "./types";

/** The picker's words: the same roles, with the handler as the person picking. */
export const PROVIDER_PICK_LABEL: Record<Provider, string> = { ...PROVIDER_LABEL, handler: "Me (handler)" };

/** The roles that carry a typed name (the athlete, the handler and Unknown never do). */
export const NAMED_PROVIDERS: readonly Provider[] = ["primary_coach", "other_coach", "other"];
export const takesName = (p: Provider) => NAMED_PROVIDERS.includes(p);

export type RememberedProvider = { provider: Provider; name: string };

/** The name a provider chip starts with: the one remembered for that same role, else their coach's known name for the primary coach, else nothing (never carried over from another role). */
export function nameForProvider(p: Provider, o: { remembered?: RememberedProvider | null; coachName?: string | null }): string {
  if (!takesName(p)) return "";
  const r = o.remembered;
  if (r && r.provider === p && r.name?.trim()) return r.name.trim();
  return p === "primary_coach" ? (o.coachName ?? "").trim() : "";
}

/** What's remembered for next time: the role, and a name only with a role that takes one. */
export const rememberEntry = (p: Provider, name: string): RememberedProvider => ({ provider: p, name: takesName(p) ? name.trim() : "" });

/** The name stored with what's added: the signed-in handler's own for "handler" (whatever was typed), else what was typed. */
export function attributedName(p: Provider, typed: string | null | undefined, handlerName: string | null): string | null {
  if (p === "handler") return handlerName;
  return typed?.trim() || null;
}

/** How a staff member is named on what they add for an athlete: "Coach Jared"; null when there's no name on file. */
export async function staffDisplayName(sb: any, userId: string | null | undefined): Promise<string | null> {
  if (!userId) return null;
  const first = (s: unknown) => String(s ?? "").trim().split(/\s+/)[0] ?? "";
  try {
    const { data: c } = await sb.from("coaches").select("first_name, full_name").eq("user_id", userId).maybeSingle();
    let name = first(c?.first_name) || first(c?.full_name);
    if (!name) {
      const { data: p } = await sb.from("profiles").select("full_name").eq("id", userId).maybeSingle();
      name = first(p?.full_name);
    }
    // a name, never an address or a link
    if (!name || /[@/]|https?:/i.test(name)) return null;
    return `Coach ${name.slice(0, 40)}`;
  } catch {
    return null;
  }
}
