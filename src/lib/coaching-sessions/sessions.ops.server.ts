/**
 * Coaching sessions' operations (docs/COACHING_SESSIONS.md): the body of every
 * server function in sessions.functions.ts, which only authenticates the
 * caller and hands over. Kept apart so the production self-check
 * (`coaching-sessions-selfcheck`) drives exactly the code the app's buttons
 * call, on an internal test client only (`trusted`: its own guard has checked
 * the client is a staff member's own linked account).
 */
import { admin, assertReach, hasCleo } from "./sessions.server";
import { sharedMeetingTitle } from "./suggestions";
import { CALLS_MEETINGS_RELEASED, meetingProjection, requireMeetingRelease } from "./release";

export type Caller = { supabase: any; userId: string; trusted?: boolean; cleo?: boolean };

async function reachClient(c: Caller, clientId: string) {
  if (c.trusted) return;
  await assertReach(c.supabase, c.userId, clientId);
}

const cleoFor = async (c: Caller) => (c.cleo != null ? c.cleo : hasCleo(c.supabase, c.userId));

async function reachSession(c: Caller, sessionId: string) {
  const { supabase, userId } = c;
  const { data: s, error } = await supabase.from("coaching_sessions").select("*").eq("id", sessionId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!s) throw new Error("You can't see this session.");
  await reachClient(c, (s as any).client_id);
  return { session: s as any, supabase, userId, sb: await admin() };
}

const ROUTE_FOR: Record<string, string> = {
  training: "program_ai_edit",
  nutrition: "nutrition_plan_edit",
  cardio: "cardio_proposal",
  communication: "message",
};

export async function getSessionsHome(c: Caller, data: any) {
  const { supabase, userId } = c;
  const { loadSessionContext, prepareFor } = await import("./sessions.server");
  const { autoPrepare, upcomingMeetings } = await import("./meetings.server");
  const { appointmentState, SELF_BOOKED_VIA } = await import("./lifecycle");
  await reachClient(c, data.clientId);
  const sb = await admin();
  // every booked call has a plan: one that doesn't yet gets it now (the worker does the same within a minute)
  const calls = await upcomingMeetings(supabase, data.clientId);
  const { data: linked } = calls.length
    ? await sb.from("coaching_sessions").select("id, pt_session_id").in("pt_session_id", calls.map((x: any) => x.id))
    : { data: [] as any[] };
  const byPt = new Map(((linked ?? []) as any[]).map((r) => [r.pt_session_id, r.id]));
  // Coach POV only reads: a call without a plan shows as one (the worker prepares it within a minute).
  const povView = await (await import("@/lib/pov/coach-pov-request.server")).inCoachPovRequest();
  for (const call of povView ? [] : calls.filter((x: any) => !byPt.has(x.id)).slice(0, 2)) {
    try {
      const id = await autoPrepare(supabase, sb, call, { coachUserId: null, includeTests: !!c.trusted });
      if (id) byPt.set(call.id, id);
    } catch (e) {
      console.warn("[meetings] auto-prepare failed", e);
    }
  }
  const ctx = await loadSessionContext(supabase, data.clientId, c.trusted ? { includeTests: true } : {});
  const next = ctx.events.find((e) => e.daysOut == null || e.daysOut >= 0) ?? null;
  const { intervention, prep } = await prepareFor(supabase, ctx, { event: next });
  const [{ data: sessions }, { data: memories }, { data: openRecs }, { data: discussedGoals }] = await Promise.all([
    supabase
      .from("coaching_sessions")
      .select("id, event, format, status, scheduled_at, minutes, created_at, analysis_status, shared_at, write_up_status, pt_session_id, coach_reviewed_at, changes, agenda, auto_prepared, analysis")
      .eq("client_id", data.clientId)
      .order("created_at", { ascending: false })
      .limit(30),
    supabase.from("client_intelligence").select("*").eq("client_id", data.clientId).neq("status", "archived").order("updated_at", { ascending: false }).limit(120),
    supabase.from("coaching_session_recommendations").select("id, session_id, status, applied_at").eq("client_id", data.clientId).in("status", ["proposed", "approved", "edited", "clarify"]),
    sb.from("client_goals").select("id, title, source_id, source_speaker, source_quote, client_value, client_value_max, client_unit, client_unit_source, client_text, status").eq("client_id", data.clientId).eq("source_kind", "meeting").order("source_at", { ascending: false }).limit(120),
  ]);
  const ptById = new Map(calls.map((x: any) => [x.id, x]));
  const list = ((sessions ?? []) as any[]).map((s) => {
    const pt = s.pt_session_id ? ptById.get(s.pt_session_id) : null;
    const { agenda, analysis, ...rest } = s;
    const changedSinceReview = ((s.changes ?? []) as any[]).filter((x) => !s.coach_reviewed_at || x.at > s.coach_reviewed_at).length;
    const recs = ((openRecs ?? []) as any[]).filter((r) => r.session_id === s.id && !r.applied_at);
    return {
      ...rest,
      changes: undefined,
      objective: agenda?.objective ?? null,
      summary: typeof analysis?.summary === "string" ? analysis.summary : null,
      discussion: (Array.isArray(analysis?.items) ? analysis.items : []).filter((i: any) => ["goal", "objective", "agreement", "tentative"].includes(i?.kind) && typeof i.text === "string").map((i: any) => ({ text: i.text, kind: i.kind, speaker: i.speaker, basis: i.basis, quote: i.quote })),
      discussedGoals: ((discussedGoals ?? []) as any[]).filter((g) => g.source_id === s.id),
      changedSinceReview,
      openRecommendations: recs.length,
      appointment: pt
        ? {
            startsAt: pt.starts_at,
            endsAt: pt.ends_at,
            meetLink: pt.meet_link,
            location: pt.location,
            title: pt.title || pt.session_type,
            state: appointmentState({ status: pt.status, startsAt: pt.starts_at, clientConfirmedAt: pt.client_confirmed_at, confirmationRequestedAt: pt.confirmation_requested_at, bookedByClient: SELF_BOOKED_VIA.has(String(pt.booked_via ?? "")) }),
          }
        : null,
    };
  });
  return {
    today: ctx.today,
    firstName: ctx.firstName,
    events: ctx.events,
    nextEvent: next,
    intervention,
    missing: prep.missing,
    decisions: prep.decisions,
    sessions: list,
    commitments: ctx.commitments,
    intelligence: (memories ?? []) as any[],
    bookedCallOn: ctx.bookedCallOn,
    lastCallOn: ctx.lastCallOn,
    unit: ctx.extras.unit ?? "lb",
  };
}

/**
 * The row a prepared meeting starts as: prepareSession's, and a suggested
 * meeting's pre-built one (suggestions.server.ts), so a meeting Cleo builds
 * ahead is exactly the one the coach would have prepared.
 */
export function preparedSessionRow(x: {
  clientId: string;
  coachUserId: string | null;
  createdBy: string | null;
  event: any | null;
  format: "call" | "touch_base" | "retrospective";
  status: "ready" | "done";
  scheduledAt: string | null;
  ptSessionId: string | null;
  prepared: { prep: any; agenda: any };
  prepHash: string;
  now: string;
  coachNotes?: string | null;
  priorities?: string[];
  live?: Record<string, unknown>;
  writeUp: "queued" | "none";
  purpose?: string | null;
  suggestionId?: string | null;
  autoPrepared?: boolean;
  /** the coach looked at it when they made it (a pre-built one hasn't been looked at yet) */
  reviewed?: boolean;
}) {
  return {
    client_id: x.clientId,
    coach_user_id: x.coachUserId,
    pt_session_id: x.ptSessionId,
    competition_id: x.event?.competitionId ?? null,
    event: x.event ?? {},
    format: x.format,
    status: x.status,
    scheduled_at: x.scheduledAt,
    minutes: x.prepared.agenda.minutes,
    coach_notes: x.coachNotes ?? null,
    coach_priorities: x.priorities ?? [],
    prep: x.prepared.prep,
    agenda: x.prepared.agenda,
    prep_hash: x.prepHash,
    prep_refreshed_at: x.now,
    coach_reviewed_at: x.reviewed === false ? null : x.now,
    live: x.live ?? {},
    write_up_status: x.writeUp,
    ...(CALLS_MEETINGS_RELEASED ? {
      purpose: x.purpose?.trim() ? x.purpose.trim().slice(0, 200) : null,
      suggestion_id: x.suggestionId ?? null,
    } : {}),
    auto_prepared: !!x.autoPrepared,
    created_by: x.createdBy,
  };
}

/**
 * A suggestion the coach acted on: prepared (its meeting made or reused), from
 * the coach's own tap. The suggestion points at this meeting; any other one
 * built ahead for it (the hourly pre-build racing this tap, or the one a past
 * call's log stepped past) goes while nobody has touched it, so one
 * suggestion never leaves two meetings.
 */
async function markSuggestionPrepared(sb: any, suggestionId: string, sessionId: string, userId: string) {
  const { data: marked } = await sb
    .from("meeting_suggestions")
    .update({ status: "prepared", session_id: sessionId, decided_by: userId, decided_at: new Date().toISOString() })
    .eq("id", suggestionId)
    .in("status", ["open", "snoozed", "expired"])
    .select("id");
  if (!marked?.length) return;
  const { data: others } = await sb
    .from("coaching_sessions")
    .select("id")
    .eq("suggestion_id", suggestionId)
    .eq("auto_prepared", true)
    .neq("id", sessionId)
    .neq("status", "cancelled");
  if (!others?.length) return;
  const { cancelIfUntouched } = await import("./suggestions.server");
  for (const o of others as any[]) await cancelIfUntouched(sb, o.id);
}

