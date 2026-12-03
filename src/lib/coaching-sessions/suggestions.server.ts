/**
 * The hourly sweep for suggested meetings (the `meeting-suggestions-tick` hook;
 * docs/COACHING_SESSIONS.md "Calls & Meetings"). Server only, service role:
 * every coaching client (and every athlete in competition handling) is read in
 * a handful of batched queries, never a meeting prep per client, and the pure
 * engine (suggestions.ts) decides what should be open. Then at most three new
 * suggestions a run get their meeting built ahead (a coaching_sessions row with
 * its plan, exactly as the coach would prepare it), only when there's enough on
 * file. Nothing here books, sends or asks a model anything: the coach decides.
 */
import { accountKind } from "@/lib/client-account-label";
import { CALLS_MEETINGS_RELEASED } from "./release";
import { NOT_TRAINING_FILTER, isTrainingSessionType } from "@/lib/booking-types";
import { detectEvents } from "./events";
import {
  addDays,
  planSuggestions,
  prepIsSufficient,
  sharedMeetingTitle,
  untouchedPrebuilt,
  type ClientFacts,
  type Evidence,
  type ExistingSuggestion,
  type ServiceKind,
  type Suggestion,
} from "./suggestions";

type Db = any;

const DAY = 86_400_000;
const PREBUILD_PER_RUN = 3;
const CHUNK = 150;

const TEST_LOGIN = /@(example\.(com|org|net))$|\.(test|example|invalid|localhost)$/i;

