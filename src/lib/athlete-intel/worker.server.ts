/**
 * Reading uploaded athlete information in the background (server only): the
 * athlete-intel-tick hook, woken by the database the moment a source is
 * queued and by pg_cron. One source per step:
 *
 *  1. a video is kept for reference (footage isn't analyzed here);
 *  2. the deterministic reader takes everything it can (free, instant):
 *     tables, logs, typed notes;
 *  3. only what it couldn't place goes to AI (a PDF, photos, paragraphs of a
 *     coach's notes), and only when the athlete allows AI processing;
 *     otherwise what was read stands and the rest waits, said in words;
 *  4. the model copies, code checks every number and note against the
 *     source (ai-read.ts), facts are stored (duplicates merged), every slot
 *     is worked out again, the athlete's upcoming meets are re-read (the
 *     forecast, the watch list, an interim update when something moved), and
 *     the rare question is raised.
 *
 * An AI provider that's down never uses an attempt (the source waits, and
 * while it's still down nothing is read, stored or re-evaluated again); a
 * cut-off request is picked up again, and so is one where something threw;
 * three real failures (a cut-off, an error, a rate limit, an answer that
 * couldn't be used) stop with why, and Read again starts it over. A source
 * waiting for AI permission is read once it's given (checked every 10
 * minutes), an upload nobody finished is read or removed, and a read nothing
 * got to for a week stops with Read again. File contents are data, never
 * instructions. Where a source stands is source-status.ts.
 */
import { needsAiRead, notesFromNarrative, readSource, type ReadResult } from "./read-log";
import { detectPurposes } from "./classify";
import { summarize } from "./findings";
import { photoFormatProblem, visionMime } from "./upload-mime";
import {
  afterChange,
  applySourceAnswers,
  clearSourceFacts,
  DELETED_DAYS,
  INTEL_BUCKET,
  intelUrl,
  logIntel,
  makeCurrentVersion,
  rehomeBeforePurge,
  staffFor,
  storeFacts,
  todayWinnipeg,
} from "./intel.server";
import type { Lift, Purpose, RawFact, SourceSummary, Unit } from "./types";
import { CLAIM_WINDOW_MS, CONSENT_RECHECK_DAYS, CONSENT_RECHECK_MS, MAX_ATTEMPTS, STALE_READ_MS, UPLOAD_SWEEP_MS, canReadAgain, readFailure, stuckRead } from "./source-status";

type Db = any;

export const POLL = { ms: 40_000, every: 3_000 };
export const MODEL_LIMIT_MS = 20 * 60_000;
export { MAX_ATTEMPTS, STALE_READ_MS };

const ROW_COLS =
  "id, client_id, competition_id, kind, file_name, file_path, mime, bytes, provider, provider_name, purposes, detected_purposes, context, source_text, sheets, status, attempts, progress, summary, start_date, unit_answer, completion_answer, via_link_id, created_at, replaces_id";
/** Stored while a source waits to be picked up again after something outside the AI call threw. */
const WENT_WRONG = "Something went wrong while reading it";

const toBase64 = (buf: Uint8Array) => (typeof Buffer !== "undefined" ? Buffer.from(buf).toString("base64") : btoa(String.fromCharCode(...buf)));

type Claimed = { row: any } | { failed: string };

/**
 * The next source due (or the one named), taken for reading. A 'reading' one
 * untouched for STALE_READ_MS was cut off (or something threw): taking it
 * again uses an attempt, and the third stops it with why, never a loop without
 * end. Taking a queued or waiting_ai one never uses an attempt. `row.prev` is
 * what it was before it was taken.
 */