export async function prepareSession(c: Caller, data: any) {
  if (data.suggestionId || data.purpose?.trim()) requireMeetingRelease();
  const { supabase, userId } = c;
  const { admin, loadSessionContext, prepareFor, pickEvent, logSessionEvent } = await import("./sessions.server");
  await reachClient(c, data.clientId);
  const sb = await admin();
  const retro = data.format === "retrospective";
  if (data.key) {
    const { data: same } = await sb
      .from("coaching_sessions")
      .select("id")
      .eq("client_id", data.clientId)
      .eq("created_by", userId)
      .gte("created_at", new Date(Date.now() - 10 * 60_000).toISOString())
      .contains("live", { key: data.key })
      .limit(1);
    if (same?.length) return { id: same[0].id as string, existing: true };
  }
  // the suggestion it comes from: this client's own, and its pre-built meeting reused (never a second one)
  let suggestion: { id: string; session_id: string | null; kind?: string | null; level?: string | null; purpose?: string | null } | null = null;
  if (data.suggestionId) {
    const { data: s } = await sb.from("meeting_suggestions").select("id, client_id, session_id, status, kind, level, purpose").eq("id", data.suggestionId).maybeSingle();
    if (!s || (s as any).client_id !== data.clientId) throw new Error("That suggestion isn't this client's.");
    suggestion = s as any;
    if (!retro && (s as any).session_id) {
      const { data: pre } = await sb.from("coaching_sessions").select("id, status, write_up_status").eq("id", (s as any).session_id).maybeSingle();
      if (pre && (pre as any).status !== "cancelled") {
        await markSuggestionPrepared(sb, (s as any).id, (pre as any).id, userId);
        // built ahead without a model; Cleo's brief is asked for only now the coach has taken it on
        if ((pre as any).status === "ready" && (pre as any).write_up_status === "none" && (await cleoFor(c)))
          await sb.from("coaching_sessions").update({ write_up_status: "queued", attempts: 0 }).eq("id", (pre as any).id).eq("write_up_status", "none");
        return { id: (pre as any).id as string, existing: true };
      }
    }
  }
  let topics: string | null = null;
  let booking: any = null;
  if (data.ptSessionId) {
    // only this client's own booking, read with the coach's login (RLS), can be linked
    const { data: b } = await supabase.from("pt_sessions").select("id, client_id, starts_at, status, session_type").eq("id", data.ptSessionId).maybeSingle();
    if (!b || (b as any).client_id !== data.clientId) throw new Error("That booking isn't this client's.");
    booking = b;
    const { data: t } = await supabase.from("coaching_call_topics").select("topics").eq("pt_session_id", data.ptSessionId).maybeSingle();
    topics = (t as any)?.topics ?? null;
  }
  const now = new Date().toISOString();
  // a past meeting: when it happened (said, else its booking's time), never in the future
  const at: string | null = data.scheduledAt ?? (retro ? booking?.starts_at ?? null : null);
  if (retro && at && Date.parse(at) > Date.now() + 60 * 60_000) throw new Error("A past meeting can't be in the future.");
  const live: Record<string, unknown> = {
    ...(data.key ? { key: data.key } : {}),
    ...(data.method ? { method: data.method } : {}),
  };
  if (retro && booking) {
    // a past booking that already has its meeting (prepared when it was booked): that one is
    // marked done with what the coach adds, never a second meeting for the same call
    const { data: rows } = await sb
      .from("coaching_sessions")
      .select("*")
      .eq("pt_session_id", booking.id)
      .neq("status", "cancelled")
      .order("created_at", { ascending: false })
      .limit(1);
    const row = (rows ?? [])[0] as any;
    if (row) {
      const { writeFresh } = await import("./fresh-write.server");
      await writeFresh(
        sb,
        row.id,
        (r) => {
          const patch: Record<string, unknown> = {};
          if (r.status !== "done") patch.status = "done";
          if (!r.scheduled_at && at) patch.scheduled_at = at;
          if (data.minutes && data.minutes !== r.minutes) patch.minutes = data.minutes;
          if (data.coachNotes?.trim() && !r.coach_notes) patch.coach_notes = data.coachNotes;
          if (data.purpose?.trim() && !r.purpose) patch.purpose = String(data.purpose).trim().slice(0, 200);
          if (data.suggestionId && !r.suggestion_id) patch.suggestion_id = data.suggestionId;
          const was = r.live ?? {};
          const nextLive = { ...was, ...(data.method && !was.method ? { method: data.method } : {}) };
          if (r.status === "live" && !was.ended_at) nextLive.ended_at = now;
          if (JSON.stringify(nextLive) !== JSON.stringify(was)) patch.live = nextLive;
          return patch;
        },
        { first: row },
      );
      await logSessionEvent(sb, {
        sessionId: row.id,
        clientId: data.clientId,
        actorId: userId,
        actor: "coach",
        action: "added_after",
        detail: { format: "retrospective", pt_session_id: booking.id, existing: true },
      });
      if (suggestion) await markSuggestionPrepared(sb, suggestion.id, row.id, userId);
      return { id: row.id as string, existing: true };
    }
  }
  const ctx = await loadSessionContext(supabase, data.clientId, c.trusted ? { includeTests: true } : {});
  // a suggestion's purpose is the coach's (a follow-up's carries Cleo's private read): passed on as the
  // title (Cleo's card), the shared screen gets the suggestion's neutral words instead
  const sameWords = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && a.trim().toLowerCase() === b.trim().toLowerCase();
  const customTitle = suggestion && sameWords(data.customTitle, suggestion.purpose) ? sharedMeetingTitle(suggestion.kind, suggestion.level) : data.customTitle;
  const event = pickEvent(ctx, data.eventKey, customTitle);
  const prepared = await prepareFor(supabase, ctx, {
    event,
    coachNotes: data.coachNotes,
    priorities: data.priorities,
    minutes: data.format === "touch_base" ? Math.min(data.minutes ?? 10, 10) : data.minutes,
    topics,
    format: data.format,
    now,
    ...(retro && at ? { before: at.slice(0, 10) } : {}),
  });
  const { prepHash } = await import("./sessions.server");
  const { data: row, error } = await sb
    .from("coaching_sessions")
    .insert(
      preparedSessionRow({
        clientId: data.clientId,
        coachUserId: userId,
        createdBy: userId,
        event,
        format: data.format,
        status: retro ? "done" : "ready",
        scheduledAt: at,
        ptSessionId: data.ptSessionId ?? null,
        prepared,
        prepHash: prepHash(prepared.prep),
        now,
        coachNotes: data.coachNotes ?? null,
        priorities: data.priorities,
        live,
        writeUp: !retro && (await cleoFor(c)) ? "queued" : "none",
        purpose: data.purpose ?? null,
        suggestionId: suggestion?.id ?? null,
      }),
    )
    .select("id")
    .single();
  if (error) {
    if (/coaching_sessions_one_per_booking/.test(error.message)) throw new Error("That call already has a session.");
    throw new Error(error.message);
  }
  await logSessionEvent(sb, {
    sessionId: row.id,
    clientId: data.clientId,
    actorId: userId,
    actor: "coach",
    action: retro ? "added_after" : "prepared",
    detail: { event: event?.key ?? null, format: data.format, ...(suggestion ? { suggestion_id: suggestion.id } : {}) },
  });
  if (suggestion) await markSuggestionPrepared(sb, suggestion.id, row.id, userId);
  return { id: row.id as string, existing: false };
}

export async function getSession(c: Caller, data: any) {
  const { session, supabase, sb, userId } = await reachSession(c, data.sessionId);
  const { syncQuestionnaire, logSessionEvent, loadSessionContext, questionsFor } = await import("./sessions.server");
  const { refreshMeeting, appointmentFor } = await import("./meetings.server");
  const { meetingReadiness } = await import("./lifecycle");
  const { normalizeAgenda } = await import("./prepare");
  let s = session;
  const cleo = await cleoFor(c);
  let questions: Awaited<ReturnType<typeof questionsFor>> | null = null;
  const freshlyCreated = s.live?.draft_request && !s.coach_reviewed_at && !s.form_updates_at;
  if (data.refresh && !freshlyCreated && (s.status === "ready" || s.status === "preparing")) {
    const r = await refreshMeeting(supabase, sb, s, { includeTests: !!c.trusted });
    s = r.session;
    if (!s.questionnaire?.sent_at) {
      const ctx = await loadSessionContext(supabase, s.client_id, c.trusted ? { includeTests: true } : {});
      questions = await questionsFor(ctx, s.event?.title ? s.event : null, false);
    }
  } else {
    // their pre-call answers, once sent, become part of the prep (a done meeting keeps them for the record)
    const answered = await syncQuestionnaire(sb, s);
    if (answered) {
      const { data: u } = await sb.from("coaching_sessions").update({ questionnaire: answered, questionnaire_submission_id: (answered as any).submission_id }).eq("id", s.id).select("*").single();
      s = u ?? s;
      await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actor: "athlete", action: "questions_answered", detail: { submission_id: (answered as any).submission_id } });
    }
  }
  // what's new since the coach last looked (then this look counts)
  const reviewedBefore: string | null = s.coach_reviewed_at ?? null;
  if (data.review) {
    await sb.from("coaching_sessions").update({ coach_reviewed_at: new Date().toISOString() }).eq("id", s.id);
  }
  const done = s.status === "done";
  const meetingAt: string = s.scheduled_at ?? s.created_at;
  // compared in PostgREST's or(): a plain UTC instant (never "+00:00", which a query string reads as a space)
  const meetingAtUtc = Number.isNaN(Date.parse(meetingAt)) ? new Date(0).toISOString() : new Date(meetingAt).toISOString();
  const [{ data: commitments }, { data: recs }, { data: client }, { data: intel }, { data: audio }, appointment, forms, later, followUp] = await Promise.all([
    supabase.from("coaching_session_commitments").select("*").eq("client_id", s.client_id).or(`and(status.eq.open,confirmed.eq.true),session_id.eq.${s.id}`).order("created_at"),
    supabase.from("coaching_session_recommendations").select("*").eq("session_id", s.id).order("created_at"),
    supabase.from("clients").select("first_name, preferred_name, full_name, user_id, preferred_weight_unit").eq("id", s.client_id).maybeSingle(),
    supabase.from("client_intelligence").select("*").eq("client_id", s.client_id).neq("status", "archived").order("updated_at", { ascending: false }).limit(120),
    supabase.from("coaching_session_audio").select("id, seq, status, offset_ms, duration_ms, transcript, model, error, created_at").eq("session_id", s.id).order("seq"),
    appointmentFor(sb, s.pt_session_id ?? null),
    // the forms linked to it (what was asked; answers that came in after the plan was made); null when they couldn't be read
    sessionFormsFor(sb, s),
    // after the meeting: the one that comes next, and the follow-up the sweep made from this one's analysis
    CALLS_MEETINGS_RELEASED && done && s.analysis?.followUp
      ? supabase
          .from("coaching_sessions")
          .select("id, status, scheduled_at, created_at, pt_session_id, auto_prepared, suggestion_id, coach_reviewed_at")
          .eq("client_id", s.client_id)
          .neq("id", s.id)
          .neq("status", "cancelled")
          .or(`scheduled_at.gt.${meetingAtUtc},and(scheduled_at.is.null,created_at.gt.${meetingAtUtc})`)
          .order("created_at", { ascending: false })
          .limit(10)
          .then((r: any) => (r.error ? [] : ((r.data ?? []) as any[])), () => [] as any[])
      : Promise.resolve([] as any[]),
    CALLS_MEETINGS_RELEASED && done && s.analysis?.followUp
      ? sb
          .from("meeting_suggestions")
          .select("id, status, session_id, form_id")
          .eq("dedupe_key", `${s.client_id}:followup:${s.id}`.slice(0, 200))
          .in("status", ["open", "snoozed", "prepared", "booked"])
          .order("created_at", { ascending: false })
          .limit(1)
          .then((r: any) => ((r.data ?? [])[0] as any) ?? null, () => null)
      : Promise.resolve(null),
  ]);
  const agenda = normalizeAgenda(s.agenda);
  const { deckSummaryOf, laterMeetingOf, meetingAccess, nextConversation } = await import("./connect");
  const { normalizeDeck, deckOf } = await import("./deck");
  const firstName: string | null = (client as any)?.preferred_name || (client as any)?.first_name || null;
  // the presentation in a few numbers: the one on file, else the one the plan makes now (with its forms)
  const storedDeck = normalizeDeck(s.deck);
  const deck = deckSummaryOf(
    storedDeck ?? deckOf({ ...s, agenda: agenda ?? s.agenda }, { firstName, forms, now: s.updated_at ?? s.created_at }),
    !!storedDeck,
  );
  const access = meetingAccess(appointment);
  const newSince = (at: string | undefined) => !!at && !!reviewedBefore && at > reviewedBefore;
  const changesSinceReview = ((s.changes ?? []) as any[]).filter((x) => newSince(x.at));
  const q = s.questionnaire;
  const readiness = meetingReadiness({
    state: appointment?.state ?? null,
    planReady: !!agenda,
    briefStatus: s.write_up_status,
    coachReviewed: !!reviewedBefore,
    changesSinceReview: changesSinceReview.length,
    questions: q?.submitted_at ? "answered" : q?.sent_at ? "sent" : questions && questions.useful ? "not_sent" : "not_needed",
    clarify: (agenda?.clarify ?? []).filter((x) => (x.status ?? "open") === "open").length,
    access: access?.joinUrl
      ? { kind: "video", label: "Video link" }
      : access?.method === "phone"
        ? { kind: "place", label: "Phone call" }
        : appointment?.location && !/^(video|phone) call/i.test(appointment.location)
          ? { kind: "place", label: appointment.location.split(",")[0] ?? null }
          : { kind: s.format === "retrospective" ? "place" : "none", label: null },
    format: s.format,
  });
  return {
    session: { ...s, agenda: agenda ?? s.agenda },
    firstName,
    clientName: (client as any)?.full_name ?? null,
    hasApp: !!(client as any)?.user_id,
    unit: ((client as any)?.preferred_weight_unit === "kg" ? "kg" : "lb") as "kg" | "lb",
    cleo,
    questions,
    reviewedBefore,
    changesSinceReview,
    appointment,
    readiness,
    audio: (audio ?? []) as any[],
    commitments: (commitments ?? []) as any[],
    recommendations: (recs ?? []) as any[],
    intelligence: ((intel ?? []) as any[]).filter((i) => i.source_session_id === s.id),
    memories: (intel ?? []) as any[],
    // how they meet (Join · Call · Copy), from the booking
    access,
    // the forms linked to it (null: they couldn't be read just now)
    forms,
    // the presentation in a few numbers (the editor and the shared screen read the deck itself)
    deck,
    // after: the next conversation the analysis agreed on, and where it stands
    nextConversation: done
      ? nextConversation({
          followUp: s.analysis?.followUp ?? null,
          meetingOn: meetingAt ? String(meetingAt).slice(0, 10) : null,
          later: laterMeetingOf(later as any[]),
          suggestion: followUp
            ? {
                id: followUp.id,
                status: followUp.status,
                sessionId: followUp.session_id ?? null,
                at: ((later as any[]).find((r) => r.id === followUp.session_id)?.scheduled_at as string | undefined) ?? null,
                formId: followUp.form_id ?? null,
              }
            : null,
        })
      : null,
  };
}