const todayIn = (tz: string | null | undefined, now: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Winnipeg", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);

const dateIn = (iso: string, tz: string | null | undefined) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz || "America/Winnipeg", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

function chunks<T>(xs: T[], n = CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

/** Every row a query returns for these ids, read in chunks (a long id list never makes one huge URL). */
async function byIds<T = any>(ids: string[], read: (ids: string[]) => Promise<{ data: T[] | null; error: any }>): Promise<T[]> {
  const out: T[] = [];
  for (const part of chunks(ids)) {
    const { data, error } = await read(part);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

const safe = async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> => {
  try {
    return await fn();
  } catch (e) {
    console.warn("[meeting-suggestions] part skipped", e);
    return fallback;
  }
};

/** The service a client pays for, read from their package (never guessed from anything else). */
export function serviceOf(enrollment: { included_calls?: number | null; coaching_packages?: { slug?: string | null; included_calls?: number | null } | null } | null): ServiceKind {
  const slug = String(enrollment?.coaching_packages?.slug ?? "").toLowerCase();
  if (slug === "nutrition" || slug.startsWith("nutrition-coaching")) return "nutrition";
  if (/lifestyle/.test(slug)) return "lifestyle";
  const calls = enrollment ? (enrollment.included_calls ?? enrollment.coaching_packages?.included_calls ?? 0) : 0;
  if (slug === "plus" || calls > 0) return "plus";
  return "coaching";
}

const RED_FLAG_REASONS = new Set(["red_flag", "severe", "stopped"]);
const REASON_WORDS: Record<string, string> = { red_flag: "a warning sign", severe: "severe", stopped: "stopped a session" };

/**
 * One sweep: read every client's facts, work out what should be open, write
 * it, then build up to three meetings ahead. Returns what it did.
 */
export async function refreshMeetingSuggestions(sb: Db, now: Date = new Date()) {
  if (!CALLS_MEETINGS_RELEASED) return { skipped: "release_deferred" };
  const nowIso = now.toISOString();

  // 1. Who: coaching clients, and athletes in competition handling (their meet only)
  const [{ data: coachingRows, error: cErr }, handlingRows] = await Promise.all([
    sb
      .from("clients")
      .select("id, first_name, preferred_name, email, timezone, created_at, converted_to_client_at, assigned_coach_id, status, archived, service_tier, last_signed_in_at")
      .eq("service_tier", "coaching")
      .eq("archived", false)
      .limit(3000),
    safe(async () => {
      const { data, error } = await sb
        .from("competition_handling")
        .select("client_id, competition_id, status, handler_user_id, access_starts_on, access_ends_on")
        .in("status", ["onboarding", "preparing", "ready"])
        .limit(1000);
      if (error) throw new Error(error.message);
      return (data ?? []) as any[];
    }, [] as any[]),
  ]);
  if (cErr) throw new Error(cErr.message);
  const coachingClients = ((coachingRows ?? []) as any[]).filter((c) => accountKind(c) === "client" && !TEST_LOGIN.test(String(c.email ?? "")));
  const coachingIds = new Set(coachingClients.map((c) => c.id as string));
  const handlingOnlyIds = [...new Set(handlingRows.map((h) => h.client_id as string))].filter((id) => !coachingIds.has(id));
  const handlingOnly = handlingOnlyIds.length
    ? (
        await byIds(handlingOnlyIds, (ids) =>
          sb.from("clients").select("id, first_name, preferred_name, email, timezone, created_at, converted_to_client_at, assigned_coach_id, status, archived, service_tier, last_signed_in_at").in("id", ids),
        )
      ).filter((c: any) => !c.archived && !["deactivated", "archived"].includes(accountKind(c)) && !TEST_LOGIN.test(String(c.email ?? "")))
    : [];
  const clients = [...coachingClients, ...handlingOnly] as any[];
  const ids = clients.map((c) => c.id as string);

  // existing suggestions (open, snoozed, and dismissals that still count) are read even with no clients
  const quietSince = new Date(now.getTime() - 31 * DAY).toISOString();
  const { data: existingRows, error: eErr } = await sb
    .from("meeting_suggestions")
    .select("id, client_id, coach_user_id, kind, dedupe_key, fingerprint, status, snooze_until, decided_at, created_at, priority, session_id, evidence")
    .or(`status.in.(open,snoozed),and(status.in.(dismissed,booked),decided_at.gte.${quietSince})`)
    .limit(5000);
  if (eErr) throw new Error(eErr.message);
  const existing: ExistingSuggestion[] = ((existingRows ?? []) as any[]).map((r) => ({
    id: r.id,
    clientId: r.client_id,
    coachUserId: r.coach_user_id ?? null,
    kind: r.kind,
    dedupeKey: r.dedupe_key,
    fingerprint: r.fingerprint ?? null,
    status: r.status,
    snoozeUntil: r.snooze_until ?? null,
    decidedAt: r.decided_at ?? null,
    createdAt: r.created_at,
    priority: r.priority ?? 0,
    sessionId: r.session_id ?? null,
  }));
  const liveSuggestionIds = new Set(existing.filter((e) => e.status === "open" || e.status === "snoozed").map((e) => e.id));
  // evidence lines the sweep doesn't own (the pre-build's note) are kept through a refresh
  const keptEvidence = new Map<string, Evidence[]>(
    ((existingRows ?? []) as any[]).map((r) => [r.id as string, ((r.evidence ?? []) as Evidence[]).filter((e) => e?.source === "prebuild")]),
  );

  // 2. Everything else, batched across clients
  const since365 = new Date(now.getTime() - 365 * DAY).toISOString();
  const ahead60 = new Date(now.getTime() + 60 * DAY).toISOString();
  const earliestToday = addDays(nowIso.slice(0, 10), -2);
  const [coaches, enrollments, calls, sessions, followUps, competitions, preps, blocks, checkins, nutrition, forms] = await Promise.all([
    safe(async () => {
      const { data, error } = await sb.from("coaches").select("id, user_id");
      if (error) throw new Error(error.message);
      return (data ?? []) as any[];
    }, [] as any[]),
    safe(
      () =>
        byIds(ids, (part) =>
          sb
            .from("coaching_package_enrollments")
            .select("client_id, included_calls, coaching_packages(slug, kind, name, included_calls, call_minutes, call_booking_card_id)")
            .eq("status", "active")
            .in("client_id", part),
        ),
      [] as any[],
    ),
    safe(
      () =>
        byIds(ids, (part) =>
          sb
            .from("pt_sessions")
            .select("id, client_id, session_type, status, starts_at, created_at")
            .in("client_id", part)
            .in("status", ["Scheduled", "Completed"])
            .gte("starts_at", since365)
            .lte("starts_at", ahead60)
            .or(NOT_TRAINING_FILTER)
            .limit(5000),
        ),
      [] as any[],
    ),
    safe(
      () =>
        byIds(ids, (part) =>
          sb
            .from("coaching_sessions")
            .select("id, client_id, status, format, scheduled_at, created_at, competition_id, event, suggestion_id, pt_session_id, auto_prepared")
            .in("client_id", part)
            .neq("status", "cancelled")
            .gte("created_at", since365)
            .limit(5000),
        ),
      [] as any[],
    ),
    // a finished meeting's agreed next conversation (only recent ones Cleo read)
    safe(
      () =>
        byIds(ids, (part) =>
          sb
            .from("coaching_sessions")
            .select("id, client_id, scheduled_at, created_at, analysis")
            .in("client_id", part)
            .eq("status", "done")
            .eq("analysis_status", "ready")
            .gte("created_at", new Date(now.getTime() - 50 * DAY).toISOString())
            .limit(500),
        ),
      [] as any[],
    ),
    safe(
      () =>
        byIds(ids, (part) =>
          sb
            .from("competitions")
            .select("id, client_id, name, meet_date, location, weight_class, status, prep_id, internal_test")
            .in("client_id", part)
            .gte("meet_date", earliestToday)
            .lte("meet_date", addDays(nowIso.slice(0, 10), 70)),
        ),
      [] as any[],
    ),
    safe(
      () =>
        byIds(ids, (part) =>
          sb
            .from("pl_preps")
            .select("id, client_id, title, event_name, event_date, weight_class, status, archived")
            .in("client_id", part)
            .gte("event_date", earliestToday)
            .lte("event_date", addDays(nowIso.slice(0, 10), 70)),
        ),
      [] as any[],
    ),
    safe(
      () =>
        byIds(
          clients.filter((c) => coachingIds.has(c.id)).map((c) => c.id),
          (part) =>
            sb
              .from("pl_blocks")
              .select("id, client_id, name, start_date, end_date, status, archived")
              .in("client_id", part)
              .eq("archived", false)
              .not("start_date", "is", null)
              .or(`end_date.is.null,end_date.gte.${addDays(nowIso.slice(0, 10), -8)}`)
              .limit(5000),
        ),
      [] as any[],
    ),
    safe(
      () =>
        byIds([...coachingIds], (part) =>
          sb
            .from("messenger_checkins")
            .select("id, client_id, submitted_at, reviewed_at, ai_analysis")
            .in("client_id", part)
            .eq("task_type", "weekly_checkin")
            .is("reviewed_at", null)
            .is("superseded_at", null)
            .gte("submitted_at", new Date(now.getTime() - 8 * DAY).toISOString())
            .limit(1000),
        ),
      [] as any[],
    ),
    safe(
      () =>
        byIds([...coachingIds], (part) =>
          sb
            .from("nutrition_targets")
            .select("client_id, status, start_date, end_date, next_due_date")
            .in("client_id", part)
            .neq("status", "Archived")
            .limit(3000),
        ),
      [] as any[],
    ),
    safe(async () => {
      const { data, error } = await sb.from("nf_forms").select("id, title, form_type, category, archived, settings").eq("archived", false).limit(1000);
      if (error) throw new Error(error.message);
      return (data ?? []) as any[];
    }, [] as any[]),
  ]);

  // competition handling's meets (they may be a few weeks out)
  const handlingCompIds = [...new Set(handlingRows.map((h) => h.competition_id).filter(Boolean))] as string[];
  const handlingComps = handlingCompIds.length
    ? await safe(() => byIds(handlingCompIds, (part) => sb.from("competitions").select("id, name, meet_date, status").in("id", part)), [] as any[])
    : [];
  const compById = new Map(handlingComps.map((c: any) => [c.id, c]));

  // pain: red flags (a warning sign, severe, a stopped session) the coach hasn't looked at since
  const painFlags = await safe(async () => {
    const coachingList = clients.filter((c) => coachingIds.has(c.id));
    if (!coachingList.length) return new Map<string, { label: string; at: string; reasons: string[] }>();
    const { loadPainEntries, todayIn: painToday } = await import("@/lib/pain/load");
    const { buildPainHistory } = await import("@/lib/pain/history");
    const tz = new Map(coachingList.map((c) => [c.id as string, (c.timezone ?? null) as string | null]));
    const entries = await loadPainEntries(sb, coachingList.map((c) => c.id), { tz, days: 21 });
    const withPain = coachingList.filter((c) => (entries.get(c.id) ?? []).length > 0).map((c) => c.id as string);
    const reviews = withPain.length
      ? await byIds(withPain, (part) =>
          sb.from("pain_coach_reviews").select("client_id, kind, through_at, created_at").in("client_id", part).in("kind", ["reviewed", "used"]).order("created_at", { ascending: false }).limit(1000),
        )
      : [];
    const seen = new Map<string, string>();
    for (const r of reviews as any[]) if (!seen.has(r.client_id)) seen.set(r.client_id, r.through_at ?? r.created_at);
    const out = new Map<string, { label: string; at: string; reasons: string[] }>();
    for (const id of withPain) {
      const h = buildPainHistory(entries.get(id) ?? [], painToday(tz.get(id) ?? null));
      if (!h.latestAt) continue;
      const looked = seen.get(id);
      if (looked && looked >= h.latestAt) continue;
      const area = h.flagged.find((a) => a.reasons.some((r) => RED_FLAG_REASONS.has(r)));
      if (!area) continue;
      out.set(id, {
        label: area.label,
        at: String(h.latestAt).slice(0, 10),
        reasons: area.reasons.filter((r) => RED_FLAG_REASONS.has(r)).map((r) => REASON_WORDS[r] ?? r),
      });
    }
    return out;
  }, new Map<string, { label: string; at: string; reasons: string[] }>());

  // 3. Facts per client
  const coachUser = new Map(coaches.map((c: any) => [c.id, c.user_id ?? null]));
  const group = <T extends { client_id: string }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) m.set(r.client_id, [...(m.get(r.client_id) ?? []), r]);
    return m;
  };
  const enrollBy = new Map((enrollments as any[]).map((e) => [e.client_id, e]));
  const callsBy = group(calls as any[]);
  const sessionsBy = group(sessions as any[]);
  const followBy = group(followUps as any[]);
  const compsBy = group(competitions as any[]);
  const prepsBy = group(preps as any[]);
  const blocksBy = group(blocks as any[]);
  const checkinsBy = group(checkins as any[]);
  const nutritionBy = group(nutrition as any[]);
  const handlingBy = group(handlingRows as any[]);

  const facts: ClientFacts[] = [];
  for (const c of clients) {
    const tz = c.timezone ?? null;
    const today = todayIn(tz, now);
    const handlingOnlyClient = !coachingIds.has(c.id);
    const enrollment = enrollBy.get(c.id) ?? null;
    const service: ServiceKind = handlingOnlyClient ? "handling" : serviceOf(enrollment);

    // calls: the next booked one, the last that happened
    const myCalls = ((callsBy.get(c.id) ?? []) as any[]).filter((p) => !isTrainingSessionType(p.session_type));
    const upcoming = myCalls.filter((p) => p.status === "Scheduled" && p.starts_at && Date.parse(p.starts_at) >= now.getTime() - 2 * 3_600_000).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const happened = myCalls.filter((p) => p.starts_at && Date.parse(p.starts_at) < now.getTime() && p.status === "Completed");
    const mySessions = (sessionsBy.get(c.id) ?? []) as any[];
    const done = mySessions.filter((s) => s.status === "done");
    const dates = [
      ...done.map((s) => dateIn(s.scheduled_at ?? s.created_at, tz)),
      ...happened.map((p) => dateIn(p.starts_at, tz)),
    ].sort();
    const lastMeetingOn = dates.length ? dates[dates.length - 1] : null;
    // a meeting the coach already has on the go: prepared or live, not a suggestion still waiting on them
    const openMeeting = mySessions.find(
      (s) =>
        (s.status === "ready" || s.status === "live") &&
        !(s.suggestion_id && liveSuggestionIds.has(s.suggestion_id)) &&
        (s.scheduled_at ? Date.parse(s.scheduled_at) >= now.getTime() - 2 * 3_600_000 : Date.parse(s.created_at) >= now.getTime() - 30 * DAY),
    );

    // their next meet (one per meet, from their records)
    const events = detectEvents({ today, competitions: (compsBy.get(c.id) ?? []) as any[], preps: (prepsBy.get(c.id) ?? []) as any[] });
    const meetEvent = events.find((e) => e.kind === "competition" && e.date && e.daysOut != null && e.daysOut >= 0) ?? null;
    const lastAbout = meetEvent
      ? done
          .filter((s) => (meetEvent.competitionId && s.competition_id === meetEvent.competitionId) || s.event?.key === meetEvent.key)
          .map((s) => dateIn(s.scheduled_at ?? s.created_at, tz))
          .sort()
          .pop() ?? null
      : null;

    // competition handling (inside the access window)
    const handling = ((handlingBy.get(c.id) ?? []) as any[])
      .filter((h) => (!h.access_starts_on || h.access_starts_on <= addDays(today, 21)) && (!h.access_ends_on || h.access_ends_on >= today))
      .map((h) => ({ h, comp: compById.get(h.competition_id) as any }))
      .filter((x) => x.comp?.meet_date && x.comp.meet_date >= today && x.comp.status !== "cancelled")
      .sort((a, b) => a.comp.meet_date.localeCompare(b.comp.meet_date))[0];

    // the program: the block running now ending soon with nothing after it
    const myBlocks = ((blocksBy.get(c.id) ?? []) as any[]).filter((b) => b.status !== "Archived");
    const current = myBlocks
      .filter((b) => b.start_date <= today && (b.end_date == null || b.end_date >= today))
      .sort((a, b) => Number(b.status === "Active") - Number(a.status === "Active") || String(b.start_date).localeCompare(String(a.start_date)))[0];
    const next = myBlocks.some((b) => b.start_date > today);
    const programEnd = current?.end_date && !next ? { blockName: current.name ?? null, endDate: current.end_date as string } : null;

    // a concern: red-flag pain, or an urgent check-in nobody has looked at
    const pain = painFlags.get(c.id);
    const urgent = ((checkinsBy.get(c.id) ?? []) as any[])
      .filter((k) => {
        // urgent, or high with a red flag the read named (a red flag alone is often only a note)
        const a = k.ai_analysis ?? {};
        const flags = Array.isArray(a.red_flags) && a.red_flags.length > 0;
        return a.urgency === "urgent" || (a.urgency === "high" && flags);
      })
      .sort((a, b) => String(b.submitted_at).localeCompare(String(a.submitted_at)))[0];
    const concern = pain
      ? { kind: "pain" as const, label: pain.label, at: pain.at, reasons: pain.reasons }
      : urgent
        ? {
            kind: "checkin" as const,
            label: "Weekly check-in",
            at: dateIn(urgent.submitted_at, tz),
            reasons: (Array.isArray(urgent.ai_analysis?.red_flags) ? urgent.ai_analysis.red_flags : [])
              .map((x: unknown) => String(x).trim().replace(/[.\s]+$/, ""))
              .filter(Boolean)
              .slice(0, 1)
              .map((x: string) => (x.length > 90 ? `${x.slice(0, 87).trimEnd()}…` : x)),
          }
        : null;

    // the last finished meeting's agreed next conversation
    const fu = ((followBy.get(c.id) ?? []) as any[])
      .map((s) => ({ s, f: s.analysis?.followUp }))
      .filter((x) => x.f && (x.f.level === "call" || x.f.level === "touch_base"))
      .sort((a, b) => String(b.s.scheduled_at ?? b.s.created_at).localeCompare(String(a.s.scheduled_at ?? a.s.created_at)))[0];

    const nut = service === "nutrition"
      ? ((nutritionBy.get(c.id) ?? []) as any[]).sort((a, b) => String(b.start_date ?? "").localeCompare(String(a.start_date ?? "")))[0]
      : null;
    const dueOn = nut ? (nut.next_due_date ?? nut.end_date ?? null) : null;

    facts.push({
      clientId: c.id,
      firstName: c.preferred_name || c.first_name || null,
      coachUserId: handlingOnlyClient ? (handling?.h.handler_user_id ?? null) : (coachUser.get(c.assigned_coach_id) ?? handling?.h.handler_user_id ?? null),
      today,
      service,
      includedCalls: null,
      joinedOn: dateIn(c.converted_to_client_at ?? c.created_at, tz),
      lastMeetingOn,
      meetingCount: done.length + happened.length,
      nextCallOn: upcoming[0] ? dateIn(upcoming[0].starts_at, tz) : null,
      nextCallBookedAt: upcoming[0]?.created_at ?? null,
      openMeetingOn: openMeeting ? dateIn(openMeeting.scheduled_at ?? openMeeting.created_at, tz) : null,
      meet: meetEvent
        ? { key: meetEvent.key, title: meetEvent.title, date: meetEvent.date!, competitionId: meetEvent.competitionId, weightClass: meetEvent.weightClass, lastAboutOn: lastAbout }
        : null,
      handling: handling ? { competitionId: handling.h.competition_id, meetTitle: handling.comp.name ?? "their meet", meetDate: handling.comp.meet_date, status: handling.h.status } : null,
      programEnd,
      concern,
      followUp: fu
        ? {
            sessionId: fu.s.id,
            on: dateIn(fu.s.scheduled_at ?? fu.s.created_at, tz),
            level: fu.f.level,
            when: typeof fu.f.when === "string" ? fu.f.when : null,
            why: typeof fu.f.why === "string" ? fu.f.why.slice(0, 160) : "",
          }
        : null,
      nutritionDue: dueOn ? { dueOn: String(dueOn).slice(0, 10) } : null,
    });
  }

  // Coaching Plus: what's left of their included calls (service role only: read for these few)
  for (const f of facts.filter((x) => x.service === "plus")) {
    const e = enrollBy.get(f.clientId);
    const pkg = e?.coaching_packages;
    if (!pkg?.call_booking_card_id) continue;
    await safe(async () => {
      const { data: u } = await sb.rpc("coaching_call_usage", { _client: f.clientId, _card: pkg.call_booking_card_id, _on: f.today });
      if (u) f.includedCalls = { left: Number((u as any).left ?? 0), periodEnd: (u as any).period_end ?? null, minutes: (u as any).call_minutes ?? pkg.call_minutes ?? null };
    }, undefined);
  }

  // 4. Decide, then write
  const plan = planSuggestions({ now, clients: facts, existing, forms });
  const written = { inserted: 0, updated: 0, expired: 0, booked: 0, cancelledPrebuilt: 0 };
  for (const s of plan.insert) {
    const { error } = await sb.from("meeting_suggestions").insert(rowOf(s));
    if (error) {
      // the same key opened by another run meanwhile: theirs stands
      if (!/meeting_suggestions_open_key|duplicate key/i.test(error.message)) console.warn("[meeting-suggestions] insert", error.message);
      continue;
    }
    written.inserted++;
  }
  for (const u of plan.update) {
    const p = u.patch;
    const patch: Record<string, unknown> = {
      coach_user_id: p.coachUserId,
      kind: p.kind,
      fingerprint: p.fingerprint,
      level: p.level,
      purpose: p.purpose,
      reasons: p.reasons,
      minutes: p.minutes,
      window_from: p.windowFrom,
      window_to: p.windowTo,
      timing: p.timing,
      form_id: p.formId,
      form_reason: p.formReason,
      priority: p.priority,
      ...(p.status === "open" ? { status: "open", snooze_until: null } : {}),
    };
    patch.evidence = [...p.evidence, ...(keptEvidence.get(u.id) ?? [])];
    const { error } = await sb.from("meeting_suggestions").update(patch).eq("id", u.id).in("status", ["open", "snoozed"]);
    if (!error) written.updated++;
  }
  for (const e of plan.expire) {
    const { error } = await sb.from("meeting_suggestions").update({ status: "expired", dismiss_reason: e.reason.slice(0, 300) }).eq("id", e.id).in("status", ["open", "snoozed"]);
    if (!error) written.expired++;
    if (e.sessionId && (await cancelIfUntouched(sb, e.sessionId))) written.cancelledPrebuilt++;
  }
  for (const b of plan.booked) {
    const { error } = await sb.from("meeting_suggestions").update({ status: "booked", decided_at: nowIso }).eq("id", b.id).in("status", ["open", "snoozed"]);
    if (!error) written.booked++;
    // the booked call has its own meeting (prepared when it was booked): an untouched pre-built one goes
    if (b.sessionId && (await cancelIfUntouched(sb, b.sessionId))) written.cancelledPrebuilt++;
  }

  // 5. Build ahead: at most three new, open suggestions, only with enough on file
  const prebuilt = await prebuildMeetings(sb, now).catch((e: any) => ({ error: String(e?.message ?? e) }));

  return { clients: facts.length, open: plan.suggestions.length, ...written, prebuilt };
}

function rowOf(s: Suggestion) {
  return {
    client_id: s.clientId,
    coach_user_id: s.coachUserId,
    kind: s.kind,
    dedupe_key: s.dedupeKey,
    fingerprint: s.fingerprint,
    level: s.level,
    purpose: s.purpose,
    reasons: s.reasons,
    evidence: s.evidence,
    minutes: s.minutes,
    window_from: s.windowFrom,
    window_to: s.windowTo,
    timing: s.timing,
    form_id: s.formId,
    form_reason: s.formReason,
    priority: s.priority,
    status: "open",
  };
}

/** A pre-built meeting nobody touched is cancelled with its suggestion; one the coach worked on stays theirs. */
export async function cancelIfUntouched(sb: Db, sessionId: string): Promise<boolean> {
  if (!CALLS_MEETINGS_RELEASED) return false;
  const { data: s } = await sb
    .from("coaching_sessions")
    .select("id, client_id, auto_prepared, status, pt_session_id, scheduled_at, coach_reviewed_at, deck_updated_at, coach_notes, live")
    .eq("id", sessionId)
    .maybeSingle();
  if (!s || !untouchedPrebuilt(s as any)) return false;
  const { count } = await sb.from("coaching_session_forms").select("id", { count: "exact", head: true }).eq("session_id", sessionId).neq("status", "cancelled");
  if ((count ?? 0) > 0) return false;
  const { data: done } = await sb
    .from("coaching_sessions")
    .update({ status: "cancelled" })
    .eq("id", sessionId)
    .eq("status", "ready")
    .is("coach_reviewed_at", null)
    .select("id");
  if (!done?.length) return false;
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId, clientId: (s as any).client_id, actor: "system", action: "suggestion_closed", detail: {} });
  return true;
}

