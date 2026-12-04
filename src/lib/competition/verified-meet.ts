import { toMinutes } from "./event-timeline";

/** Fill gaps from an event notice only when the stored event and venue match. */
export function verifiedMeet<T extends {
  name: string;
  meet_date: string;
  location?: string | null;
  timezone?: string | null;
  federation?: string | null;
  session_label?: string | null;
  lifting_start?: string | null;
  weigh_in_at?: string | null;
  schedule?: Record<string, any> | null;
}>(meet: T): T {
  // https://manitobapowerlifting.ca/total-fortification-2026-registration/
  const totalFortification = meet.meet_date === "2026-12-05" && /^total fortification(?: 2026)?$/i.test(meet.name.trim())
    && /nxt[.\s]*lvl[.\s]*performance|81 plymouth st/i.test(meet.location ?? "");
  if (!totalFortification) return meet;
  const storedSession = /\bsession\s*([12])\b/i.exec(meet.session_label ?? "")?.[1];
  const pairedSession = !meet.session_label && [["07:00", "09:00"], ["07:45", "09:45"]]
    .findIndex(([weighIn, lifting]) => toMinutes(meet.weigh_in_at) === toMinutes(weighIn) && toMinutes(meet.lifting_start) === toMinutes(lifting));
  const session = storedSession || (pairedSession === 0 || pairedSession === 1 ? String(pairedSession + 1) : undefined);
  const lifting = session === "1" ? "09:00" : session === "2" ? "09:45" : null;
  const weighIn = session === "1" ? "07:00" : session === "2" ? "07:45" : null;
  const schedule = meet.schedule ?? {};
  return {
    ...meet,
    location: "NXT LVL Performance · Winnipeg, MB",
    timezone: meet.timezone || "America/Winnipeg",
    federation: meet.federation || "CanPL / Manitoba Powerlifting Association",
    session_label: meet.session_label || (session ? `Session ${session}` : null),
    lifting_start: meet.lifting_start || lifting,
    weigh_in_at: meet.weigh_in_at || weighIn,
    schedule: {
      ...schedule,
      verified: {
        ...schedule.verified,
        ...(lifting && (!meet.lifting_start || toMinutes(meet.lifting_start) === toMinutes(lifting)) ? { lifting_start: true } : {}),
        ...(weighIn && (!meet.weigh_in_at || toMinutes(meet.weigh_in_at) === toMinutes(weighIn)) ? { weigh_in_at: true } : {}),
      },
    },
  };
}