async function claim(sb: Db, id: string | null): Promise<Claimed | null> {
  const stale = new Date(Date.now() - STALE_READ_MS).toISOString();
  const now = new Date().toISOString();
  const ready = `status.eq.queued,and(status.eq.reading,updated_at.lt.${stale}),and(status.eq.waiting_ai,retry_at.lte.${now})`;
  let q = sb
    .from("athlete_intel_sources")
    .select("id, client_id, competition_id, status, attempts, error, progress, kind, bytes")
    .or(ready)
    .gt("updated_at", new Date(Date.now() - CLAIM_WINDOW_MS).toISOString())
    .order("updated_at", { ascending: true })
    .limit(1);
  if (id) q = q.eq("id", id);
  const { data: picked } = await q;
  const pick = (picked as any[] | null)?.[0];
  if (!pick?.id) return null;
  if (pick.status === "reading") {
    // cut off mid-read: one attempt used, the write guarded so only one taker wins
    const was = Number(pick.attempts ?? 0);
    const attempts = was + 1;
    if (attempts >= MAX_ATTEMPTS) {
      const prior = typeof pick.error === "string" && pick.error.startsWith(WENT_WRONG) ? pick.error.replace(/ It's tried again.*$/, "") : null;
      const big = (pick.kind === "pdf" || pick.kind === "image") && Number(pick.bytes ?? 0) > 8 * 1024 * 1024;
      const error = prior
        ? `${prior} Read it again, or type the key details.`
        : big
          ? "It kept getting cut off while being read: it may be too big to read in one go. Split it into smaller files, or type the key details."
          : "It kept getting cut off while being read. Read it again, or type the key details.";
      const { data: gone } = await sb
        .from("athlete_intel_sources")
        .update({ status: "failed", error, attempts, progress: null, retry_at: null, updated_at: now })
        .eq("id", pick.id)
        .eq("status", "reading")
        .eq("attempts", was)
        .lt("updated_at", stale)
        .select("id");
      if (!(gone as any[] | null)?.length) return null;
      await cancelPending(pick.progress);
      await logIntel(sb, { clientId: pick.client_id, competitionId: pick.competition_id, sourceId: pick.id, actor: "system", action: "source_failed", detail: { error: error.slice(0, 200), cutOff: true } });
      return { failed: pick.id };
    }
    const { data } = await sb
      .from("athlete_intel_sources")
      .update({ status: "reading", attempts, updated_at: now })
      .eq("id", pick.id)
      .eq("status", "reading")
      .eq("attempts", was)
      .lt("updated_at", stale)
      .select(ROW_COLS)
      .maybeSingle();
    return data ? { row: { ...data, prev: "reading" } } : null;
  }
  const { data } = await sb
    .from("athlete_intel_sources")
    .update({ status: "reading", updated_at: now })
    .eq("id", pick.id)
    .eq("status", pick.status)
    .or(ready)
    .select(ROW_COLS)
    .maybeSingle();
  return data ? { row: { ...data, prev: pick.status } } : null;
}

/**
 * Read again (the coach's tap): started over and touched, so the worker takes it (it only takes
 * sources touched in the last week). A stuck read (queued or reading, untouched for a while) can be
 * started over too, guarded so a worker that got to it meanwhile wins. Said in words when it can't.
 */
export async function readAgain(sb: Db, sourceId: string): Promise<{ queued: boolean }> {
  const { data: cur } = await sb.from("athlete_intel_sources").select("status, updated_at, progress").eq("id", sourceId).maybeSingle();
  if (!cur || !canReadAgain(cur))
    throw new Error(
      cur?.status === "uploading"
        ? "It's still uploading. If it stopped, delete it and add the file again."
        : cur?.status === "queued" || cur?.status === "reading"
          ? "It's being read now"
          : "That can't be read again",
    );
  let q = sb
    .from("athlete_intel_sources")
    .update({ status: "queued", attempts: 0, error: null, retry_at: null, progress: null, updated_at: new Date().toISOString() })
    .eq("id", sourceId)
    .eq("status", cur.status);
  if (stuckRead(cur)) q = q.eq("updated_at", cur.updated_at);
  const { data: hit } = await q.select("id");
  const queued = !!(hit as any[] | null)?.length;
  if (queued) await cancelPending(cur.progress);
  return { queued };
}

/** Background calls nobody will read any more are stopped, so they aren't billed for nothing (best effort). */
export async function cancelPending(progress: any) {
  const ids = Object.values((progress?.pending ?? {}) as Record<string, any>)
    .flatMap((p) => [p?.id, p?.hedge?.id])
    .filter((x): x is string => typeof x === "string" && !!x);
  if (!ids.length) return;
  try {
    const { cancelBackground } = await import("@/lib/ai/model-client.server");
    for (const id of ids) await cancelBackground(id);
  } catch {
    // best effort
  }
}

/** The athlete's context the reader uses to tell kg from lb. */
async function unitContext(sb: Db, clientId: string) {
  const [{ data: client }, { data: meets }] = await Promise.all([
    sb.from("clients").select("preferred_weight_unit, weight_unit_confirmed_at, user_id, first_name, preferred_name, full_name").eq("id", clientId).maybeSingle(),
    sb.from("athlete_powerlifting_results").select("squat_kg, bench_kg, deadlift_kg, bodyweight_kg, meet_date").eq("client_id", clientId).order("meet_date", { ascending: false }).limit(10),
  ]);
  const meetBestKg: Partial<Record<Lift, number>> = {};
  let bw: number | null = null;
  for (const m of (meets ?? []) as any[]) {
    for (const [l, c] of [["squat", "squat_kg"], ["bench", "bench_kg"], ["deadlift", "deadlift_kg"]] as const) if (Number(m[c]) > 0) meetBestKg[l] = Math.max(meetBestKg[l] ?? 0, Number(m[c]));
    if (!bw && Number(m.bodyweight_kg) > 0) bw = Number(m.bodyweight_kg);
  }
  const preferred: Unit | null = client?.weight_unit_confirmed_at && (client.preferred_weight_unit === "kg" || client.preferred_weight_unit === "lb") ? client.preferred_weight_unit : null;
  const first = String(client?.preferred_name || client?.first_name || String(client?.full_name ?? "").split(" ")[0] || "the athlete");
  return { meetBestKg, bw, preferred, first, fullName: String(client?.full_name ?? first), hasLogin: !!client?.user_id };
}

function alreadyReadLine(r: ReadResult): string | null {
  const n = r.facts.length;
  if (!n) return null;
  return r.facts
    .slice(0, 30)
    .map((f) => `${f.kind}${f.lift ? ` ${f.lift}` : ""}${f.date ? ` ${f.date}` : ""}`)
    .join("; ");
}

export type TickResult = { status: string; id?: string; cleaned?: number; resumed?: number };

/** How long a source waits on an AI provider that isn't answering before it's tried again (no attempt used). */
const PROVIDER_WAIT_MS = 10 * 60_000;

export async function runIntelTick(sb: Db, sourceId: string | null): Promise<TickResult> {
  // a source waiting for AI permission is read once it's given, without anyone opening the card
  let resumed = 0;
  if (!sourceId) {
    try {
      resumed = await recheckConsent(sb);
    } catch (e) {
      console.warn("[athlete-intel] consent re-check failed", (e as Error)?.message);
    }
  }
  const picked = await claim(sb, sourceId);
  if (!picked) return { status: "idle", cleaned: await cleanUp(sb), ...(resumed ? { resumed } : {}) };
  if ("failed" in picked) return { status: "failed", id: picked.failed };
  const row = picked.row;
  try {
    return await readClaimed(sb, row);
  } catch (e: any) {
    // something outside the AI call threw (a database write, …): it stays 'reading', so it's taken
    // again in a few minutes and that uses an attempt (claim); the hook answers and serves the next one
    const why = String(e?.message ?? e).replace(/\s+/g, " ").trim().slice(0, 160);
    await sb.from("athlete_intel_sources").update({ error: `${WENT_WRONG} (${why}). It's tried again in a few minutes.` }).eq("id", row.id).eq("status", "reading");
    await logIntel(sb, { clientId: row.client_id, competitionId: row.competition_id, sourceId: row.id, actor: "system", action: "source_error", detail: { error: why } });
    return { status: "error", id: row.id };
  }
}

async function readClaimed(sb: Db, row: any): Promise<TickResult> {
  const today = todayWinnipeg();
  const declared = ((row.purposes ?? []) as Purpose[]).filter((p) => p !== "other");
  const done = async (patch: Record<string, unknown>) =>
    sb.from("athlete_intel_sources").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", row.id).eq("status", "reading").select("id");

  if (row.kind === "video") {
    await clearSourceFacts(sb, row.id, row.client_id);
    const summary: SourceSummary = {
      ...summarize([], "none", ["Kept for reference. Footage isn't analyzed here: set videos logged in the app get bar speed and technique reads."]),
      line: "Footage kept for reference",
    };
    await done({ status: "stored", summary, method: "none", analyzed_at: new Date().toISOString(), error: null, progress: null });
    await logIntel(sb, { clientId: row.client_id, competitionId: row.competition_id, sourceId: row.id, actor: "system", action: "source_stored" });
    await finishReplace(sb, row);
    return { status: "stored", id: row.id };
  }

  // waiting on AI and it's still not answering: nothing read, stored or re-evaluated again (what the
  // reader took is on file from the first pass), no attempt used; it just waits on
  if (row.prev === "waiting_ai") {
    const { pausedReason } = await import("@/lib/ai/ai-health.server");
    if (await pausedReason("openai")) {
      await done({ status: "waiting_ai", retry_at: new Date(Date.now() + PROVIDER_WAIT_MS).toISOString() });
      return { status: "waiting_ai", id: row.id };
    }
  }

  // a photo the model can't read (HEIC, GIF… stored before the phone converted them) fails with why at once,
  // without a model call or an attempt: Read again would only fail the same way
  if (row.kind === "image" && !visionMime(row.mime, row.file_name)) {
    await done({ status: "failed", error: `${photoFormatProblem(row.file_name, row.mime)}.`, summary: summarize([], "none"), method: "none", progress: null, retry_at: null });
    await logIntel(sb, { clientId: row.client_id, competitionId: row.competition_id, sourceId: row.id, actor: "system", action: "source_failed", detail: { error: "photo_format", mime: row.mime ?? null } });
    return { status: "failed", id: row.id };
  }

  const ctx = await unitContext(sb, row.client_id);
  let text: string = row.source_text ?? "";
  let extractedPdf = false;
  if (row.kind === "pdf" && !text && row.file_path && Number(row.bytes ?? 0) <= 25 * 1024 * 1024) {
    const { data: file } = await sb.storage.from(INTEL_BUCKET).download(row.file_path);
    if (file && file.size <= 25 * 1024 * 1024) {
      const { internalPdfText } = await import("@/lib/pdf/internal-text.server");
      text = await internalPdfText(new Uint8Array(await file.arrayBuffer())) ?? "";
      extractedPdf = !!text;
    }
  }
  const fileKind = row.kind === "pdf" || row.kind === "image";
  const read = readSource(
    { kind: row.kind, name: row.file_name, text, sheets: Array.isArray(row.sheets) ? row.sheets : undefined },
    { today, declared, preferredUnit: ctx.preferred, meetBestKg: ctx.meetBestKg, bodyweightKg: ctx.bw },
  );
  if (row.competition_id && row.kind === "pdf" && text) {
    const { readInternalMeetReport } = await import("./internal-report");
    const report = readInternalMeetReport(text);
    if (row.provider === "unknown") {
      const { data: handling } = await sb.from("competition_handling").select("existing_coach")
        .eq("competition_id", row.competition_id).eq("client_id", row.client_id).maybeSingle();
      const name = String(handling?.existing_coach?.name ?? "").trim().toLowerCase();
      const lines = text.slice(0, 2600).split(/\r?\n/).map(line => line.trim().toLowerCase());
      if (name && lines.some(line => [`coach: ${name}`, `prepared by ${name}`, `prepared by coach ${name}`].includes(line))) {
        for (const fact of report) fact.providerHint = "primary_coach";
      }
    }
    read.facts.push(...report);
  }
  const detected = detectPurposes({ name: row.file_name, text: text || read.narrative, sheetNames: (row.sheets ?? []).map((s: any) => s?.name) });
  // what only AI can place: a PDF or photo, what the reader couldn't, a note it took nothing from
  const needsAi = fileKind || needsAiRead(row.kind, read) || (!read.facts.length && text.trim().length > 40);
  // meet details (weigh-in, flight, venue) in a meet's file. A log or program the reader took whole is
  // never sent for a "Session 1" or a "schedule": only what it couldn't place (and the name) count then.
  const trainingRead = read.facts.some((f) => f.kind === "training");
  const logisticsRead =
    !!row.competition_id &&
    (declared.includes("event_logistics") ||
      (trainingRead ? detectPurposes({ name: row.file_name, text: read.narrative }) : detected).includes("event_logistics"));
  const wantsAi = needsAi || logisticsRead;
  const notes: string[] = [];
  const internalReadable = !!text && (row.kind === "pdf" || read.facts.length > 0);
  if (read.completionWhy) notes.push(read.completionWhy);
  if (read.unitWhy && read.unit) notes.push(`Weights read in ${read.unit}: ${read.unitWhy.toLowerCase()}`);

  // 1. what the reader took, stored first (it stands whatever happens with AI)
  let aiFacts: RawFact[] = [];
  let method: SourceSummary["method"] = "parsed";
  let aiProblem: { status: "waiting_consent" | "waiting_ai" | "failed" | "queued"; error: string; retryMs?: number; attempts?: number } | null = null;
  if (wantsAi) {
    const { clientAllowsAi } = await import("@/lib/ai-consent/consent.server");
    const consent = await clientAllowsAi(row.client_id);
    const waitForConsent = () => {
      return {
        status: "waiting_consent" as const,
        error: "The app couldn't read the remaining content internally. External AI is unavailable under Account → Privacy & data.",
      };
    };
    if (!consent.ok) {
      await cancelPending(row.progress);
      if (internalReadable) notes.push("Read inside JF Effect. Review any details the internal reader could not verify.");
      else aiProblem = waitForConsent();
    } else {
      try {
        aiFacts = await aiRead(sb, row, { today, read, text, fileKind, ctx });
        method = read.facts.length ? "both" : "ai";
      } catch (e: any) {
        const { WaitingForModel } = await import("@/lib/ai/staged-call.server");
        if (e instanceof WaitingForModel) {
          // back in the queue: the database wakes the hook again at once
          await sb.from("athlete_intel_sources").update({ status: "queued", progress: row.progress, updated_at: new Date().toISOString() }).eq("id", row.id).eq("status", "reading");
          return { status: "waiting", id: row.id };
        }
        const { aiFallbackReason } = await import("@/lib/ai-consent/execution.server");
        const { aiFailureWords, retryDelayMs } = await import("@/lib/ai/ai-errors");
        const failure = readFailure(e);
        if (aiFallbackReason(e) === "permission") {
          await cancelPending(row.progress);
          if (internalReadable) notes.push("The original remains available. This read used internal evidence only.");
          else aiProblem = waitForConsent();
        } else if (failure.provider) {
          // the provider's (no credits, a refused key, an outage, the breaker): no attempt used, the call in flight kept
          aiProblem = { status: "waiting_ai", error: `Waiting for AI: ${aiFailureWords(failure.kind)}. It's read automatically once AI is back.`, retryMs: PROVIDER_WAIT_MS };
        } else {
          // the job's: one attempt used, and the next try asks a model again (never only the models this one
          // gave up on, never the same answer that couldn't be used)
          const attempts = Number(row.attempts ?? 0) + 1;
          await cancelPending(row.progress);
          const st: any = { ...(row.progress ?? {}) };
          delete st.pending;
          if (failure.answered && st.calls) {
            const { read: _read, read2: _read2, ...rest } = st.calls;
            st.calls = rest;
          }
          row.progress = st;
          const said = [String(e?.message ?? e), ...(Array.isArray(e?.errors) ? e.errors.map(String) : [])].join(" ");
          const words = /uploaded file is gone/i.test(said) ? "the uploaded file is gone (add it again)" : aiFailureWords(failure.kind);
          const delay = retryDelayMs(failure.kind, attempts, MAX_ATTEMPTS);
          aiProblem =
            delay == null
              ? {
                  status: "failed",
                  attempts,
                  error: read.facts.length
                    ? `The rest of it couldn't be read: ${words}. What could be read without AI is in. Read it again, or type the key details.`
                    : `It couldn't be read: ${words}. Read it again, or type the key details.`,
                }
              : { status: "waiting_ai", attempts, error: `${words.charAt(0).toUpperCase()}${words.slice(1)}: reading it again shortly.`, retryMs: delay };
        }
      }
    }
  }

  // a retry that failed again (AI still not answering, or the job failing again): what the reader took
  // is on file from the first pass, so nothing is cleared, re-stored or re-evaluated again
  if (aiProblem && aiProblem.status !== "waiting_consent" && row.prev === "waiting_ai") {
    await done({
      status: aiProblem.status,
      error: aiProblem.error.slice(0, 600),
      retry_at: aiProblem.retryMs ? new Date(Date.now() + aiProblem.retryMs).toISOString() : null,
      progress: aiProblem.status === "failed" ? null : row.progress,
      ...(aiProblem.attempts != null ? { attempts: aiProblem.attempts } : {}),
    });
    if (aiProblem.status === "failed")
      await logIntel(sb, { clientId: row.client_id, competitionId: row.competition_id, sourceId: row.id, actor: "system", action: "source_failed", detail: { error: aiProblem.error.slice(0, 200) } });
    return { status: aiProblem.status, id: row.id };
  }

  // what no AI read looked at stays as the source's own words (an AI read covers it when it runs)
  const kept = aiFacts.length || method !== "parsed" ? [] : notesFromNarrative(read.narrative);
  const raws = applySourceAnswers([...read.facts, ...aiFacts, ...kept], row);
  // stored as a diff against what it said before: reading it again never undoes a dismissal, a correction or an answer
  const stored = await storeFacts(sb, row, raws, null);
  const summary: SourceSummary = {
    ...summarize(raws, read.facts.length || aiFacts.length || extractedPdf ? method : "none", notes),
    ...(read.unitUnknown && !row.unit_answer ? { unitUnknown: true } : {}),
    ...(row.kind === "pdf" ? { internalPdfChecked: true } : {}),
  } as SourceSummary & { unitUnknown?: boolean; internalPdfChecked?: boolean };
  if (stored.merged && !stored.added) summary.notes.push("Everything in it was already on file");
  const purposes = [...new Set([...detected, ...(raws.some(f => (f.data as any)?.meetLogistics) ? ["event_logistics" as Purpose] : [])])].slice(0, 9);

  if (aiProblem) {
    await done({
      status: aiProblem.status,
      error: aiProblem.error.slice(0, 600),
      summary,
      method: read.facts.length ? "parsed" : "none",
      detected_purposes: purposes,
      ...(extractedPdf ? { source_text: text } : {}),
      retry_at: aiProblem.retryMs ? new Date(Date.now() + aiProblem.retryMs).toISOString() : null,
      progress: aiProblem.status === "failed" ? null : row.progress,
      ...(aiProblem.attempts != null ? { attempts: aiProblem.attempts } : {}),
    });
    await logIntel(sb, { clientId: row.client_id, competitionId: row.competition_id, sourceId: row.id, actor: "system", action: `source_${aiProblem.status}`, detail: { error: aiProblem.error.slice(0, 200) } });
    if (read.facts.length) await afterChange(sb, row.client_id).catch(() => undefined);
    return { status: aiProblem.status, id: row.id };
  }

  // still at it: a slow re-read of the meets mustn't look like a read that was cut off
  await sb.from("athlete_intel_sources").update({ updated_at: new Date().toISOString() }).eq("id", row.id).eq("status", "reading");
  const impacts = await afterChange(sb, row.client_id).catch(() => []);
  const moved = (impacts as any[]).find((i) => i.before != null && i.after != null && Math.abs(i.after - i.before) / i.before >= 0.01);
  if (moved) summary.impact = { competitionId: moved.competitionId, before: moved.before, after: moved.after };
  const { data: ok } = await done({ status: "ready", error: null, summary, method, detected_purposes: purposes,
    ...(extractedPdf ? { source_text: text } : {}), analyzed_at: new Date().toISOString(), progress: null, retry_at: null, attempts: 0 });
  if (!(ok as any[] | null)?.length) return { status: "discarded", id: row.id };
  await logIntel(sb, { clientId: row.client_id, competitionId: row.competition_id, sourceId: row.id, actor: "cleo", action: "source_analyzed", detail: { added: stored.added, merged: stored.merged, method } });
  await finishReplace(sb, row);
  // a contributor's upload: the handler hears about it once (they weren't there)
  if (row.via_link_id) {
    const to = await staffFor(sb, row.client_id, row.competition_id);
    if (to) {
      try {
        const { sendWebPushToUser } = await import("@/lib/push/push.server");
        await sendWebPushToUser(
          sb,
          to,
          { title: `New information for ${ctx.first}`, body: `${row.file_name ?? "A note"}: ${summary.line}`.slice(0, 160), url: intelUrl(row.client_id, row.competition_id), tag: `intel-src-${row.client_id}` },
          { eventKey: `intel_src:${row.id}` },
        );
      } catch {
        /* best effort */
      }
    }
  }
  return { status: "ready", id: row.id };
}

/** A new version that's read: every other version of the file stops counting (kept as history, restorable). */
async function finishReplace(sb: Db, row: any) {
  if (!row.replaces_id) return;
  await makeCurrentVersion(sb, row.client_id, row.id);
  await afterChange(sb, row.client_id).catch(() => undefined);
}

async function aiRead(sb: Db, row: any, o: { today: string; read: ReadResult; text: string; fileKind: boolean; ctx: Awaited<ReturnType<typeof unitContext>> }): Promise<RawFact[]> {
  const { stagedCall } = await import("@/lib/ai/staged-call.server");
  const { resolveRoute } = await import("@/lib/ai/routing");
  const { readRouteOverride } = await import("@/lib/ai/route-call.server");
  const { INTEL_SYSTEM, intelPrompt } = await import("./ai-prompt.server");
  const { readAiAnswer, UnreadableAnswer } = await import("./ai-read");
  const state: any = row.progress ?? {};
  const save = async () => {
    row.progress = state;
    await sb.from("athlete_intel_sources").update({ progress: state, updated_at: new Date().toISOString() }).eq("id", row.id).eq("status", "reading");
  };
  const route = resolveRoute("athlete_intel", await readRouteOverride(sb), { openaiOnly: true });
  let meet: { name: string; date: string } | null = null;
  if (row.competition_id) {
    const { data: c } = await sb.from("competitions").select("name, meet_date").eq("id", row.competition_id).maybeSingle();
    if (c) meet = { name: c.name, date: String(c.meet_date).slice(0, 10) };
  }
  const files = o.fileKind
    ? async () => {
        const { data, error } = await sb.storage.from(INTEL_BUCKET).download(row.file_path);
        if (error || !data) throw new Error("The uploaded file is gone. Upload it again.");
        const pdf = row.kind === "pdf";
        // a photo goes as a type the model takes (checked before any call: see the HEIC refusal above)
        const mime = pdf ? "application/pdf" : visionMime(row.mime || data.type, row.file_name) ?? "image/jpeg";
        return [{ kind: (pdf ? "pdf" : "image") as "pdf" | "image", name: String(row.file_name ?? "upload"), mime, base64: toBase64(new Uint8Array(await data.arrayBuffer())) }];
      }
    : undefined;
  // text sources: the whole text (it's checked against), told what's already read
  const prompt = intelPrompt({
    fileName: row.file_name,
    kind: row.kind,
    text: o.fileKind ? null : o.text,
    context: row.context,
    provider: row.provider,
    purposes: row.purposes ?? [],
    today: o.today,
    athleteFirst: o.ctx.first,
    athleteFullName: o.ctx.fullName,
    meet,
    alreadyRead: alreadyReadLine(o.read),
  });
  const call = (key: string, p: string) =>
    stagedCall({
      state,
      key,
      route,
      scope: { clientId: row.client_id },
      req: { system: INTEL_SYSTEM, prompt: p, effort: route.effort, maxOutputTokens: route.maxOutputTokens, files },
      save,
      tag: "athlete_intel",
      poll: POLL,
      backgroundLimitMs: MODEL_LIMIT_MS,
      syncTimeoutMs: 170_000,
    });
  const ground = { source: o.fileKind ? null : o.text, fileKind: o.fileKind, today: o.today, unitHint: (row.unit_answer as Unit | null) ?? o.read.unit ?? o.ctx.preferred };
  const first = await call("read", prompt);
  try {
    return readAiAnswer(first.text, ground).facts;
  } catch (e) {
    if (!(e instanceof UnreadableAnswer)) throw e;
    const again = await call("read2", `${prompt}\n\nYour last answer couldn't be read as JSON with a "facts" list. Answer again in exactly the shape asked for.`);
    return readAiAnswer(again.text, ground).facts;
  }
}

/**
 * Uploads nobody finished (the app or the page closed mid-batch, the finish call lost): after
 * UPLOAD_SWEEP_MS a PDF, photo or video that landed is read (none needs the phone); anything else is
 * removed with its file (a sheet, Word or text file is read on the phone, so without it nothing could
 * be read). Never sooner, so a long batch still uploading isn't cut short.
 */
async function sweepUploads(sb: Db): Promise<number> {
  const cutoff = new Date(Date.now() - UPLOAD_SWEEP_MS).toISOString();
  const { data } = await sb.from("athlete_intel_sources").select("id, client_id, competition_id, kind, file_path").eq("status", "uploading").lt("created_at", cutoff).limit(50);
  let n = 0;
  for (const r of (data ?? []) as any[]) {
    const landed = !!r.file_path && ["pdf", "image", "video"].includes(r.kind) && (await fileLanded(sb, r.file_path));
    if (landed) {
      const { data: ok } = await sb.from("athlete_intel_sources").update({ status: "queued", error: null, updated_at: new Date().toISOString() }).eq("id", r.id).eq("status", "uploading").select("id");
      if ((ok as any[] | null)?.length) {
        await logIntel(sb, { clientId: r.client_id, competitionId: r.competition_id, sourceId: r.id, actor: "system", action: "upload_recovered", detail: { kind: r.kind } });
        n++;
      }
    } else {
      // the delete trigger tombstones its path, so a part that did land is removed below
      const { data: ok } = await sb.from("athlete_intel_sources").delete().eq("id", r.id).eq("status", "uploading").select("id");
      if ((ok as any[] | null)?.length) {
        await logIntel(sb, { clientId: r.client_id, competitionId: r.competition_id, sourceId: null, actor: "system", action: "upload_abandoned", detail: { source: r.id, kind: r.kind } });
        n++;
      }
    }
  }
  return n;
}

async function fileLanded(sb: Db, path: string): Promise<boolean> {
  const folder = String(path).split("/").slice(0, -1).join("/");
  const name = String(path).split("/").pop();
  try {
    const { data } = await sb.storage.from(INTEL_BUCKET).list(folder, { search: name });
    return ((data ?? []) as any[]).some((f) => f?.name === name);
  } catch {
    return false;
  }
}

/**
 * Requeue when external permission changes, or once for an older PDF that never tried the internal reader.
 * The queue check reads no file or model. The worker makes the external decision again before processing.
 * With `clientId` (the card opened): that athlete's, whenever they were added and last checked.
 */
export async function recheckConsent(sb: Db, o: { clientId?: string } = {}): Promise<number> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  let q = sb.from("athlete_intel_sources").select("id, client_id, competition_id, kind, file_path, summary").eq("status", "waiting_consent");
  q = o.clientId
    ? q.eq("client_id", o.clientId)
    : q
        .gt("created_at", new Date(now - CONSENT_RECHECK_DAYS * 86_400_000).toISOString())
        .or(`retry_at.lte.${nowIso},and(retry_at.is.null,updated_at.lte.${new Date(now - CONSENT_RECHECK_MS).toISOString()})`);
  const { data } = await q.order("updated_at", { ascending: true }).limit(20);
  const rows = (data ?? []) as any[];
  if (!rows.length) return 0;
  const byClient = new Map<string, any[]>();
  for (const r of rows) byClient.set(r.client_id, [...(byClient.get(r.client_id) ?? []), r]);
  const { clientAllowsAi } = await import("@/lib/ai-consent/consent.server");
  let n = 0;
  for (const [clientId, list] of byClient) {
    const { data: client } = await sb.from("clients").select("user_id").eq("id", clientId).maybeSingle();
    // no login: nobody to ask (the worker reads it as allowed too)
    const ok = !!client && (await clientAllowsAi(clientId)).ok;
    const eligible = (r: any) => ok || !!client && r.kind === "pdf" && r.file_path && !r.summary?.internalPdfChecked;
    const ids = list.filter(eligible).map(r => r.id);
    const pending = list.filter(r => !eligible(r)).map(r => r.id);
    if (pending.length) await sb.from("athlete_intel_sources").update({ retry_at: new Date(now + CONSENT_RECHECK_MS).toISOString() })
      .in("id", pending).eq("status", "waiting_consent");
    if (!ids.length) continue;
    const { data: queued } = await sb
      .from("athlete_intel_sources")
      .update({ status: "queued", error: null, retry_at: null, attempts: 0, progress: null, updated_at: nowIso })
      .in("id", ids)
      .eq("status", "waiting_consent")
      .select("id, competition_id");
    for (const q of (queued ?? []) as any[]) {
      await logIntel(sb, { clientId, competitionId: q.competition_id, sourceId: q.id, actor: "system",
        action: ok ? "source_consent_resumed" : "source_internal_read_queued" });
      n++;
    }
  }
  return n;
}