/**
 * The meeting's linked forms as its screens read them (forms.ops.server.ts
 * syncMeetingForms: each link's own answer, the stored rows settled), or null
 * when they couldn't be read: the meeting never fails for its forms.
 */
async function sessionFormsFor(sb: any, s: any) {
  if (!CALLS_MEETINGS_RELEASED) return null;
  try {
    const [{ syncMeetingForms }, { sessionFormsOf }] = await Promise.all([import("./forms.ops.server"), import("./connect")]);
    const { links } = await syncMeetingForms(sb, s);
    return sessionFormsOf(links);
  } catch (e) {
    console.warn("[meetings] forms", s.id, e);
    return null;
  }
}

export async function getMeetingQuestions(c: Caller, data: { sessionId: string }) {
  const { session, supabase } = await reachSession(c, data.sessionId);
  if (session.questionnaire?.sent_at || !["ready", "preparing"].includes(session.status)) return null;
  const { loadSessionContext, questionsFor } = await import("./sessions.server");
  const ctx = await loadSessionContext(supabase, session.client_id);
  return questionsFor(ctx, session.event?.title ? session.event : null, false);
}

export async function updateSession(c: Caller, data: any) {
  const { session, sb, userId } = await reachSession(c, data.sessionId);
  const { writeFresh } = await import("./fresh-write.server");
  let before = session.status as string;
  // worked out from the row as it is when written, so a tap never undoes another (or a refresh)
  const res = await writeFresh(
    sb,
    session.id,
    async (row) => {
      before = row.status;
      const patch: Record<string, unknown> = {};
      if (data.coachNotes !== undefined) patch.coach_notes = data.coachNotes;
      if (data.priorities) patch.coach_priorities = data.priorities;
      if (data.minutes) patch.minutes = data.minutes;
      const was = row.live ?? {};
      let live = was;
      if (data.live) live = { ...live, ...data.live };
      // the meeting's clock: when it went live (kept if it's restarted), when it ended
      if (data.status === "live" && !live.started_at) live = { ...live, started_at: new Date().toISOString() };
      if (data.status === "done" && row.status === "live") live = { ...live, ended_at: new Date().toISOString() };
      if (live !== was) patch.live = live;
      if (data.status) patch.status = data.status;
      if (data.gamePlan) patch.game_plan = data.gamePlan;
      if (data.outcome) patch.outcome = { ...(row.outcome ?? {}), ...data.outcome };
      if (data.agendaOps?.length) {
        const { applyAgendaOp } = await import("./prepare");
        const now = new Date().toISOString();
        let agenda: any = row.agenda;
        for (const op of data.agendaOps) agenda = applyAgendaOp(agenda, op, now);
        patch.agenda = agenda;
      }
      return patch;
    },
    { first: session },
  );
  if (res?.wrote && data.status && data.status !== before) {
    const { logSessionEvent } = await import("./sessions.server");
    await logSessionEvent(sb, { sessionId: session.id, clientId: session.client_id, actorId: userId, actor: "coach", action: `status_${data.status}` });
  }
  return { ok: true };
}

export async function commitment(c: Caller, data: any) {
  const { session, sb } = await reachSession(c, data.sessionId);
  if (!data.id) {
    if (!data.owner || !data.text) throw new Error("Say who and what");
    const { data: row, error } = await sb
      .from("coaching_session_commitments")
      .insert({ client_id: session.client_id, session_id: session.id, owner: data.owner, text: data.text, due_on: data.dueOn ?? null })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { id: row.id as string };
  }
  const patch: Record<string, unknown> = {};
  if (data.text) patch.text = data.text;
  if (data.owner) patch.owner = data.owner;
  if (data.dueOn !== undefined) patch.due_on = data.dueOn;
  if (data.confirmed !== undefined) patch.confirmed = data.confirmed;
  if (data.status) {
    patch.status = data.status;
    patch.closed_at = data.status === "open" ? null : new Date().toISOString();
  }
  const { error } = await sb.from("coaching_session_commitments").update(patch).eq("id", data.id).eq("client_id", session.client_id);
  if (error) throw new Error(error.message);
  return { id: data.id };
}

export async function sendSessionSummary(c: Caller, data: any) {
  const { session, sb, userId } = await reachSession(c, data.sessionId);
  if (session.shared_message_id) return { messageId: session.shared_message_id as string, already: true };
  const { data: client } = await sb.from("clients").select("user_id").eq("id", session.client_id).maybeSingle();
  if (!(client as any)?.user_id) throw new Error("They don't have the app yet: copy the summary instead.");
  // claim first, so a second tap never sends twice
  const { data: claimed } = await sb
    .from("coaching_sessions")
    .update({ shared_at: new Date().toISOString() })
    .eq("id", session.id)
    .is("shared_at", null)
    .select("id");
  if (!claimed?.length) return { messageId: null, already: true };
  const { data: msg, error } = await sb
    .from("messages")
    .insert({
      client_id: session.client_id,
      sender_id: userId,
      sender_role: "admin",
      body: data.text,
      message_type: "Coaching",
      is_automated: false,
      read_by_admin_at: new Date().toISOString(),
      attachments: [{ kind: "coaching_session_summary", session_id: session.id }],
    })
    .select("id")
    .single();
  if (error) {
    await sb.from("coaching_sessions").update({ shared_at: null }).eq("id", session.id);
    throw new Error(error.message);
  }
  await sb.from("coaching_sessions").update({ shared_message_id: msg.id }).eq("id", session.id);
  try {
    const { pushNewMessage } = await import("@/lib/push/message-push.server");
    await pushNewMessage(sb, { id: msg.id, client_id: session.client_id, sender_id: userId, sender_role: "admin", is_internal_note: false, body: data.text, attachments: [] } as any);
  } catch (e) {
    console.warn("[sessions] game plan push failed", e);
  }
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: session.id, clientId: session.client_id, actorId: userId, actor: "coach", action: "summary_sent", detail: { message_id: msg.id } });
  return { messageId: msg.id as string, already: false };
}

export async function getPresentation(c: Caller, data: any) {
  const { session, supabase, sb } = await reachSession(c, data.sessionId);
  const { athleteView, SECTION_PROMPTS } = await import("./presentation");
  const { normalizeAgenda } = await import("./prepare");
  const plan = normalizeAgenda(session.agenda);
  const [{ data: client }, slides] = await Promise.all([
    supabase.from("clients").select("first_name, preferred_name").eq("id", session.client_id).maybeSingle(),
    // the coach's presentation when there's one on file: only what its slides show (athleteDeck), never the deck
    import("./deck.ops.server").then((m) => m.presentationSlides(supabase, sb, session)),
  ]);
  const e = session.event ?? {};
  return {
    slides,
    firstName: (client as any)?.preferred_name || (client as any)?.first_name || null,
    event: e.title
      ? { title: String(e.title), date: e.date ?? null, daysOut: e.daysOut ?? null, phase: e.phase ?? null, kind: e.kind ?? "general" }
      : null,
    minutes: session.minutes ?? null,
    // the objective only when it isn't the coach's private priority
    objective: plan && !plan.objectivePrivate ? plan.objective : null,
    sections: athleteView(session.agenda).map((s) => ({ ...s, prompt: SECTION_PROMPTS[s.key] })),
    agreed: ((session.live?.decisions ?? []) as string[]).slice(0, 12),
  };
}