/**
 * Up to three open suggestions a run get their meeting made ahead (the plan the
 * coach would get from Review), when the prep has enough on file to be worth
 * it. A suggestion with too little gets a note instead, so it isn't tried again.
 */
export async function prebuildMeetings(sb: Db, now: Date = new Date()) {
  if (!CALLS_MEETINGS_RELEASED) return { built: [], thin: [], skipped: "release_deferred" };
  const { data: rows, error } = await sb
    .from("meeting_suggestions")
    .select("id, client_id, coach_user_id, kind, level, purpose, minutes, evidence, priority, created_at, session_id")
    .eq("status", "open")
    .is("session_id", null)
    .gte("created_at", new Date(now.getTime() - DAY).toISOString())
    .order("priority", { ascending: false })
    .limit(20);
  if (error) throw new Error(error.message);
  const todo = ((rows ?? []) as any[]).filter((r) => !((r.evidence ?? []) as Evidence[]).some((e) => e?.source === "prebuild")).slice(0, PREBUILD_PER_RUN);
  const built: string[] = [];
  const thin: string[] = [];
  const { loadSessionContext, prepareFor, pickEvent, prepHash, logSessionEvent } = await import("./sessions.server");
  const { generalEvent } = await import("./events");
  const { preparedSessionRow } = await import("./sessions.ops.server");
  for (const r of todo) {
    try {
      const ctx = await loadSessionContext(sb, r.client_id, { includeTests: false });
      const ref = ((r.evidence ?? []) as Evidence[]).find((e) => e?.source === "event" && e.ref)?.ref ?? null;
      // the title is the shared screen's: neutral words, never the coach-only purpose (kept on the meeting below)
      const event = pickEvent(ctx, ref, null) ?? generalEvent(sharedMeetingTitle(r.kind, r.level));
      const format = r.level === "touch_base" ? "touch_base" : "call";
      const at = now.toISOString();
      const prepared = await prepareFor(sb, ctx, { event, minutes: format === "touch_base" ? Math.min(r.minutes ?? 10, 10) : (r.minutes ?? null), format, now: at });
      if (!prepIsSufficient(prepared.prep as any)) {
        const note: Evidence = { label: "Plan", value: "Not enough on file to build it ahead: Review makes one", source: "prebuild" };
        await sb.from("meeting_suggestions").update({ evidence: [...((r.evidence ?? []) as Evidence[]), note] }).eq("id", r.id).eq("status", "open");
        thin.push(r.id);
        continue;
      }
      const { data: row, error: insErr } = await sb
        .from("coaching_sessions")
        .insert(
          preparedSessionRow({
            clientId: r.client_id,
            coachUserId: r.coach_user_id ?? null,
            createdBy: r.coach_user_id ?? null,
            event,
            format,
            status: "ready",
            scheduledAt: null,
            ptSessionId: null,
            prepared,
            prepHash: prepHash(prepared.prep),
            now: at,
            writeUp: "none",
            purpose: r.purpose,
            suggestionId: r.id,
            autoPrepared: true,
            reviewed: false,
          }),
        )
        .select("id")
        .single();
      if (insErr) throw new Error(insErr.message);
      // claimed: only while the suggestion is still open and has no meeting (else this one goes)
      const { data: linked } = await sb.from("meeting_suggestions").update({ session_id: row.id }).eq("id", r.id).eq("status", "open").is("session_id", null).select("id");
      if (!linked?.length) {
        await sb.from("coaching_sessions").update({ status: "cancelled" }).eq("id", row.id);
        continue;
      }
      await logSessionEvent(sb, { sessionId: row.id, clientId: r.client_id, actor: "cleo", action: "suggestion_prepared", detail: { suggestion_id: r.id } });
      built.push(row.id);
    } catch (e) {
      console.warn("[meeting-suggestions] pre-build", r.id, e);
    }
  }
  return { built, thin };
}