/**
 * Reads the worker can't get to any more (nothing ran for CLAIM_WINDOW_MS): stopped with why and Read
 * again, never "Reading…" for good. Every re-queue touches `updated_at`, so only a stranded one is here.
 */
async function stopStranded(sb: Db): Promise<number> {
  const window = new Date(Date.now() - CLAIM_WINDOW_MS).toISOString();
  const { data } = await sb.from("athlete_intel_sources").select("id, status").in("status", ["queued", "reading", "waiting_ai"]).lte("updated_at", window).limit(50);
  let n = 0;
  for (const r of (data ?? []) as any[]) {
    const { data: ok } = await sb
      .from("athlete_intel_sources")
      .update({ status: "failed", error: "It wasn't read in time. Read it again.", progress: null, retry_at: null, updated_at: new Date().toISOString() })
      .eq("id", r.id)
      .eq("status", r.status)
      .lte("updated_at", window)
      .select("id");
    n += (ok as any[] | null)?.length ? 1 : 0;
  }
  return n;
}

/** Files of deleted sources removed; sources 30 days in Recently deleted gone for good (their facts with them); abandoned uploads and stranded reads settled. */
export async function cleanUp(sb: Db): Promise<number> {
  let n = 0;
  const cutoff = new Date(Date.now() - DELETED_DAYS * 86_400_000).toISOString();
  const { data: old } = await sb.from("athlete_intel_sources").select("id, client_id").eq("status", "deleted").lt("deleted_at", cutoff).limit(50);
  for (const r of (old ?? []) as any[]) {
    // what another upload also said moves to it first; a source that couldn't be re-homed waits for the next run
    if (!(await rehomeBeforePurge(sb, r.id, r.client_id))) continue;
    await sb.from("athlete_intel_sources").delete().eq("id", r.id).eq("status", "deleted");
    n++;
  }
  n += await sweepUploads(sb);
  n += await stopStranded(sb);
  const { data: tomb } = await sb.from("athlete_intel_file_tombstones").select("path").limit(100);
  const paths = ((tomb ?? []) as any[]).map((t) => t.path);
  if (paths.length) {
    const { error } = await sb.storage.from(INTEL_BUCKET).remove(paths);
    if (!error) {
      await sb.from("athlete_intel_file_tombstones").delete().in("path", paths);
      n += paths.length;
    }
  }
  return n;
}