/**
 * The shared screen's pictures, from the athlete's own records only (their
 * workouts, weigh-ins, all-time records and the meet's date), read with the
 * caller's own login. Each part is best effort: one that can't be read is
 * left out, never guessed.
 */
export async function getPresentationVisuals(c: Caller, data: any) {
  const { session, supabase } = await reachSession(c, data.sessionId);
  const { weekBuckets, classLimit } = await import("./visuals");
  const { todayIn } = await import("./sessions.server");
  const clientId = session.client_id as string;
  const { data: client } = await supabase
    .from("clients")
    .select("user_id, timezone, preferred_weight_unit")
    .eq("id", clientId)
    .maybeSingle();
  const today = todayIn((client as any)?.timezone);
  const unit: "kg" | "lb" = (client as any)?.preferred_weight_unit === "kg" ? "kg" : "lb";
  const userId = (client as any)?.user_id ?? null;
  const LB = 2.20462;
  const inUnit = (kg: number) => Math.round((unit === "lb" ? kg * LB : kg) * 10) / 10;
  const toKg = (v: number, u: string | null) => (u === "kg" ? v : v / LB);
  const addDays = (iso: string, n: number) => {
    const d = new Date(`${iso}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const safe = async <T,>(fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch {
      return fallback;
    }
  };
  const from28 = addDays(today, -27);
  const from42 = addDays(today, -41);
  const [dated, canonical, legacy, recent] = await Promise.all([
    safe(async () => {
      const { loadDatedWorkouts } = await import("@/lib/cleo-schedule.server");
      return (await loadDatedWorkouts(supabase, { clientIds: [clientId], from: from28, to: today })) as any[];
    }, null as any[] | null),
    userId
      ? safe(async () => {
          const { data: rows, error } = await supabase
            .from("progress_bodyweight")
            .select("id, logged_date, weight_value, weight_unit, note")
            .eq("user_id", userId)
            .gte("logged_date", from42)
            .order("logged_date");
          if (error) throw new Error(error.message);
          return (rows ?? []) as any[];
        }, [] as any[])
      : Promise.resolve([] as any[]),
    safe(async () => {
      const { data: rows, error } = await supabase
        .from("progress_metrics")
        .select("id, entry_date, bodyweight, bodyweight_unit, notes")
        .eq("client_id", clientId)
        .not("bodyweight", "is", null)
        .gte("entry_date", from42)
        .order("entry_date");
      if (error) throw new Error(error.message);
      return (rows ?? []) as any[];
    }, [] as any[]),
    safe(async () => {
      const { data: r, error } = await supabase.rpc("client_recent_records", { _client_id: clientId, _since: `${from28}T00:00:00Z` });
      if (error) throw new Error(error.message);
      const { prepRecords } = await import("@/lib/coaching-packages/call-prep.server");
      return await prepRecords(r);
    }, null as any),
  ]);

  const mine = (dated ?? []).filter((w) => w.clientId === clientId && w.visible);
  const training = dated ? weekBuckets(mine.map((w) => ({ date: w.date, done: !!w.done, optional: !!w.optional })), today) : null;

  const { mergeBodyweightSeries } = await import("@/lib/bodyweight");
  const points = mergeBodyweightSeries(canonical as any, legacy as any)
    .filter((p) => Number.isFinite(p.value) && p.value > 0 && p.date >= from42 && p.date <= today)
    .map((p) => ({ date: p.date, value: inUnit(toKg(p.value, p.unit as string)) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const e = session.event ?? {};
  const limitKg = classLimit(e.weightClass ?? null);
  const bodyweight = points.length
    ? { points, limit: limitKg != null ? inUnit(limitKg) : null, classLabel: e.weightClass ? `${String(e.weightClass).replace(/\s*kg$/i, "")} kg class` : null }
    : null;

  const records = ((recent?.top ?? []) as any[]).map((r) => ({
    exercise: String(r.exercise),
    load: Math.round((unit === "lb" ? r.loadKg * LB : r.loadKg) * 2) / 2,
    reps: Number(r.reps),
    date: String(r.date),
  }));

  return {
    unit,
    training,
    bodyweight,
    records,
    countdown: e.title && e.daysOut != null && e.daysOut >= 0 ? { daysOut: Number(e.daysOut), date: e.date ?? null, title: String(e.title) } : null,
  };
}

export async function sendSessionQuestions(c: Caller, data: any) {
  const { session: s, supabase, sb, userId } = await reachSession(c, data.sessionId);
  const sentAt = s.questionnaire?.sent_at;
  if (sentAt && Date.now() - Date.parse(sentAt) < 10 * 60_000) return { already: true, keys: (s.questionnaire.keys ?? []) as string[] };
  const { data: client } = await sb.from("clients").select("user_id").eq("id", s.client_id).maybeSingle();
  if (!(client as any)?.user_id) throw new Error("They don't have the app yet, so there's nowhere to send the questions.");
  const { loadSessionContext, questionsFor, logSessionEvent } = await import("./sessions.server");
  const { PRE_CALL_FORM_ID } = await import("./questionnaire");
  const ctx = await loadSessionContext(supabase, s.client_id, c.trusted ? { includeTests: true } : {});
  let topicsKnown = false;
  if (s.pt_session_id) {
    const { data: t } = await sb.from("coaching_call_topics").select("topics").eq("pt_session_id", s.pt_session_id).maybeSingle();
    topicsKnown = !!(t as any)?.topics?.trim();
  }
  const q = await questionsFor(ctx, s.event?.title ? s.event : null, topicsKnown);
  if (!q.keys.length) throw new Error("Nothing is missing: there's nothing to ask before this call.");
  const { data: form } = await sb.from("nf_forms").select("id, title, active, archived").eq("id", PRE_CALL_FORM_ID).maybeSingle();
  if (!form || (form as any).archived) throw new Error("The “Before our call” form isn't in your library.");
  if (!(form as any).active) await sb.from("nf_forms").update({ active: true }).eq("id", PRE_CALL_FORM_ID);
  const now = new Date().toISOString();
  // claimed before anything goes: a second tap finds it sent and sends nothing
  const { writeFresh } = await import("./fresh-write.server");
  let before: any = null;
  const claim = await writeFresh(
    sb,
    s.id,
    (row) => {
      const at = row.questionnaire?.sent_at;
      if (at && Date.now() - Date.parse(at) < 10 * 60_000) return null;
      before = row.questionnaire ?? null;
      return { questionnaire: { ...(row.questionnaire ?? {}), sent_at: now, sending: true } };
    },
    { first: s },
  );
  if (!claim?.wrote) return { already: true, keys: ((claim?.row as any)?.questionnaire?.keys ?? []) as string[] };
  const giveBack = () =>
    sb.from("coaching_sessions").update({ questionnaire: before }).eq("id", s.id).eq("questionnaire->>sent_at", now);
  try {
    const { data: existing } = await sb.from("nf_assignments").select("settings").eq("form_id", PRE_CALL_FORM_ID).eq("client_id", s.client_id).maybeSingle();
    // this send's questions in this send's words (never an earlier send's wording)
    const settings = { ...(((existing as any)?.settings ?? {}) as Record<string, unknown>), ask_keys: q.keys, ask_labels: (q as any).labels ?? {}, session_id: s.id };
    const { error: aErr } = await sb
      .from("nf_assignments")
      .upsert({ form_id: PRE_CALL_FORM_ID, client_id: s.client_id, last_sent_by: userId, last_sent_at: now, settings }, { onConflict: "form_id,client_id" });
    if (aErr) throw new Error(aErr.message);
    const body = data.note?.trim() || `Before our call: a few quick questions so we can use our time well (about ${q.minutes} min).`;
    const { data: msg, error } = await sb
      .from("messages")
      .insert({
        client_id: s.client_id,
        sender_id: userId,
        sender_role: "admin",
        body,
        message_type: "Form",
        is_automated: false,
        read_by_admin_at: now,
        attachments: [
          {
            kind: "form_request",
            type: "link",
            url: `/portal/check-ins/${PRE_CALL_FORM_ID}`,
            form_id: PRE_CALL_FORM_ID,
            assignment_client_ids: [s.client_id],
            request_title: (form as any).title,
            request_note: data.note?.trim() || undefined,
          },
        ],
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    try {
      const { pushNewMessage } = await import("@/lib/push/message-push.server");
      await pushNewMessage(sb, { id: msg.id, client_id: s.client_id, sender_id: userId, sender_role: "admin", is_internal_note: false, body, attachments: [] } as any);
    } catch (e) {
      console.warn("[sessions] questions push failed", e);
    }
    await writeFresh(sb, s.id, () => ({ questionnaire: { sent_at: now, keys: q.keys, labels: (q as any).labels ?? {}, minutes: q.minutes, reasons: q.reasons, message_id: msg.id, answers: {} } }));
    // the meeting follows this form like any other it links (status from this send, reminders, new answers)
    try {
      const { ensurePreCallLink } = await import("./forms.ops.server");
      await ensurePreCallLink(sb, s, { sentAt: now, messageId: msg.id, sentBy: userId, note: data.note?.trim() || null, refresh: true });
    } catch (e) {
      console.warn("[sessions] pre-call link", e);
    }
    await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: userId, actor: "coach", action: "questions_sent", detail: { keys: q.keys, message_id: msg.id } });
    return { already: false, keys: q.keys as string[] };
  } catch (e) {
    await giveBack();
    throw e;
  }
}

export async function queueBrief(c: Caller, data: any) {
  const { session: s, supabase, sb, userId } = await reachSession(c, data.sessionId);
  const { hasCleo } = await import("./sessions.server");
  if (!(await cleoFor(c))) throw new Error("Cleo isn't switched on for your account.");
  if (s.write_up_status === "running" || s.write_up_status === "queued") return { queued: true };
  const p = { ...(s.progress ?? {}) };
  delete p.brief;
  await sb.from("coaching_sessions").update({ write_up_status: "queued", attempts: 0, progress: Object.keys(p).length ? p : null }).eq("id", s.id);
  return { queued: true };
}

export async function importTranscript(c: Caller, data: any) {
  const { session: s, supabase, sb, userId } = await reachSession(c, data.sessionId);
  const { hasCleo, logSessionEvent } = await import("./sessions.server");
  if (!(await cleoFor(c))) throw new Error("Cleo isn't switched on for your account.");
  if (data.source !== "notes" && !data.consent) throw new Error("Confirm they agreed to the call being recorded and used for their coaching.");
  if (s.analysis_status === "running") throw new Error("Cleo is already reading this meeting.");
  const path = `${s.client_id}/${s.id}.txt`;
  const { error: upErr } = await sb.storage
    .from("coaching-transcripts")
    .upload(path, new Blob([data.text], { type: "text/plain" }), { upsert: true, contentType: "text/plain" });
  if (upErr) throw new Error(upErr.message);
  const now = new Date();
  const retain = data.retainDays ? new Date(now.getTime() + data.retainDays * 86_400_000).toISOString().slice(0, 10) : null;
  const p = { ...(s.progress ?? {}) };
  delete p.analysis;
  const { error } = await sb
    .from("coaching_sessions")
    .update({
      transcript_path: path,
      transcript_source: data.source,
      transcript_consent_at: data.source === "notes" ? null : now.toISOString(),
      transcript_retain_until: retain,
      transcript_deleted_at: null,
      analysis_status: "queued",
      analysis_error: null,
      attempts: 0,
      progress: Object.keys(p).length ? p : null,
      status: s.status === "cancelled" ? s.status : "done",
    })
    .eq("id", s.id);
  if (error) throw new Error(error.message);
  await logSessionEvent(sb, {
    sessionId: s.id,
    clientId: s.client_id,
    actorId: userId,
    actor: "coach",
    action: "transcript_added",
    detail: { source: data.source, consent: data.source !== "notes", retain_until: retain, chars: data.text.length },
  });
  return { queued: true, retainUntil: retain };
}

export async function analyseNotes(c: Caller, data: any) {
  const { session: s, supabase, sb, userId } = await reachSession(c, data.sessionId);
  const { hasCleo } = await import("./sessions.server");
  if (!(await cleoFor(c))) throw new Error("Cleo isn't switched on for your account.");
  const words = [s.live?.notes ?? "", ...((s.live?.decisions ?? []) as string[])].join(" ").trim();
  if (!s.transcript_path && words.length < 40) throw new Error("Add a few lines of notes first.");
  if (s.analysis_status === "running") return { queued: true };
  const p = { ...(s.progress ?? {}) };
  delete p.analysis;
  await sb.from("coaching_sessions").update({ analysis_status: "queued", analysis_error: null, attempts: 0, progress: Object.keys(p).length ? p : null }).eq("id", s.id);
  return { queued: true };
}

export async function deleteTranscript(c: Caller, data: any) {
  const { session: s, sb, userId } = await reachSession(c, data.sessionId);
  if (s.transcript_path) {
    const { error } = await sb.storage.from("coaching-transcripts").remove([s.transcript_path]);
    if (error) throw new Error(error.message);
  }
  const { deleteRecordingAudio } = await import("./audio.server");
  await deleteRecordingAudio(sb, s.id).catch(() => 0);
  const patch: Record<string, unknown> = { transcript_path: null, transcript_deleted_at: new Date().toISOString() };
  // a reading still waiting or under way stops: there's nothing left to read (the worker drops what it found)
  if (s.analysis_status === "queued" || s.analysis_status === "running") {
    patch.analysis_status = "none";
    patch.analysis_error = null;
  }
  if (data.derived !== "none") {
    patch.analysis = null;
    patch.analysis_status = "none";
    patch.analysis_error = null;
    await Promise.all([
      sb.from("coaching_session_recommendations").delete().eq("session_id", s.id).in("status", data.derived === "all" ? ["proposed", "approved", "edited", "kept", "rejected", "deferred", "clarify"] : ["proposed"]),
      sb.from("client_intelligence").delete().eq("source_session_id", s.id).in("status", data.derived === "all" ? ["proposed", "confirmed", "archived"] : ["proposed"]),
      sb.from("coaching_session_commitments").delete().eq("session_id", s.id).eq("confirmed", false),
    ]);
  }
  await sb.from("coaching_sessions").update(patch).eq("id", s.id);
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: userId, actor: "coach", action: "transcript_deleted", detail: { derived: data.derived } });
  return { ok: true };
}

export async function decideRecommendation(c: Caller, data: any) {
  const { supabase, userId } = c;
  const { data: r, error } = await supabase.from("coaching_session_recommendations").select("*").eq("id", data.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!r) throw new Error("You can't see this recommendation.");
  const { assertReach, admin, logSessionEvent } = await import("./sessions.server");
  await reachClient(c, (r as any).client_id);
  const sb = await admin();
  const going = data.status === "approved" || data.status === "edited";
  const routed = going ? ROUTE_FOR[(r as any).area] ?? "manual" : null;
  const proposed = data.status === "edited" && data.proposed ? data.proposed : (r as any).proposed_text;
  const decided = data.status !== "proposed";
  const { error: uErr } = await sb
    .from("coaching_session_recommendations")
    .update({
      status: data.status,
      decision_note: data.note ?? null,
      proposed_text: proposed,
      routed_kind: routed,
      decided_by: decided ? userId : null,
      decided_at: decided ? new Date().toISOString() : null,
    })
    .eq("id", data.id);
  if (uErr) throw new Error(uErr.message);
  await logSessionEvent(sb, {
    sessionId: (r as any).session_id,
    clientId: (r as any).client_id,
    actorId: userId,
    actor: "coach",
    action: `recommendation_${data.status}`,
    // an edit keeps what Cleo proposed, so the record shows what the coach changed
    detail: { id: data.id, area: (r as any).area, routed, ...(data.status === "edited" ? { original: (r as any).proposed_text ?? null, approved: proposed } : {}) },
  });
  const ask = going
    ? [`From our call: ${(r as any).title}.`, proposed ? `Change: ${proposed}` : null, (r as any).reason ? `Why: ${(r as any).reason}` : null].filter(Boolean).join(" ")
    : null;
  return { routed, area: (r as any).area as string, ask };
}

export async function intelligence(c: Caller, data: any) {
  const { supabase, userId } = c;
  const { assertReach, admin } = await import("./sessions.server");
  await reachClient(c, data.clientId);
  const sb = await admin();
  const now = new Date().toISOString();
  const shape = () => {
    const p: Record<string, unknown> = {};
    if (data.text) p.text = data.text;
    if (data.kind) p.kind = data.kind;
    if (data.permanence) {
      p.permanence = data.permanence;
      p.expires_on = data.permanence === "temporary" ? data.expiresOn ?? new Date(Date.now() + 28 * 86_400_000).toISOString().slice(0, 10) : null;
    } else if (data.expiresOn !== undefined) p.expires_on = data.expiresOn;
    if (data.visibility) p.visibility = data.visibility;
    return p;
  };
  if (data.action === "add") {
    if (!data.text) throw new Error("Say what to remember");
    const { data: row, error } = await sb
      .from("client_intelligence")
      .insert({ client_id: data.clientId, kind: data.kind ?? "other", status: "confirmed", confirmed_by: userId, confirmed_at: now, source_session_id: data.sessionId ?? null, permanence: "lasting", ...shape() })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { id: row.id as string };
  }
  if (!data.id) throw new Error("Which one?");
  const scoped = (q: any) => q.eq("id", data.id).eq("client_id", data.clientId);
  if (data.action === "remove") {
    const { error } = await scoped(sb.from("client_intelligence").delete());
    if (error) throw new Error(error.message);
    return { id: data.id };
  }
  const patch: Record<string, unknown> =
    data.action === "confirm"
      ? { status: "confirmed", confirmed_by: userId, confirmed_at: now, ...shape() }
      : data.action === "archive"
        ? { status: "archived" }
        : data.action === "restore"
          ? { status: "confirmed", confirmed_by: userId, confirmed_at: now }
          : shape();
  const { error } = await scoped(sb.from("client_intelligence").update(patch));
  if (error) throw new Error(error.message);
  return { id: data.id };
}

/**
 * A recommendation the coach applied through its own editor (or by hand):
 * Applied is its own fact, never implied by Approve. Undo clears it.
 */
export async function markRecommendationApplied(c: Caller, data: { id: string; applied: boolean }) {
  const { supabase, userId } = c;
  const { data: r, error } = await supabase.from("coaching_session_recommendations").select("id, client_id, session_id, status").eq("id", data.id).maybeSingle();
  if (error) throw new Error(error.message);
  if (!r) throw new Error("You can't see this recommendation.");
  await reachClient(c, (r as any).client_id);
  if (data.applied && !["approved", "edited"].includes((r as any).status)) throw new Error("Approve it first.");
  const sb = await admin();
  const { error: uErr } = await sb
    .from("coaching_session_recommendations")
    .update(data.applied ? { applied_at: new Date().toISOString(), applied_by: userId } : { applied_at: null, applied_by: null })
    .eq("id", data.id);
  if (uErr) throw new Error(uErr.message);
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: (r as any).session_id, clientId: (r as any).client_id, actorId: userId, actor: "coach", action: data.applied ? "recommendation_applied" : "recommendation_unapplied", detail: { id: data.id } });
  return { ok: true };
}

const MEMORY_FIELDS = "id, client_id, kind, text, status, permanence, expires_on, visibility, auto_kept, event_key, event_title, event_date, review_reason, duplicate_of, conflicts_with, merged_count, confirmed_by, confirmed_at";

/**
 * Many memories at once (keep, let go, archive), returning exactly what they
 * were so one Undo puts every one back.
 */
export async function intelligenceBulk(c: Caller, data: { clientId: string; ids: string[]; action: "confirm" | "remove" | "archive" | "dismiss_conflict" }) {
  const { userId } = c;
  await reachClient(c, data.clientId);
  const sb = await admin();
  const { data: before, error } = await sb.from("client_intelligence").select("*").eq("client_id", data.clientId).in("id", data.ids);
  if (error) throw new Error(error.message);
  const rows = (before ?? []) as any[];
  if (!rows.length) return { snapshot: [] as any[] };
  const ids = rows.map((r) => r.id);
  const now = new Date().toISOString();
  if (data.action === "remove") {
    const { error: e } = await sb.from("client_intelligence").delete().eq("client_id", data.clientId).in("id", ids);
    if (e) throw new Error(e.message);
  } else {
    const patch =
      data.action === "confirm"
        ? { status: "confirmed", confirmed_by: userId, confirmed_at: now, review_reason: null, auto_kept: false }
        : data.action === "archive"
          ? { status: "archived" }
          : { conflicts_with: null, review_reason: null };
    const { error: e } = await sb.from("client_intelligence").update(patch).eq("client_id", data.clientId).in("id", ids);
    if (e) throw new Error(e.message);
  }
  return { snapshot: rows };
}

/** Undo for a bulk change: the rows exactly as they were (re-created when they were let go). */
export async function intelligenceRestore(c: Caller, data: { clientId: string; rows: any[] }) {
  await reachClient(c, data.clientId);
  const sb = await admin();
  const rows = (data.rows ?? []).filter((r) => r && r.client_id === data.clientId && typeof r.id === "string");
  if (!rows.length) return { ok: true };
  const allowed = MEMORY_FIELDS.split(", ").concat(["source_session_id", "source_quote", "created_at"]);
  // Undo puts back this client's memories only: an id that's another client's is never touched,
  // and a source meeting must be one of theirs
  const ids = rows.map((r) => r.id);
  const sessionIds = [...new Set(rows.map((r) => r.source_session_id).filter(Boolean))];
  const [{ data: taken }, { data: theirs }] = await Promise.all([
    sb.from("client_intelligence").select("id, client_id").in("id", ids),
    sessionIds.length
      ? sb.from("coaching_sessions").select("id").eq("client_id", data.clientId).in("id", sessionIds)
      : Promise.resolve({ data: [] as any[] }),
  ]);
  const elsewhere = new Set(((taken ?? []) as any[]).filter((t) => t.client_id !== data.clientId).map((t) => t.id));
  const okSessions = new Set(((theirs ?? []) as any[]).map((t) => t.id));
  const clean = rows
    .filter((r) => !elsewhere.has(r.id))
    .map((r) => ({
      ...Object.fromEntries(Object.entries(r).filter(([k]) => allowed.includes(k))),
      client_id: data.clientId,
      source_session_id: r.source_session_id && okSessions.has(r.source_session_id) ? r.source_session_id : null,
    }));
  if (!clean.length) return { ok: true };
  const { error } = await sb.from("client_intelligence").upsert(clean, { onConflict: "id" });
  if (error) throw new Error(error.message);
  return { ok: true };
}

/**
 * Open times to move a call to, from the coach's own availability for that
 * booking type (the booking engine's slots), for the client asking. Only
 * their own booked call; the coach still approves the time they pick.
 */
export async function rescheduleSlots(c: Caller, data: { ptSessionId: string }) {
  const { supabase } = c;
  // RLS: a client reads only their own sessions
  const { data: pt, error } = await supabase
    .from("pt_sessions")
    .select("id, client_id, booking_card_id, session_type, start_time, end_time, status, timezone")
    .eq("id", data.ptSessionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!pt || (pt as any).status !== "Scheduled") return { slots: [] as string[], timezone: null };
  const sb = await admin();
  const { data: own } = await sb.from("clients").select("user_id").eq("id", (pt as any).client_id).maybeSingle();
  if ((own as any)?.user_id !== c.userId) return { slots: [] as string[], timezone: null };
  if (!(pt as any).booking_card_id) return { slots: [] as string[], timezone: (pt as any).timezone ?? null };
  const [sh, sm] = String((pt as any).start_time).slice(0, 5).split(":").map(Number);
  const [eh, em] = String((pt as any).end_time).slice(0, 5).split(":").map(Number);
  const minutes = eh! * 60 + em! - (sh! * 60 + sm!);
  try {
    const { loadBookingTypeById, openSlots } = await import("@/lib/booking.server");
    const { withDuration } = await import("@/lib/booking-types");
    const loaded = await loadBookingTypeById(sb, (pt as any).booking_card_id);
    if (!loaded) return { slots: [] as string[], timezone: (pt as any).timezone ?? null };
    const type = withDuration(loaded as any, minutes > 0 ? minutes : undefined);
    const today = new Date().toISOString().slice(0, 10);
    const to = new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10);
    const slots = await openSlots(sb, type as any, today, to);
    const starts = (slots ?? []).map((x) => x.start).filter(Boolean).slice(0, 40);
    return { slots: starts as string[], timezone: (loaded as any).timezone ?? (pt as any).timezone ?? null };
  } catch (e) {
    console.warn("[meetings] reschedule slots", e);
    return { slots: [] as string[], timezone: (pt as any).timezone ?? null };
  }
}

/* ------------------------------------------------------------------ */
/* Recording a meeting (audio.server.ts, recording.ts)                 */

const AUDIO_BUCKET = "coaching-recordings";
const audioExt = (mime: string) => (/mp4|m4a|aac/i.test(mime) ? "m4a" : /ogg/i.test(mime) ? "ogg" : /wav/i.test(mime) ? "wav" : "webm");

/**
 * Start recording: only with everyone's consent, recorded with who's taking
 * part and how long the audio and words are kept. Nothing records before this.
 */
export async function recordingStart(c: Caller, data: { sessionId: string; mode: "room" | "call_tab"; participants: Array<{ role: "coach" | "client" | "other"; name: string | null }>; consent: boolean; retainDays: number }) {
  const { session: s, sb, userId } = await reachSession(c, data.sessionId);
  if (!data.consent) throw new Error("Confirm everyone in the meeting agreed to it being recorded.");
  if (s.recording?.status === "recording") return { ok: true, already: true, parts: Number(s.recording.parts_uploaded ?? 0) };
  const now = new Date().toISOString();
  const recording = {
    status: "recording",
    mode: data.mode,
    started_at: now,
    retain_days: data.retainDays,
    participants: data.participants.slice(0, 8),
    consent: { at: now, by: userId, method: "verbal", participants: data.participants.map((p) => p.name || p.role) },
    speakers: s.recording?.speakers ?? {},
    speaker_refs: s.recording?.speaker_refs ?? [],
    // a second recording of the same meeting continues the parts' numbering
    first_seq: Number(s.recording?.parts ?? 0),
  };
  await sb.from("coaching_sessions").update({ recording, status: s.status === "ready" ? "live" : s.status }).eq("id", s.id);
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: userId, actor: "coach", action: "recording_started", detail: { mode: data.mode, participants: recording.consent.participants, retain_days: data.retainDays } });
  return { ok: true, already: false, parts: recording.first_seq };
}

/** A signed link the recorder uploads one part (or a voice sample) to, after the caller was checked. */
export async function recordingUploadUrl(c: Caller, data: { sessionId: string; seq: number | null; mime: string; ref?: string | null }) {
  const { session: s, sb } = await reachSession(c, data.sessionId);
  if (!s.recording?.consent?.at) throw new Error("Start the recording with everyone's consent first.");
  const path = data.ref
    ? `${s.client_id}/${s.id}/ref-${data.ref.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 20)}.wav`
    : `${s.client_id}/${s.id}/${data.seq}.${audioExt(data.mime)}`;
  const { data: signed, error } = await sb.storage.from(AUDIO_BUCKET).createSignedUploadUrl(path, { upsert: true });
  if (error) throw new Error(error.message);
  return { path, token: signed.token as string, bucket: AUDIO_BUCKET };
}

/** A part is in the bucket: it's queued for its words. Idempotent per part. */
export async function recordingPartDone(c: Caller, data: { sessionId: string; seq: number; path: string; mime: string; bytes: number; offsetMs: number; durationMs: number }) {
  const { session: s, sb, userId } = await reachSession(c, data.sessionId);
  if (!data.path.startsWith(`${s.client_id}/${s.id}/`)) throw new Error("That file isn't this meeting's.");
  const folder = `${s.client_id}/${s.id}`;
  const { data: listed } = await sb.storage.from(AUDIO_BUCKET).list(folder, { search: data.path.split("/").pop() });
  if (!(listed ?? []).some((f: any) => f.name === data.path.split("/").pop())) throw new Error("The part didn't upload. It will try again.");
  const { error } = await sb.from("coaching_session_audio").upsert(
    {
      session_id: s.id,
      client_id: s.client_id,
      seq: data.seq,
      path: data.path,
      mime: data.mime.slice(0, 60),
      bytes: data.bytes,
      offset_ms: Math.max(0, Math.round(data.offsetMs)),
      duration_ms: Math.max(0, Math.round(data.durationMs)),
      status: "uploaded",
      attempts: 0,
      error: null,
      created_by: userId,
    },
    { onConflict: "session_id,seq" },
  );
  if (error) throw new Error(error.message);
  const { writeFresh } = await import("./fresh-write.server");
  await writeFresh(sb, s.id, (row) => {
    const rec = row.recording ?? {};
    const uploaded = Math.max(Number(rec.parts_uploaded ?? 0), data.seq + 1);
    return uploaded === Number(rec.parts_uploaded ?? 0) ? null : { recording: { ...rec, parts_uploaded: uploaded } };
  }, { first: s });
  return { ok: true };
}

/** The voice samples from the first part, so later parts keep the same speakers. */
export async function recordingSpeakerRefs(c: Caller, data: { sessionId: string; refs: Array<{ name: string; path: string }> }) {
  const { session: s, sb } = await reachSession(c, data.sessionId);
  const refs = data.refs.filter((r) => r.path.startsWith(`${s.client_id}/${s.id}/ref-`)).slice(0, 4);
  const { writeFresh } = await import("./fresh-write.server");
  // onto the recording as it is (it may have been stopped meanwhile: its status is never undone)
  await writeFresh(sb, s.id, (row) => (row.recording ? { recording: { ...row.recording, speaker_refs: refs } } : null), { first: s });
  return { ok: true };
}

/** Recording stopped: `parts` were made; once each is transcribed the transcript is assembled and read. */
export async function recordingFinish(c: Caller, data: { sessionId: string; parts: number; durationMs: number }) {
  const { session: s, sb, userId } = await reachSession(c, data.sessionId);
  const { writeFresh } = await import("./fresh-write.server");
  await writeFresh(sb, s.id, (row) => {
    const rec = row.recording ?? {};
    // already finished (a second Stop, or after a reload): the parts count only grows
    const done = rec.status === "processing" || rec.status === "ready";
    return {
      recording: {
        ...rec,
        status: rec.status === "ready" ? "ready" : "processing",
        parts: Math.max(Number(rec.parts ?? 0), data.parts),
        ...(done ? {} : { stopped_at: new Date().toISOString(), duration_ms: Math.round((Number(rec.duration_ms ?? 0) || 0) + data.durationMs) }),
      },
    };
  }, { first: s });
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: userId, actor: "coach", action: "recording_stopped", detail: { parts: data.parts, duration_ms: data.durationMs } });
  const { assembleIfComplete } = await import("./audio.server");
  await assembleIfComplete(sb, s.id).catch(() => false);
  return { ok: true };
}

/**
 * Who's who: the coach names the speakers. The transcript is written again
 * with their names, and Cleo reads it again when the speakers were unnamed
 * when it last read it.
 */
export async function recordingSpeakers(c: Caller, data: { sessionId: string; speakers: Record<string, { role: "coach" | "client" | "other"; name?: string | null }> }) {
  const { session: s, sb, userId } = await reachSession(c, data.sessionId);
  const { speakers: list, speakersConfirmed } = await import("./recording");
  const { data: parts } = await sb.from("coaching_session_audio").select("seq, offset_ms, duration_ms, status, transcript").eq("session_id", s.id).order("seq");
  const map = { ...(s.recording?.speakers ?? {}), ...data.speakers };
  const confirmed = speakersConfirmed(list((parts ?? []) as any[], map));
  const wasConfirmed = s.recording?.speakers_confirmed === true;
  const { writeFresh } = await import("./fresh-write.server");
  await writeFresh(sb, s.id, (row) => ({ recording: { ...(row.recording ?? {}), speakers: { ...(row.recording?.speakers ?? {}), ...data.speakers }, speakers_confirmed: confirmed } }), { first: s });
  if (s.recording?.transcript_ready) {
    const { assembleIfComplete } = await import("./audio.server");
    // re-assembled with the names; Cleo reads it again only the first time the speakers are settled
    if (confirmed && !wasConfirmed) await assembleIfComplete(sb, s.id, { force: true });
    else {
      const { assembleTranscript } = await import("./recording");
      const text = assembleTranscript((parts ?? []) as any[], map as any, s.recording?.participants ?? []);
      if (s.transcript_path) await sb.storage.from("coaching-transcripts").upload(s.transcript_path, new Blob([text], { type: "text/plain" }), { upsert: true, contentType: "text/plain" });
    }
  }
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: userId, actor: "coach", action: "speakers_named", detail: { confirmed } });
  return { ok: true, confirmed };
}

/** Correct one line: its words or who said it. The transcript is written again. */
export async function recordingEditLine(c: Caller, data: { sessionId: string; seq: number; index: number; text?: string; speaker?: string | null }) {
  const { session: s, sb, userId } = await reachSession(c, data.sessionId);
  const { data: part } = await sb.from("coaching_session_audio").select("id, transcript").eq("session_id", s.id).eq("seq", data.seq).maybeSingle();
  if (!part) throw new Error("That part isn't there.");
  const t = (part as any).transcript ?? { segments: [] };
  const segs = [...(t.segments ?? [])];
  const seg = segs[data.index];
  if (!seg) throw new Error("That line isn't there.");
  segs[data.index] = { ...seg, ...(data.text != null ? { text: data.text.trim().slice(0, 2000) } : {}), ...(data.speaker !== undefined ? { speaker: data.speaker } : {}), edited: true };
  await sb.from("coaching_session_audio").update({ transcript: { ...t, segments: segs } }).eq("id", (part as any).id);
  if (s.transcript_path && s.recording?.transcript_ready) {
    const { data: parts } = await sb.from("coaching_session_audio").select("seq, offset_ms, duration_ms, status, transcript").eq("session_id", s.id).order("seq");
    const { assembleTranscript } = await import("./recording");
    const text = assembleTranscript((parts ?? []) as any[], (s.recording?.speakers ?? {}) as any, s.recording?.participants ?? []);
    await sb.storage.from("coaching-transcripts").upload(s.transcript_path, new Blob([text], { type: "text/plain" }), { upsert: true, contentType: "text/plain" });
  }
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: userId, actor: "coach", action: "transcript_line_edited", detail: { seq: data.seq, index: data.index } });
  return { ok: true };
}

/** Delete the recording's audio now (the transcript and what was kept from it stay unless deleted too). */
export async function recordingDeleteAudio(c: Caller, data: { sessionId: string }) {
  const { session: s, sb, userId } = await reachSession(c, data.sessionId);
  const { deleteRecordingAudio } = await import("./audio.server");
  const n = await deleteRecordingAudio(sb, s.id);
  const { logSessionEvent } = await import("./sessions.server");
  await logSessionEvent(sb, { sessionId: s.id, clientId: s.client_id, actorId: userId, actor: "coach", action: "recording_audio_deleted", detail: { parts: n } });
  return { ok: true, parts: n };
}

/* ------------------------------------------------------------------ */
/* Where meetings show up: the profile, the chat, the dashboard         */

/**
 * The client's next booked call, light (no prep is computed): its time,
 * state, how to join, and its meeting's id and readiness when it has one.
 */
export async function nextMeeting(c: Caller, data: { clientId: string }) {
  const { supabase } = c;
  await reachClient(c, data.clientId);
  const { upcomingMeetings } = await import("./meetings.server");
  const { appointmentState, SELF_BOOKED_VIA } = await import("./lifecycle");
  const calls = await upcomingMeetings(supabase, data.clientId);
  const call = calls[0] ?? null;
  const [{ data: live }, { data: how }] = await Promise.all([
    supabase
      .from("coaching_sessions")
      .select(meetingProjection("id, status, scheduled_at, created_at, event, purpose, pt_session_id, coach_reviewed_at, changes, write_up_status, format, auto_prepared, suggestion_id"))
      .eq("client_id", data.clientId)
      .in("status", ["ready", "live", "preparing"])
      .order("scheduled_at", { ascending: true, nullsFirst: false })
      .limit(8),
    // how the call happens (a custom link joins like a Meet; a phone call has no link)
    call && CALLS_MEETINGS_RELEASED ? supabase.from("pt_sessions").select("join_url, meeting_method").eq("id", call.id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const sessions = (live ?? []) as any[];
  // with nothing booked: the one under way, else a meeting made for them and not booked yet (never a suggestion nobody opened)
  const unbooked = sessions
    .filter((s) => !s.pt_session_id && !s.scheduled_at && s.status !== "live" && !(s.auto_prepared && s.suggestion_id && !s.coach_reviewed_at))
    .filter((s) => Date.parse(s.created_at) > Date.now() - 30 * 86_400_000)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  const meeting = call
    ? sessions.find((s) => s.pt_session_id === call.id) ?? null
    : sessions.find((s) => s.status === "live") ?? unbooked ?? null;
  const joinUrl = (call?.meet_link as string | null) || ((how as any)?.join_url as string | null) || null;
  const { data: after } = await supabase
    .from("coaching_session_recommendations")
    .select("id, status, applied_at")
    .eq("client_id", data.clientId)
    .in("status", ["proposed", "clarify", "approved", "edited"])
    .is("applied_at", null)
    .limit(30);
  return {
    call: call
      ? {
          id: call.id,
          title: call.title || call.session_type || "Call",
          startsAt: call.starts_at,
          endsAt: call.ends_at,
          timezone: call.timezone,
          location: call.location,
          meetLink: joinUrl,
          method: ((how as any)?.meeting_method as string | null) ?? (call.meet_link ? "meet" : null),
          sessionDate: call.session_date,
          startTime: call.start_time,
          endTime: call.end_time,
          status: call.status,
          state: appointmentState({ status: call.status, startsAt: call.starts_at, clientConfirmedAt: call.client_confirmed_at, confirmationRequestedAt: call.confirmation_requested_at, bookedByClient: SELF_BOOKED_VIA.has(String(call.booked_via ?? "")) }),
        }
      : null,
    meeting: meeting
      ? {
          id: meeting.id,
          status: meeting.status,
          title: meeting.event?.title ?? meeting.purpose ?? null,
          booked: !!meeting.pt_session_id,
          changes: ((meeting.changes ?? []) as any[]).filter((x) => !meeting.coach_reviewed_at || x.at > meeting.coach_reviewed_at).length,
          briefStatus: meeting.write_up_status,
        }
      : null,
    openAfter: ((after ?? []) as any[]).length,
  };
}

/** A booked call's meeting: its id, made now when the worker hasn't yet. */
export async function meetingForBooking(c: Caller, data: { ptSessionId: string }) {
  const { supabase } = c;
  const { data: pt, error } = await supabase
    .from("pt_sessions")
    .select("id, client_id, title, session_type, starts_at, ends_at, start_time, end_time, status")
    .eq("id", data.ptSessionId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!pt) throw new Error("That booking isn't there.");
  await reachClient(c, (pt as any).client_id);
  const sb = await admin();
  const { data: existing } = await sb.from("coaching_sessions").select("id").eq("pt_session_id", data.ptSessionId).order("created_at", { ascending: false }).limit(1);
  if (existing?.length) return { id: existing[0].id as string, clientId: (pt as any).client_id as string };
  const { autoPrepare } = await import("./meetings.server");
  const id = await autoPrepare(supabase, sb, pt, { coachUserId: c.userId, includeTests: !!c.trusted });
  if (!id) throw new Error("This booking is training, not a meeting.");
  return { id, clientId: (pt as any).client_id as string };
}

/**
 * The coach's meetings at a glance (the dashboard): what's coming up in the
 * next week with how ready each is, and finished meetings that still need
 * the coach (recommendations to decide or apply, memories to review, a
 * recording to name). Read through RLS: a coach sees their own clients.
 */
export async function meetingsBoard(c: Caller) {
  const { supabase } = c;
  const now = new Date();
  const soon = new Date(now.getTime() + 7 * 86_400_000).toISOString();
  const since = new Date(now.getTime() - 21 * 86_400_000).toISOString();
  const [{ data: upcoming, error }, { data: recent }] = await Promise.all([
    supabase
      .from("coaching_sessions")
      .select("id, client_id, status, scheduled_at, event, format, coach_reviewed_at, changes, write_up_status, pt_session_id, clients(full_name, first_name, preferred_name)")
      .in("status", ["ready", "live", "preparing"])
      .gte("scheduled_at", new Date(now.getTime() - 2 * 3_600_000).toISOString())
      .lte("scheduled_at", soon)
      .order("scheduled_at")
      .limit(20),
    supabase
      .from("coaching_sessions")
      .select("id, client_id, status, scheduled_at, created_at, event, analysis_status, shared_at, recording, clients(full_name, first_name, preferred_name)")
      .eq("status", "done")
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  if (error) throw new Error(error.message);
  const doneIds = ((recent ?? []) as any[]).map((r) => r.id);
  const [{ data: recs }, { data: mems }] = doneIds.length
    ? await Promise.all([
        supabase.from("coaching_session_recommendations").select("session_id, status, applied_at").in("session_id", doneIds),
        supabase.from("client_intelligence").select("source_session_id, status").in("source_session_id", doneIds).eq("status", "proposed"),
      ])
    : [{ data: [] }, { data: [] }];
  const ptIds = ((upcoming ?? []) as any[]).map((u) => u.pt_session_id).filter(Boolean);
  const { data: pts } = ptIds.length
    ? await supabase.from("pt_sessions").select(meetingProjection("id, status, starts_at, meet_link, join_url, booked_via, client_confirmed_at, confirmation_requested_at")).in("id", ptIds)
    : { data: [] };
  const ptBy = new Map(((pts ?? []) as any[]).map((p) => [p.id, p]));
  const { appointmentState, SELF_BOOKED_VIA } = await import("./lifecycle");
  const nameOf = (r: any) => r.clients?.preferred_name || r.clients?.first_name || r.clients?.full_name || "Client";
  return {
    upcoming: ((upcoming ?? []) as any[]).map((u) => {
      const pt = u.pt_session_id ? ptBy.get(u.pt_session_id) : null;
      return {
        id: u.id,
        clientId: u.client_id,
        name: nameOf(u),
        title: u.event?.title ?? null,
        at: u.scheduled_at,
        status: u.status,
        // the link to join: its Meet, else the coach's own link
        meetLink: pt?.meet_link || pt?.join_url || null,
        state: pt ? appointmentState({ status: pt.status, startsAt: pt.starts_at, clientConfirmedAt: pt.client_confirmed_at, confirmationRequestedAt: pt.confirmation_requested_at, bookedByClient: SELF_BOOKED_VIA.has(String(pt.booked_via ?? "")) }) : null,
        changes: ((u.changes ?? []) as any[]).filter((x) => !u.coach_reviewed_at || x.at > u.coach_reviewed_at).length,
        reviewed: !!u.coach_reviewed_at,
      };
    }),
    after: ((recent ?? []) as any[])
      .map((r) => {
        const rs = ((recs ?? []) as any[]).filter((x) => x.session_id === r.id);
        const decide = rs.filter((x) => x.status === "proposed" || x.status === "clarify").length;
        const apply = rs.filter((x) => (x.status === "approved" || x.status === "edited") && !x.applied_at).length;
        const memories = ((mems ?? []) as any[]).filter((x) => x.source_session_id === r.id).length;
        const speakers = r.recording?.transcript_ready && r.recording?.speakers_confirmed !== true ? 1 : 0;
        return { id: r.id, clientId: r.client_id, name: nameOf(r), title: r.event?.title ?? null, at: r.scheduled_at ?? r.created_at, decide, apply, memories, speakers, reading: r.analysis_status === "queued" || r.analysis_status === "running" };
      })
      .filter((r) => r.decide + r.apply + r.memories + r.speakers > 0 || r.reading),
  };
}

export async function createMeeting(c: Caller, data: {
  clientId: string;
  requestId: string;
  regenerateId?: string;
  direction: string;
  overrides?: import("zod").z.infer<typeof import("./meeting-draft").meetingOverrides>;
}) {
  requireMeetingRelease();
  const { supabase, userId } = c;
  await reachClient(c, data.clientId);
  const sb = await admin();
  const existing = async () => {
    // Explicit projection checks the production schema before spending an AI request.
    const { data: row, error } = await sb.from("coaching_sessions")
      .select("id, client_id, created_by, purpose, deck")
      .eq("id", data.requestId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) return null;
    if (row.client_id !== data.clientId || row.created_by !== userId) {
      throw new Error("This meeting request is already in use.");
    }
    return { id: row.id as string, existing: true };
  };
  const previous = data.regenerateId ? (await reachSession(c, data.regenerateId)).session : null;
  const { normalizeAgenda } = await import("./prepare");
  const { contentTouched, normalizeDeck, stableJson } = await import("./deck");
  const canRegenerate = (row: any) => {
    const agenda = normalizeAgenda(row.agenda);
    const deck = normalizeDeck(row.deck);
    return row.client_id === data.clientId && row.status === "ready" && row.live?.draft_request
      && !agenda?.objectiveEdited && !agenda?.sections.some((s) => s.items.some((i) => i.custom || i.edited || i.status !== "open"))
      && !deck?.titleEdited && !deck?.slides.some((s) => s.hidden || s.source !== "generated" || contentTouched(s) || s.edited.length || s.dropped?.length || s.cleo);
  };
  if (previous) {
    if (previous.live?.draft_request === data.requestId) return { id: previous.id as string, existing: true };
    if (!canRegenerate(previous)) throw new Error("This meeting has edits or has already started. Edit its agenda or regenerate individual slides.");
  } else {
    const replay = await existing();
    if (replay) return replay;
  }

  const overrides = data.overrides ?? previous?.live?.draft_overrides ?? {};
  const { requireClientAiConsent } = await import("@/lib/ai-consent/consent.server");
  if (!overrides.manual) {
    if (!(await cleoFor(c))) throw new Error("Cleo is off for your account. Choose Create without Cleo under Customize.");
    await requireClientAiConsent(data.clientId);
  }
  const { loadSessionContext, prepareFor, prepHash, logSessionEvent } = await import("./sessions.server");
  const { buildDeck, deckEventOf } = await import("./deck");
  const { prepLines } = await import("./brief");
  const { focusMeetingAgenda, MEETING_DRAFT_SYSTEM, readMeetingDraft } = await import("./meeting-draft");
  const [ctx, deckInputs] = await Promise.all([
    loadSessionContext(supabase, data.clientId, c.trusted ? { includeTests: true } : {}),
    previous ? import("./deck.ops.server").then((m) => m.deckInputs(sb, previous)) : null,
  ]);
  if (previous && !deckInputs?.forms) throw new Error("Couldn't load the linked forms. Try regeneration again.");
  const eventFor = (key: string | null | undefined) => ctx.events.find((event) => event.key === key) ?? null;
  if (overrides.eventKey && !eventFor(overrides.eventKey)) throw new Error("That event is no longer on file. Choose another event or use Auto.");
  const now = new Date().toISOString();
  const overriddenEvent = eventFor(overrides.eventKey);
  const basis = await prepareFor(supabase, ctx, { event: overriddenEvent, coachNotes: data.direction, now });
  const source = prepLines(basis.agenda, basis.prep).slice(0, 40);
  let draft: ReturnType<typeof readMeetingDraft> = null;
  if (!overrides.manual) {
    const { askRoute } = await import("@/lib/ai/route-call.server");
    try {
      const reply = await askRoute("session_brief", {
        system: MEETING_DRAFT_SYSTEM,
        prompt: JSON.stringify({
          direction: data.direction, today: ctx.today, overrides,
          events: ctx.events.slice(0, 25).map(({ key, title, kind, date, daysOut, phase }) => ({ key, title, kind, date, daysOut, phase })),
          records: source.map(({ id, source, section, text, basis }) => ({ id, source, section, text: text.slice(0, 600), basis })),
          previousMeeting: basis.prep.observations.find((p) => p.slot === "last-meeting")?.text?.slice(0, 600),
          commitments: ctx.commitments.slice(0, 5).map(({ owner, text, dueOn }) => ({ owner, text, dueOn })),
        }),
        timeoutMs: 45_000,
        tag: "meeting_create",
      }, { sb, scope: { clientId: data.clientId } });
      draft = readMeetingDraft(reply.text);
    } catch {
      throw new Error("Cleo couldn't prepare this meeting. Retry or choose Create without Cleo under Customize.");
    }
    if (!draft) throw new Error("Cleo returned an incomplete plan. Try creating the meeting again.");
  }
  const event = overrides.eventKey === undefined ? eventFor(draft?.eventKey) : overriddenEvent;
  const minutes = (previous?.pt_session_id ? previous.minutes : null) ?? overrides.minutes ?? draft?.minutes ?? basis.agenda.minutes;
  const format = minutes <= 10 ? "touch_base" : "call";
  const purpose = draft?.purpose ?? data.direction;
  const topic = overrides.topic ?? draft?.topic ?? (event?.kind === "competition" ? "competition_prep" : "general");
  const prepared = event?.key !== overriddenEvent?.key || minutes !== basis.agenda.minutes || format !== "call"
    ? await prepareFor(supabase, ctx, { event, coachNotes: data.direction, minutes, format, now })
    : basis;
  const agenda = draft ? focusMeetingAgenda(prepared.agenda, source, draft, data.direction) : prepared.agenda;
  const deck = buildDeck(agenda, { purpose: topic, event: deckEventOf(event), firstName: ctx.firstName, forms: deckInputs?.forms ?? [], now });
  const payload = preparedSessionRow({
    clientId: data.clientId, coachUserId: userId, createdBy: userId,
    event, format, status: "ready", scheduledAt: null, ptSessionId: null,
    prepared: { ...prepared, agenda }, prepHash: prepHash(prepared.prep), now,
    coachNotes: data.direction, writeUp: "none", purpose: draft ? agenda.objective : purpose,
    reviewed: false,
  });
  const draftState = { draft_request: data.requestId, draft_overrides: overrides, draft_topic: topic };
  if (previous) {
    const { writeFresh } = await import("./fresh-write.server");
    const result = await writeFresh(sb, previous.id, (row) => {
      if (row.live?.draft_request === data.requestId) return null;
      if (!canRegenerate(row) || row.live?.draft_request !== previous.live.draft_request
          || row.deck_updated_at !== previous.deck_updated_at || stableJson(row.agenda) !== stableJson(previous.agenda)) {
        throw new Error("This meeting changed while Cleo was working. Your saved version is still available.");
      }
      return {
        deck, deck_updated_at: now, event: payload.event, competition_id: payload.competition_id,
        format: row.pt_session_id ? row.format : format, minutes: agenda.minutes, purpose: payload.purpose,
        coach_notes: data.direction, agenda, prep: prepared.prep, prep_hash: payload.prep_hash,
        prep_refreshed_at: now, live: { ...row.live, ...draftState },
      };
    }, { first: previous });
    if (!result) throw new Error("Couldn't find this meeting.");
    return { id: previous.id as string, existing: !result.wrote };
  }
  const { data: row, error } = await sb.from("coaching_sessions")
    .insert({ ...payload, id: data.requestId, live: draftState, deck, deck_updated_at: now })
    .select("id, deck_updated_at").single();
  if (error) {
    if (error.code === "23505") {
      const winner = await existing();
      if (winner) return winner;
    }
    throw new Error(error.message);
  }
  await logSessionEvent(sb, {
    sessionId: row.id, clientId: data.clientId, actorId: userId, actor: "coach",
    action: "prepared", detail: { event: event?.key ?? null, format, cleo: !!draft },
  });
  return { id: row.id as string, existing: false };
}
