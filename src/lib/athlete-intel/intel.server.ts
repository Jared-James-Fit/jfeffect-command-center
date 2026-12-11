/**
 * Athlete Intelligence on the server (server only; callers check who's
 * asking first): sources and their files, the fact store (deduped, every
 * slot worked out again whenever a source changes), the competition
 * re-evaluation after new information, the rare question and its answer, the
 * gameplan recommendations, and the athlete-specific contributor links.
 *
 * Writes keep the rules the pure modules state: a prescribed set is never
 * made completed except by an answer, a correction never overwrites what was
 * read (the original is kept and can be restored), an approved gameplan
 * never changes (a recommendation is a new draft version for the coach to
 * approve), and nothing contacts anyone by itself.
 */
import { buildFindings, buildRecommendations, type Recommendation } from "./findings";
import { compatible, correctedFrom, dedupeKey, resolveFacts, slotKey } from "./facts";
import { gameplanIntel } from "./engine-input";
import { answerProblem, decideQuestions, meetScopedKey, questionsToShow, requestMessage } from "./questions";
import type { Fact, FactData, Lift, Provider, RawFact, SourceRow, TrainingData } from "./types";
import { toKg } from "./types";
import { fileKindOf, MAX_FILE_BYTES, MAX_VIDEO_BYTES, RIGHTS_TEXT, safeName } from "./uploads";
import { uploadMimeFor, uploadProblem } from "./upload-mime";
import { DEAD_SOURCE, loadFacts, rowToFact } from "./fact-store.server";
import { inFlight } from "./source-status";
import { linkSigningKey } from "@/lib/link-signing-key.server";

type Db = any;

export const INTEL_BUCKET = "athlete-intel";
export const SITE = "https://jfeffect.com";
/** A deleted source waits this long in Recently deleted. */
export const DELETED_DAYS = 30;
export const LINK_DAYS = 30;

export const SOURCE_COLS =
  "id, client_id, competition_id, kind, file_name, file_path, mime, bytes, content_hash, provider, provider_name, purposes, detected_purposes, context, status, status_before_delete, error, attempts, retry_at, summary, method, replaces_id, replaced_by, uploaded_by, via_link_id, start_date, unit_answer, completion_answer, deleted_at, analyzed_at, created_at, updated_at";

export function todayWinnipeg(at = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Winnipeg", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

export { rowToFact, loadFacts };

/** Every slot's current fact worked out again; statuses written where they changed. */
export async function recompute(sb: Db, clientId: string) {
  const facts = await loadFacts(sb, clientId, ["active", "superseded"]);
  const res = resolveFacts(facts);
  const changes = facts.filter((f) => res.status.get(f.id) !== f.status);
  for (const f of changes) {
    await sb
      .from("athlete_intel_facts")
      .update({ status: res.status.get(f.id), status_reason: res.status.get(f.id) === "superseded" ? res.why.get(f.id) ?? null : null })
      .eq("id", f.id)
      .neq("status", "dismissed");
  }
  const active = facts.filter((f) => res.status.get(f.id) === "active").map((f) => ({ ...f, status: "active" as const }));
  return { active, conflicts: res.conflicts, changed: changes.length };
}

export async function logIntel(
  sb: Db,
  e: { clientId: string; competitionId?: string | null; sourceId?: string | null; factId?: string | null; questionId?: string | null; actorId?: string | null; actor: "coach" | "athlete" | "contributor" | "system" | "cleo"; action: string; detail?: Record<string, unknown> },
) {
  try {
    await sb.from("athlete_intel_events").insert({
      client_id: e.clientId,
      competition_id: e.competitionId ?? null,
      source_id: e.sourceId ?? null,
      fact_id: e.factId ?? null,
      question_id: e.questionId ?? null,
      actor_id: e.actorId ?? null,
      actor: e.actor,
      action: e.action.slice(0, 60),
      detail: e.detail ?? {},
    });
  } catch (err) {
    console.warn("[athlete-intel] event not recorded", (err as Error)?.message);
  }
}

/* ------------------------------------------------------------------ */
/* Storing facts                                                      */

/** A source's settled answers applied to what was read from it (so a re-read keeps them). */
export function applySourceAnswers(raws: RawFact[], src: { unit_answer?: string | null; completion_answer?: string | null; start_date?: string | null }): RawFact[] {
  return raws.map((f) => {
    if (f.kind !== "training") return f;
    const t = { ...(f.data as TrainingData) };
    let date = f.date;
    if (src.unit_answer && t.load != null && !t.unit) {
      t.unit = src.unit_answer as "kg" | "lb";
      t.loadKg = toKg(t.load, t.unit);
    }
    if (src.completion_answer && t.completion === "unknown") t.completion = src.completion_answer as TrainingData["completion"];
    if (!date && src.start_date && t.week != null) {
      const d = new Date(`${src.start_date}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() + (t.week - 1) * 7 + Math.min(6, Math.max(0, ((t.day ?? 1) - 1) * 2)));
      date = d.toISOString().slice(0, 10);
    }
    return { ...f, date, data: t };
  });
}

const FACT_COLS = "id, dedupe_key, source_id, also_sources, basis, status, status_reason, corrects_id, provider, provider_name, kind, data, date, quote, location, confidence";
/** Why a fact the file no longer says is kept (a correction or an answer still points at it): it comes back by itself if the file says it again. */
const NOT_IN_FILE = "Not in the file any more";

type SourceInfo = { id: string; status: string; provider: Provider; provider_name: string | null; created_at: string };

async function sourceInfo(sb: Db, clientId: string): Promise<Map<string, SourceInfo>> {
  const out = new Map<string, SourceInfo>();
  for (let from = 0; from < 8000; from += 1000) {
    const { data, error } = await sb
      .from("athlete_intel_sources")
      .select("id, status, provider, provider_name, created_at")
      .eq("client_id", clientId)
      .order("created_at")
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const s of (data ?? []) as any[]) out.set(s.id, s);
    if (!data || data.length < 1000) break;
  }
  return out;
}
const isLive = (info: Map<string, SourceInfo>, id: string | null | undefined) => !!id && !!info.get(id) && !DEAD_SOURCE.has(info.get(id)!.status);

/** Rows by id (chunked), or matching an `or(...)` filter, for one athlete. */
async function factRows(sb: Db, clientId: string, o: { or?: string; ids?: string[]; keys?: string[] }): Promise<any[]> {
  const out: any[] = [];
  if (o.or) {
    for (let from = 0; from < 20000; from += 1000) {
      const { data, error } = await sb.from("athlete_intel_facts").select(FACT_COLS).eq("client_id", clientId).or(o.or).order("created_at").range(from, from + 999);
      if (error) throw new Error(error.message);
      out.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    return out;
  }
  const col = o.ids ? "id" : "dedupe_key";
  const list = o.ids ?? o.keys ?? [];
  for (let i = 0; i < list.length; i += 150) {
    const { data, error } = await sb.from("athlete_intel_facts").select(FACT_COLS).eq("client_id", clientId).in(col, list.slice(i, i + 150));
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
  }
  return out;
}

/** Deep equality that ignores key order (the database hands jsonb back with its keys reordered). */
function sameValue(a: unknown, b: unknown): boolean {
  const norm = (v: any): any =>
    v == null ? null : Array.isArray(v) ? v.map(norm) : typeof v === "object" ? Object.fromEntries(Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => [k, norm(v[k])])) : v;
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** The fields a fact takes from the source it stands on (who it's from, and when that file arrived). */
function ownerFields(s: SourceInfo | undefined) {
  return s ? { provider: s.provider, provider_name: s.provider_name ?? null, received_at: s.created_at } : {};
}

/**
 * A new version keeps what was settled on the one it replaces: the old
 * version's completion answer goes only to rows the old version also had
 * (matched apart from completion), never to a week that's new in this file,
 * so a written set is still never assumed done.
 */
async function carryReplacedCompletion(sb: Db, src: any, raws: RawFact[]): Promise<RawFact[]> {
  if (!src.replaces_id || !raws.some((f) => f.kind === "training" && (f.data as TrainingData).completion === "unknown")) return raws;
  const { data: old } = await sb.from("athlete_intel_sources").select("id, completion_answer").eq("id", src.replaces_id).eq("client_id", src.client_id).maybeSingle();
  const answer = old?.completion_answer as TrainingData["completion"] | null | undefined;
  if (answer !== "completed" && answer !== "prescribed") return raws;
  const rows = (await factRows(sb, src.client_id, { or: `source_id.eq.${old.id},also_sources.cs.{${old.id}}` })).filter((r) => r.kind === "training" && r.basis === "source");
  const shape = (f: { lift: any; date: any; data: any; scope?: any }, comp: string | null) =>
    dedupeKey({ kind: "training", lift: f.lift, date: f.date, data: { ...f.data, completion: "unknown" }, scope: f.scope ?? "athlete" }, comp);
  const had = new Set(rows.map((r) => shape({ ...r, data: r.data }, null)));
  return raws.map((f) => {
    if (f.kind !== "training") return f;
    const t = f.data as TrainingData;
    if (t.completion !== "unknown" || !had.has(shape(f, null))) return f;
    return { ...f, data: { ...t, completion: answer } };
  });
}

/**
 * What was read from a source, stored as a diff against what it said before
 * (so reading it again never undoes anything): a fact it says again is kept
 * as it is (its id, and its status: a dismissed or corrected one stays
 * dismissed), with what was read refreshed; a fact another upload already
 * said is credited to this one too (`also_sources`), never stored twice, and
 * taken over when that upload is gone; a fact it no longer says comes off it
 * (to another upload that still says it, else removed, or kept dismissed when
 * a correction points at it). Inserts that lose a race with another upload
 * reading at the same moment are merged like any duplicate. Last, every
 * correction or answer of a fact this upload says stands on it too.
 */
export async function storeFacts(sb: Db, src: any, rawsIn: RawFact[], actorId: string | null): Promise<{ added: number; merged: number; kept: number }> {
  const raws = await carryReplacedCompletion(sb, src, rawsIn);
  const byKey = new Map<string, any>();
  for (const raw of raws) {
    // a hint read from the file names who wrote a note; it never makes an attempt plan or warm-ups "their coach's"
    // (that would confirm them on the gameplan), which only the person uploading can say
    const hinted = src.provider === "unknown" && raw.providerHint && raw.kind !== "attempt_plan" && raw.kind !== "warmup";
    const provider: Provider = hinted ? raw.providerHint! : src.provider;
    const scope = raw.scope ?? "athlete";
    if ((raw.data as any)?.meetLogistics && !src.competition_id) continue;
    const competition_id = scope === "meet" ? src.competition_id ?? null : null;
    // stored as it's looked up: one length everywhere
    const key = dedupeKey({ kind: raw.kind, lift: raw.lift, date: raw.date, data: raw.data, scope }, competition_id).slice(0, 600);
    if (byKey.has(key)) continue;
    byKey.set(key, {
      client_id: src.client_id,
      competition_id,
      source_id: src.id,
      kind: raw.kind,
      lift: raw.lift,
      date: raw.date,
      data: raw.data,
      quote: raw.quote?.slice(0, 400) ?? null,
      location: raw.location?.slice(0, 120) ?? null,
      confidence: raw.confidence,
      scope,
      provider,
      provider_name: provider === src.provider ? src.provider_name ?? null : null,
      basis: "source",
      status: "active",
      dedupe_key: key,
      received_at: src.created_at,
      created_by: actorId,
    });
  }
  const info = await sourceInfo(sb, src.client_id);
  const keys = [...byKey.keys()];
  const existing = new Map<string, any>();
  for (const r of await factRows(sb, src.client_id, { keys })) existing.set(r.dedupe_key, r);
  // what this source backed before this read
  const before = await factRows(sb, src.client_id, { or: `source_id.eq.${src.id},also_sources.cs.{${src.id}}` });

  const backed = new Set<string>();
  let merged = 0;
  let kept = 0;
  /** A fact another upload holds, now said by this one too (or taken over when that upload is gone). */
  const credit = async (r: any, row: any) => {
    const others = ((r.also_sources ?? []) as string[]).filter((x) => x !== src.id);
    backed.add(r.id);
    const patch: Record<string, unknown> = {};
    if (r.source_id && !isLive(info, r.source_id)) {
      // its upload is deleted or replaced: this one says it now, so it stands on (and is attributed to) this one
      Object.assign(patch, { source_id: src.id, also_sources: [...new Set([r.source_id, ...others])].filter((x) => info.has(x)) });
      if (r.basis === "source" && r.provider === info.get(r.source_id)?.provider) Object.assign(patch, { provider: row.provider, provider_name: row.provider_name, received_at: row.received_at });
    } else if (!((r.also_sources ?? []) as string[]).includes(src.id)) {
      patch.also_sources = [...others, src.id];
    }
    const richerMeet = r.kind === "meet" && !r.data?.attempts && row.data?.attempts;
    const richerWarmups = r.kind === "warmup" && !(r.data?.rows ?? []).some((item: any) => item.minutesBefore != null)
      && (row.data?.rows ?? []).some((item: any) => item.minutesBefore != null);
    if (r.source_id && r.basis === "source" && (richerMeet || richerWarmups)) {
      Object.assign(patch, { source_id: src.id, also_sources: [...new Set([r.source_id, ...others])],
        data: row.data, quote: row.quote, location: row.location, confidence: row.confidence,
        provider: row.provider, provider_name: row.provider_name, received_at: row.received_at });
    }
    // a fact that had left its file counts again once a live upload says it (a dismissal by the coach stays)
    if (r.status === "dismissed" && r.status_reason === NOT_IN_FILE) Object.assign(patch, { status: "active", status_reason: null });
    if (Object.keys(patch).length) {
      const { error } = await sb.from("athlete_intel_facts").update(patch).eq("id", r.id);
      if (error) throw new Error(error.message);
    }
    merged++;
  };

  for (const [key, row] of byKey) {
    const r = existing.get(key);
    if (!r) continue;
    if (r.source_id === src.id) {
      // the same thing read again: kept as it is (its id and its status), what was read refreshed
      backed.add(r.id);
      kept++;
      const patch: Record<string, unknown> = {};
      for (const c of ["data", "quote", "location", "confidence", "provider", "provider_name"] as const) if (!sameValue(r[c], row[c])) patch[c] = row[c];
      // a fact that left the file and came back counts again (a dismissal by the coach stays)
      if (r.status === "dismissed" && r.status_reason === NOT_IN_FILE) Object.assign(patch, { status: "active", status_reason: null });
      if (Object.keys(patch).length) {
        const { error } = await sb.from("athlete_intel_facts").update(patch).eq("id", r.id);
        if (error) throw new Error(error.message);
      }
      continue;
    }
    await credit(r, row);
  }

  // new facts; one another upload stored in the same moment is merged instead of dropped
  const fresh = keys.filter((k) => !existing.has(k)).map((k) => byKey.get(k));
  const inserted = new Set<string>();
  for (let i = 0; i < fresh.length; i += 200) {
    const { data, error } = await sb
      .from("athlete_intel_facts")
      .upsert(fresh.slice(i, i + 200), { onConflict: "client_id,dedupe_key", ignoreDuplicates: true })
      .select("id, dedupe_key");
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as any[]) {
      inserted.add(r.dedupe_key);
      backed.add(r.id);
    }
  }
  const lost = fresh.map((r) => r.dedupe_key as string).filter((k) => !inserted.has(k));
  if (lost.length) for (const r of await factRows(sb, src.client_id, { keys: lost })) if (r.source_id !== src.id) await credit(r, byKey.get(r.dedupe_key));

  // what this source no longer says comes off it
  const stillSaid = new Set(keys);
  const pointedAt = new Set<string>();
  {
    const ids = before.filter((r) => r.source_id === src.id && r.basis === "source" && !stillSaid.has(r.dedupe_key)).map((r) => r.id);
    for (let i = 0; i < ids.length; i += 150) {
      const { data } = await sb.from("athlete_intel_facts").select("corrects_id").eq("client_id", src.client_id).in("corrects_id", ids.slice(i, i + 150));
      for (const x of (data ?? []) as any[]) if (x.corrects_id) pointedAt.add(x.corrects_id);
    }
  }
  for (const r of before) {
    if (r.basis !== "source" || stillSaid.has(r.dedupe_key)) continue;
    const others = ((r.also_sources ?? []) as string[]).filter((x) => x !== src.id && info.has(x));
    if (r.source_id !== src.id) {
      await sb.from("athlete_intel_facts").update({ also_sources: others }).eq("id", r.id);
    } else if (r.status === "dismissed") {
      continue; // a dismissal is the coach's (or a correction's): kept, restorable
    } else if (others.length) {
      const next = others.find((x) => isLive(info, x)) ?? others[0];
      const patch: Record<string, unknown> = { source_id: next, also_sources: others.filter((x) => x !== next) };
      if (r.provider === src.provider) Object.assign(patch, ownerFields(info.get(next)));
      await sb.from("athlete_intel_facts").update(patch).eq("id", r.id);
    } else if (pointedAt.has(r.id)) {
      // a correction or an answer points at it: kept (not counting) so undoing that still has something to go back to
      await sb.from("athlete_intel_facts").update({ status: "dismissed", status_reason: NOT_IN_FILE }).eq("id", r.id).neq("status", "dismissed");
    } else {
      await sb.from("athlete_intel_facts").delete().eq("id", r.id).eq("basis", "source").neq("status", "dismissed");
    }
  }

  await carryCorrections(sb, src, backed, new Set(keys));
  return { added: inserted.size, merged, kept };
}

/**
 * A coach's correction or an answer stands on every upload that says what it
 * corrected (so it keeps counting when the first file is replaced or deleted,
 * and a newer version that still says the same row keeps it), unless this
 * upload itself already says the corrected value (that would count it twice).
 * An upload that no longer says the original no longer backs the correction.
 */
async function carryCorrections(sb: Db, src: any, backed: Set<string>, saysKeys: Set<string>) {
  const own = await factRows(sb, src.client_id, { or: "basis.eq.coach,basis.eq.answer" });
  if (!own.length) return;
  const byId = new Map(own.map((r) => [r.id, r]));
  /** the source fact a chain of corrections starts from */
  const root = (r: any): string | null => {
    let cur = r;
    for (let i = 0; i < 12 && cur?.corrects_id; i++) {
      const next = byId.get(cur.corrects_id);
      if (!next) return cur.corrects_id;
      cur = next;
    }
    return null;
  };
  for (const r of own) {
    if (r.source_id === src.id || r.status === "dismissed") continue;
    const also = (r.also_sources ?? []) as string[];
    const has = also.includes(src.id);
    const origin = root(r);
    const base = String(r.dedupe_key).replace(/\|(coach|answer)$/, "");
    const want = !!origin && backed.has(origin) && !saysKeys.has(base);
    if (want && !has) await sb.from("athlete_intel_facts").update({ also_sources: [...also, src.id] }).eq("id", r.id);
    else if (!want && has) await sb.from("athlete_intel_facts").update({ also_sources: also.filter((x) => x !== src.id) }).eq("id", r.id);
  }
}

/**
 * A source's own facts taken off (a video, or anything else with nothing to
 * read): facts others also said move to them; a dismissed fact (the coach's
 * dismissal, a corrected original) and one a correction points at are never
 * deleted, so nothing the coach did is undone.
 */
export async function clearSourceFacts(sb: Db, sourceId: string, clientId: string) {
  const { data } = await sb
    .from("athlete_intel_facts")
    .select("id, source_id, also_sources, basis, status")
    .eq("client_id", clientId)
    .or(`source_id.eq.${sourceId},also_sources.cs.{${sourceId}}`);
  const rows = (data ?? []) as any[];
  const pointedAt = new Set<string>();
  const ids = rows.filter((r) => r.source_id === sourceId && r.basis === "source").map((r) => r.id);
  for (let i = 0; i < ids.length; i += 150) {
    const { data: refs } = await sb.from("athlete_intel_facts").select("corrects_id").eq("client_id", clientId).in("corrects_id", ids.slice(i, i + 150));
    for (const x of (refs ?? []) as any[]) if (x.corrects_id) pointedAt.add(x.corrects_id);
  }
  for (const r of rows) {
    const others = ((r.also_sources ?? []) as string[]).filter((x) => x !== sourceId);
    if (r.source_id !== sourceId) {
      await sb.from("athlete_intel_facts").update({ also_sources: others }).eq("id", r.id);
    } else if (r.basis !== "source" || r.status === "dismissed" || pointedAt.has(r.id)) {
      continue; // the coach's own corrections and answers, a dismissal and what a correction points at stay
    } else if (others.length) {
      await sb.from("athlete_intel_facts").update({ source_id: others[0], also_sources: others.slice(1) }).eq("id", r.id);
    } else {
      await sb.from("athlete_intel_facts").delete().eq("id", r.id).eq("basis", "source").neq("status", "dismissed");
    }
  }
}

/** A source's provider renamed (same provider, so how it's read doesn't change): what was read from it takes the new name, no new read. */
export async function renameSourceProvider(sb: Db, clientId: string, sourceId: string, provider: Provider, from: string | null, to: string | null) {
  const { data } = await sb.from("athlete_intel_facts").select("id, provider, provider_name").eq("client_id", clientId).eq("source_id", sourceId).eq("provider", provider).limit(20000);
  const ids = ((data ?? []) as any[]).filter((r) => (r.provider_name ?? null) === from).map((r) => r.id);
  for (let i = 0; i < ids.length; i += 150) await sb.from("athlete_intel_facts").update({ provider_name: to }).in("id", ids.slice(i, i + 150));
  return ids.length;
}

/**
 * Before a source is purged for good (30 days in Recently deleted), every
 * fact it holds that another upload also said moves to that upload (a live
 * one first), whatever it is (read, a correction, an answer); a correction
 * whose original survives goes with it; the purged id comes off every other
 * fact. Only what nothing else backs is left to go with it. False when a
 * write failed: the source is then left for the next run, never purged with
 * facts another file still holds.
 */
export async function rehomeBeforePurge(sb: Db, sourceId: string, clientId: string): Promise<boolean> {
  try {
    const info = await sourceInfo(sb, clientId);
    const gone = info.get(sourceId);
    const rows = await factRows(sb, clientId, { or: `source_id.eq.${sourceId},also_sources.cs.{${sourceId}}` });
    const owner = new Map<string, string | null>();
    const write = async (id: string, patch: Record<string, unknown>) => {
      const { error } = await sb.from("athlete_intel_facts").update(patch).eq("id", id);
      if (error) throw new Error(error.message);
    };
    // read facts first (corrections follow their original)
    for (const r of [...rows].sort((a, b) => (a.basis === "source" ? 0 : 1) - (b.basis === "source" ? 0 : 1))) {
      let others = ((r.also_sources ?? []) as string[]).filter((x) => x !== sourceId && info.has(x));
      if (r.source_id !== sourceId) {
        owner.set(r.id, r.source_id);
        if (others.length !== (r.also_sources ?? []).length) await write(r.id, { also_sources: others });
        continue;
      }
      if (r.basis !== "source" && !others.length && r.corrects_id) {
        let next = owner.get(r.corrects_id);
        if (next === undefined) {
          const { data: o } = await sb.from("athlete_intel_facts").select("source_id").eq("id", r.corrects_id).maybeSingle();
          next = o?.source_id ?? null;
        }
        if (next && next !== sourceId && info.has(next)) others = [next];
      }
      if (!others.length) {
        owner.set(r.id, null);
        continue; // nothing else says it: it goes with the file
      }
      const next = others.find((x) => isLive(info, x)) ?? others[0];
      const patch: Record<string, unknown> = { source_id: next, also_sources: others.filter((x) => x !== next) };
      if (r.basis === "source" && gone && r.provider === gone.provider) Object.assign(patch, ownerFields(info.get(next)));
      await write(r.id, patch);
      owner.set(r.id, next);
    }
    return true;
  } catch (e: any) {
    console.warn("[athlete-intel] re-homing before purge failed", sourceId, e?.message);
    return false;
  }
}

/**
 * One file, one current version: every version of it (the chain of
 * replacements, both ways, siblings included) other than this one that has
 * been read steps aside as an older version (kept, restorable). A version
 * still being read is left alone: when it's read it becomes the current one.
 */
export async function makeCurrentVersion(sb: Db, clientId: string, currentId: string): Promise<number> {
  const { data } = await sb.from("athlete_intel_sources").select("id, status, replaces_id").eq("client_id", clientId).limit(2000);
  const rows = (data ?? []) as Array<{ id: string; status: string; replaces_id: string | null }>;
  const byId = new Map(rows.map((r) => [r.id, r]));
  const cur = byId.get(currentId);
  if (!cur || cur.status === "deleted" || cur.status === "replaced") return 0;
  const chain = new Set<string>([currentId]);
  for (let at: any = cur, i = 0; at?.replaces_id && i < 50; i++) {
    if (chain.has(at.replaces_id)) break;
    chain.add(at.replaces_id);
    at = byId.get(at.replaces_id);
  }
  for (let grew = true, i = 0; grew && i < 50; i++) {
    grew = false;
    for (const r of rows)
      if (r.replaces_id && chain.has(r.replaces_id) && !chain.has(r.id)) {
        chain.add(r.id);
        grew = true;
      }
  }
  let n = 0;
  for (const id of chain) {
    if (id === currentId) continue;
    const r = byId.get(id)!;
    if (!["ready", "stored", "waiting_consent", "failed"].includes(r.status)) continue;
    await sb.from("athlete_intel_sources").update({ status: "replaced", replaced_by: currentId }).eq("id", id).eq("client_id", clientId).eq("status", r.status);
    n++;
  }
  return n;
}

/* ------------------------------------------------------------------ */
/* Who to tell                                                        */

/** The handler (for a handled meet) else the athlete's assigned coach: whose phone hears about it. */
export async function staffFor(sb: Db, clientId: string, competitionId: string | null): Promise<string | null> {
  if (competitionId) {
    const { data: h } = await sb.from("competition_handling").select("handler_user_id, status").eq("competition_id", competitionId).maybeSingle();
    if (h?.handler_user_id && h.status !== "cancelled") return h.handler_user_id;
  }
  const { data: c } = await sb.from("clients").select("assigned_coach_id").eq("id", clientId).maybeSingle();
  if (!c?.assigned_coach_id) return null;
  const { data: co } = await sb.from("coaches").select("user_id").eq("id", c.assigned_coach_id).maybeSingle();
  return co?.user_id ?? null;
}

async function push(sb: Db, userId: string | null, payload: { title: string; body: string; url: string; tag: string }, key: string, urgent = false) {
  if (!userId) return;
  try {
    const { sendWebPushToUser } = await import("@/lib/push/push.server");
    await sendWebPushToUser(sb, userId, payload, { eventKey: key, ...(urgent ? { priority: "urgent" as const } : {}) });
  } catch (e: any) {
    console.warn("[athlete-intel] push failed", e?.message);
  }
}

export const intelUrl = (clientId: string, competitionId: string | null) =>
  `/admin/clients/${clientId}?tab=competition${competitionId ? `&competition=${competitionId}` : ""}&intel=1`;

/* ------------------------------------------------------------------ */
/* Re-evaluating after new information                                */

/** Every upcoming competition's live read worked out again (best effort); the expected total before and after for each. */
export async function reevaluate(sb: Db, clientId: string): Promise<Array<{ competitionId: string; before: number | null; after: number | null; queued: boolean }>> {
  const { data: comps } = await sb.from("competitions").select("*").eq("client_id", clientId).eq("status", "upcoming").order("meet_date").limit(6);
  const out = [];
  const { refreshLive } = await import("@/lib/competition/worker.server");
  for (const c of (comps ?? []) as any[]) {
    try {
      out.push({ competitionId: c.id, ...(await refreshLive(sb, c)) });
    } catch (e: any) {
      console.warn("[athlete-intel] re-evaluation failed", c.id, e?.message);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Questions                                                          */

async function questionInputBase(sb: Db, clientId: string, today: string) {
  const [facts, { data: srcs }, { data: settled }, { data: meets }, { data: client }] = await Promise.all([
    loadFacts(sb, clientId),
    sb.from("athlete_intel_sources").select("id, file_name, kind, provider, provider_name, created_at, status, summary, start_date, unit_answer").eq("client_id", clientId).limit(500),
    sb.from("athlete_intel_questions").select("key, fingerprint, status, competition_id").eq("client_id", clientId).in("status", ["answered", "dismissed"]).limit(1000),
    sb
      .from("athlete_powerlifting_results")
      .select("meet_date, squat_kg, bench_kg, deadlift_kg")
      .eq("client_id", clientId)
      .gte("meet_date", (() => {
        const d = new Date(`${today}T12:00:00Z`);
        d.setUTCFullYear(d.getUTCFullYear() - 1);
        return d.toISOString().slice(0, 10);
      })())
      .limit(40),
    sb.from("clients").select("id, user_id").eq("id", clientId).maybeSingle(),
  ]);
  const { loadLiftEvidence } = await import("@/lib/competition/load.server");
  const appEvidence = await loadLiftEvidence(sb, clientId, today).catch(() => null);
  const meetBestKg: Partial<Record<Lift, number>> = {};
  for (const m of (meets ?? []) as any[])
    for (const [lift, col] of [["squat", "squat_kg"], ["bench", "bench_kg"], ["deadlift", "deadlift_kg"]] as const) {
      const v = Number(m[col]);
      if (v > 0) meetBestKg[lift] = Math.max(meetBestKg[lift] ?? 0, v);
    }
  // uploaded meets in the last year count as well
  for (const f of facts) {
    if (f.kind !== "meet" || !f.date) continue;
    const d: any = f.data;
    for (const lift of ["squat", "bench", "deadlift"] as const) if (d[lift] > 0) meetBestKg[lift] = Math.max(meetBestKg[lift] ?? 0, d[lift]);
  }
  const app: Partial<Record<Lift, { nowKg: number | null; hardSessions6w: number }>> = {};
  for (const lift of ["squat", "bench", "deadlift"] as const)
    if (appEvidence?.[lift]) app[lift] = { nowKg: appEvidence[lift].nowKg, hardSessions6w: appEvidence[lift].hardSessions6w };
  // the athlete's own word on pain in the app (reports, pain-flagged reviews, check-ins), best effort:
  // a report on the place since an uploaded note answers the pain question already
  const appPain = await (async () => {
    const { loadPainEntries } = await import("@/lib/pain/load");
    const byClient = await loadPainEntries(sb, [clientId], { days: 35 });
    return (byClient.get(clientId) ?? [])
      .filter((e) => !e.symptom && e.region && e.region !== "general" && e.region !== "other")
      .map((e) => ({ region: e.region, side: e.side ?? null, date: e.date }));
  })().catch(() => [] as Array<{ region: string; side: "L" | "R" | null; date: string }>);
  return { facts, srcs: (srcs ?? []) as any[], settled: (settled ?? []) as any[], meetBestKg, app, client, appPain };
}

/**
 * The questions worth asking now for each of the athlete's upcoming meets:
 * stored once (so asking, answering and not asking twice can be tracked),
 * open ones nothing raises any more resolved by themselves, and the handler
 * told only about a time-sensitive one (the meet within a week).
 */
export async function syncQuestions(sb: Db, clientId: string, o: { today?: string; notify?: boolean } = {}) {
  const today = o.today ?? todayWinnipeg();
  const base = await questionInputBase(sb, clientId, today);
  const { data: comps } = await sb
    .from("competitions")
    .select("id, meet_date, rules, federation, status, athlete_info")
    .eq("client_id", clientId)
    .eq("status", "upcoming")
    .limit(6);
  const { readRules } = await import("@/lib/competition/rules");
  const { readAthleteInfo } = await import("@/lib/competition/athlete-info");
  const res = resolveFacts(base.facts);
  // every question row (whatever its status): a closed one raised again is reopened, never silently ignored
  const { data: existing } = await sb
    .from("athlete_intel_questions")
    .select("id, key, competition_id, fingerprint, status, visible_from, priority, text")
    .eq("client_id", clientId)
    .limit(2000);
  const rows = (existing ?? []) as any[];
  const open = rows.filter((r) => r.status === "open");
  const raised = new Set<string>();
  for (const c of (comps ?? []) as any[]) {
    const info = readAthleteInfo(c.athlete_info);
    const { data: h } = await sb.from("competition_handling").select("share_with_coach, status").eq("competition_id", c.id).maybeSingle();
    const attemptsSetBy: Record<string, any> = {};
    if (info.attemptsBy === "me" || info.attemptsBy === "my_coach")
      for (const lift of ["squat", "bench", "deadlift"] as const) {
        const a = info.attempts?.[lift];
        if (a?.[0] != null) attemptsSetBy[lift] = { opener: a[0], by: info.attemptsBy };
      }
    for (const f of base.facts)
      if (f.kind === "attempt_plan" && f.lift && f.provider === "primary_coach" && !attemptsSetBy[f.lift] && (f.competition_id === c.id || f.competition_id == null))
        attemptsSetBy[f.lift] = { opener: (f.data as any).opener, by: "my_coach" };
    const facts = base.facts.filter((f) => f.competition_id == null || f.competition_id === c.id);
    const qs = decideQuestions({
      today,
      meet: { id: c.id, date: String(c.meet_date).slice(0, 10), incrementKg: readRules(c.rules, c.federation).incrementKg },
      facts,
      conflicts: res.conflicts.filter((x) => x.facts.every((f) => f.competition_id == null || f.competition_id === c.id)),
      sources: base.srcs.map((s) => ({ ...s, unitUnknown: !!s.summary?.unitUnknown && !s.unit_answer, startDate: s.start_date })),
      app: base.app,
      meetBestKg: base.meetBestKg,
      attemptsSetBy,
      coachContactOk: !h || h.status === "cancelled" ? false : h.share_with_coach === "yes",
      athleteReachable: !!base.client?.user_id,
      // a question that isn't about one meet is the athlete's: settled on any meet, settled on all of them
      settled: base.settled.filter((s) => s.competition_id === c.id || !meetScopedKey(s.key)).map((s) => ({ key: s.key, fingerprint: s.fingerprint, status: s.status })),
      appPain: base.appPain,
    });
    for (const q of qs) {
      raised.add(`${c.id}|${q.key}`);
      const row = rows.find((x: any) => x.key === q.key && x.competition_id === c.id);
      const fields = {
        fingerprint: q.fingerprint,
        area: q.area,
        text: q.text.slice(0, 600),
        why: q.why.slice(0, 400),
        answer_spec: q.answer,
        ask_who: q.askWho,
        priority: q.priority,
        visible_from: q.visibleFrom,
        source_id: q.sourceId,
        fact_ids: q.factIds,
        lift: q.lift,
      };
      const now = new Date().toISOString();
      if (row?.status === "open") {
        // the same question with what prompted it, its window (a moved meet), its priority or wording changed
        if (row.fingerprint !== q.fingerprint || row.visible_from !== q.visibleFrom || row.priority !== q.priority || row.text !== fields.text)
          await sb.from("athlete_intel_questions").update({ ...fields, updated_at: now }).eq("id", row.id).eq("status", "open");
      } else if (row) {
        // asked before and closed (skipped, resolved by something since, or an answered conflict whose plans
        // are now different ones): decideQuestions has ruled it's worth asking again, so it's reopened as new;
        // the earlier answer stays in the events
        const { data: re } = await sb
          .from("athlete_intel_questions")
          .update({
            ...fields,
            status: "open",
            answer: null,
            answered_by: null,
            answered_role: null,
            answered_at: null,
            resolved_at: null,
            asked_via: null,
            asked_at: null,
            notified_at: null,
            raised_at: now,
            updated_at: now,
          })
          .eq("id", row.id)
          .eq("status", row.status)
          .select("id")
          .maybeSingle();
        if (re?.id)
          await logIntel(sb, { clientId, competitionId: c.id, questionId: re.id, actor: "cleo", action: "question_raised", detail: { key: q.key, area: q.area, reopened: true, previous: row.status } });
      } else {
        const { data: ins } = await sb
          .from("athlete_intel_questions")
          .upsert({ client_id: clientId, competition_id: c.id, key: q.key, status: "open", ...fields }, { onConflict: "client_id,competition_id,key", ignoreDuplicates: true })
          .select("id")
          .maybeSingle();
        if (ins?.id) await logIntel(sb, { clientId, competitionId: c.id, questionId: ins.id, actor: "cleo", action: "question_raised", detail: { key: q.key, area: q.area } });
      }
    }
  }
  // what nothing raises any more was settled by new information (or its meet moved on: finished, cancelled)
  for (const r of open) {
    if (raised.has(`${r.competition_id}|${r.key}`)) continue;
    await sb.from("athlete_intel_questions").update({ status: "resolved", resolved_at: new Date().toISOString() }).eq("id", r.id).eq("status", "open");
    await logIntel(sb, { clientId, competitionId: r.competition_id, questionId: r.id, actor: "system", action: "question_resolved", detail: { key: r.key, by: "new_information" } });
  }
  // only a time-sensitive one interrupts anyone
  if (o.notify !== false) await notifyDue(sb, clientId, today, (comps ?? []) as any[]);
  return { raised: raised.size };
}

/**
 * The meet-week interruption: for each upcoming meet within a week, the one
 * question the handler would see first (open, its window open), told once.
 * Whenever it was raised (five weeks out, or today), it's pushed once when the
 * meet gets close; a question reopened because what prompted it changed can be
 * pushed once more. One per meet at a time: the next waits for this one.
 */
async function notifyDue(sb: Db, clientId: string, today: string, comps: Array<{ id: string; meet_date: string }>) {
  for (const c of comps) {
    const meetDate = String(c.meet_date).slice(0, 10);
    const days = Math.round((Date.parse(`${meetDate}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
    if (days < 0 || days > 7) continue;
    const { data: qs } = await sb
      .from("athlete_intel_questions")
      .select("id, key, fingerprint, text, visible_from, notified_at, priority")
      .eq("client_id", clientId)
      .eq("competition_id", c.id)
      .eq("status", "open")
      .order("priority", { ascending: false })
      .limit(20);
    const top = ((qs ?? []) as any[]).find((x) => !x.visible_from || x.visible_from <= today);
    if (!top || top.notified_at) continue;
    const to = await staffFor(sb, clientId, c.id);
    if (!to) continue;
    // claimed before it's sent, so two runs never push it twice
    const { data: claimed } = await sb
      .from("athlete_intel_questions")
      .update({ notified_at: new Date().toISOString() })
      .eq("id", top.id)
      .is("notified_at", null)
      .eq("status", "open")
      .select("id")
      .maybeSingle();
    if (!claimed?.id) continue;
    await push(
      sb,
      to,
      { title: "One thing to confirm before the meet", body: String(top.text).slice(0, 160), url: intelUrl(clientId, c.id), tag: `intel-q-${clientId}` },
      `intel_q:${clientId}:${top.key}:${top.fingerprint}`,
      days <= 2,
    );
  }
}

/**
 * The daily look at questions (the competition worker's daily scan): every
 * athlete with an open question or an upcoming meet and something uploaded is
 * re-decided, so a question whose reason aged out (old pain, a meet that
 * moved, finished or was cancelled, attempts the athlete set since) closes by
 * itself, a moved meet moves its window, and a question that's been open for
 * weeks pushes the handler once its meet is within a week.
 */
export async function dailyQuestions(sb: Db, o: { today?: string; budgetMs?: number } = {}): Promise<{ synced: number; clients: number }> {
  const t0 = Date.now();
  const today = o.today ?? todayWinnipeg();
  const budget = o.budgetMs ?? 30_000;
  const order: string[] = [];
  const add = (id: string | null | undefined) => {
    if (id && !order.includes(id)) order.push(id);
  };
  // soonest meets first, then anyone with a question left open (a meet that's gone, say)
  const { data: comps } = await sb.from("competitions").select("client_id, meet_date").eq("status", "upcoming").order("meet_date").limit(1000);
  const upcoming = [...new Set(((comps ?? []) as any[]).map((c) => c.client_id as string))];
  const withInfo = new Set<string>();
  for (let i = 0; i < upcoming.length; i += 150) {
    const { data: srcs } = await sb.from("athlete_intel_sources").select("client_id").in("client_id", upcoming.slice(i, i + 150)).neq("status", "deleted").limit(5000);
    for (const s of (srcs ?? []) as any[]) withInfo.add(s.client_id);
  }
  for (const id of upcoming) if (withInfo.has(id)) add(id);
  const { data: openQs } = await sb.from("athlete_intel_questions").select("client_id").eq("status", "open").limit(2000);
  for (const r of (openQs ?? []) as any[]) add(r.client_id);
  let synced = 0;
  for (const id of order) {
    if (Date.now() - t0 > budget) break;
    try {
      await syncQuestions(sb, id, { today });
      synced++;
    } catch (e) {
      console.warn("[athlete-intel] daily questions failed", id, (e as Error)?.message);
    }
  }
  return { synced, clients: order.length };
}

/* ------------------------------------------------------------------ */
/* Answers                                                            */

export type AnswerInput = { value: string; number?: number | null; date?: string | null; note?: string | null };

/**
 * An answer applied as facts, so whatever raised the question is settled. An
 * answer is final; a skip holds until what prompted it changes, and an
 * answered conflict comes back only when the plans that disagree are
 * different ones. The answer is checked against the question as it is now
 * first (nothing it didn't offer settles it), claimed once (a double tap
 * never applies it twice), and a question that isn't about one meet is
 * settled on the athlete's other meets with it.
 */
export async function answerQuestion(sb: Db, q: any, a: AnswerInput, by: { userId: string | null; role: "handler" | "athlete" | "primary_coach" | "other_coach" }) {
  const key = String(q.key);
  const problem = answerProblem(q.answer_spec, a, { key, factIds: q.fact_ids });
  if (problem) throw new Error(problem);
  const now = new Date().toISOString();
  const provider: Provider = by.role === "handler" ? "handler" : by.role;
  const dismissedStatus = a.value === "unknown";
  const settle = { status: dismissedStatus ? "dismissed" : "answered", answer: a, answered_by: by.userId, answered_role: by.role, answered_at: now, updated_at: now };
  const { data: claimed } = await sb.from("athlete_intel_questions").update(settle).eq("id", q.id).eq("status", "open").select("id").maybeSingle();
  if (!claimed?.id) return { already: true };
  // an answer's facts keep the answerer's word as theirs: the original's name only when it's the same person
  const asAnswerer = (f: Fact): Fact => ({ ...f, provider, provider_name: provider === f.provider ? f.provider_name : null });
  try {
    if (key.startsWith("conflict:attempts:") || key.startsWith("conflict:rack:")) {
      if (!dismissedStatus) {
        // the one picked is current: everything in its slot that disagrees with it isn't (a part that
        // agrees with it, like the safeties beside a disputed rack height, stays)
        const others = new Set(((q.fact_ids ?? []) as string[]).filter((id) => id !== a.value));
        const { data: pickedRow } = await sb.from("athlete_intel_facts").select("*").eq("id", a.value).eq("client_id", q.client_id).maybeSingle();
        if (pickedRow) {
          const picked = rowToFact(pickedRow);
          const slot = slotKey(picked);
          const { data: same } = await sb.from("athlete_intel_facts").select("*").eq("client_id", q.client_id).eq("kind", picked.kind).eq("status", "active").limit(500);
          for (const f of ((same ?? []) as any[]).map(rowToFact))
            if (slot && f.id !== picked.id && slotKey(f) === slot && !compatible(f, picked)) others.add(f.id);
        }
        if (others.size)
          await sb.from("athlete_intel_facts").update({ status: "dismissed", status_reason: "Not current (answered)" }).in("id", [...others]).eq("client_id", q.client_id);
      }
    } else if (key.startsWith("conflict:onboarding:")) {
      if (!dismissedStatus) {
        const { data: coachFact } = await sb.from("athlete_intel_facts").select("*").eq("id", q.fact_ids?.[0]).maybeSingle();
        if (coachFact) {
          const f = rowToFact(coachFact);
          const { data: comp } = await sb.from("competitions").select("athlete_info").eq("id", q.competition_id).maybeSingle();
          const own = (comp?.athlete_info?.attempts ?? {})[f.lift as string] as Array<number | null> | undefined;
          const data: FactData =
            a.value === "coach" ? f.data : { opener: own?.[0] ?? null, second: own?.[1] ?? null, third: own?.[2] ?? null };
          // the athlete's own attempts are the athlete's, never under their coach's name
          await insertAnswerFact(sb, a.value === "coach" ? f : { ...f, provider: "athlete", provider_name: null }, data, by.userId);
        }
      }
    } else if (key.startsWith("risk:")) {
      const { data: rf } = await sb.from("athlete_intel_facts").select("*").eq("id", q.fact_ids?.[0]).maybeSingle();
      if (rf && !dismissedStatus) {
        const f = rowToFact(rf);
        const label = a.value === "resolved" ? "No longer an issue" : a.value === "limiting" ? "Still limiting" : "Still there, manageable";
        await insertAnswerFact(
          sb,
          { ...asAnswerer(f), date: todayWinnipeg() },
          { text: `${label}${a.note ? `: ${a.note.slice(0, 200)}` : ""}`, place: (f.data as any).place ?? null, status: a.value === "resolved" ? "resolved" : "current" },
          by.userId,
        );
      }
    } else if (key.startsWith("completion:") || key.startsWith("unit:") || key.startsWith("start_date:")) {
      const sourceId = key.split(":")[1];
      const patch: Record<string, unknown> = {};
      if (key.startsWith("completion:") && (a.value === "completed" || a.value === "prescribed")) patch.completion_answer = a.value;
      if (key.startsWith("unit:") && (a.value === "kg" || a.value === "lb")) patch.unit_answer = a.value;
      if (key.startsWith("start_date:") && a.date && /^\d{4}-\d{2}-\d{2}$/.test(a.date)) patch.start_date = a.date;
      if (Object.keys(patch).length) {
        await sb.from("athlete_intel_sources").update(patch).eq("id", sourceId).eq("client_id", q.client_id);
        await reapplySourceAnswers(sb, sourceId, q.client_id);
      }
    } else if (key.startsWith("single:")) {
      const { data: sf } = await sb.from("athlete_intel_facts").select("*").eq("id", q.fact_ids?.[0]).maybeSingle();
      if (sf && (a.value === "yes" || (a.value === "other" && a.number && a.number > 0))) {
        const f = rowToFact(sf);
        const t = f.data as TrainingData;
        const kg = a.value === "other" ? a.number! : t.loadKg!;
        await insertAnswerFact(sb, asAnswerer(f), { ...t, load: kg, unit: "kg", loadKg: kg, rpe: null, completion: "completed" }, by.userId);
      }
    }
  } catch (e) {
    // nothing applied: the question is open again to answer
    await sb
      .from("athlete_intel_questions")
      .update({ status: "open", answer: null, answered_by: null, answered_role: null, answered_at: null })
      .eq("id", q.id)
      .eq("answered_at", now);
    throw e;
  }
  // the same question on the athlete's other upcoming meets is settled with it (it isn't about one meet)
  let siblings = 0;
  if (!meetScopedKey(key)) {
    const { data: sib } = await sb
      .from("athlete_intel_questions")
      .update(settle)
      .eq("client_id", q.client_id)
      .eq("key", key)
      .eq("status", "open")
      .neq("id", q.id)
      .select("id");
    siblings = (sib ?? []).length;
  }
  await logIntel(sb, {
    clientId: q.client_id,
    competitionId: q.competition_id,
    questionId: q.id,
    actorId: by.userId,
    actor: by.role === "handler" ? "coach" : by.role === "athlete" ? "athlete" : "contributor",
    action: dismissedStatus ? "question_skipped" : "question_answered",
    detail: { key, value: a.value, ...(siblings ? { siblings } : {}) },
  });
  await afterChange(sb, q.client_id);
  return { already: false };
}

async function insertAnswerFact(sb: Db, f: Fact, data: FactData, userId: string | null) {
  const row = correctedFrom(f, data);
  const { id: _id, ...rest } = { ...row, id: undefined } as any;
  // the answer stands on every upload that says what it answers; and it's attributed to whoever answered
  // (a name read for their coach never labels the athlete's own choice)
  const { data: orig } = await sb.from("athlete_intel_facts").select("provider, provider_name, also_sources").eq("id", f.id).maybeSingle();
  const providerName = orig && orig.provider !== rest.provider ? null : rest.provider_name;
  await sb.from("athlete_intel_facts").upsert(
    {
      client_id: rest.client_id,
      competition_id: rest.competition_id,
      source_id: rest.source_id,
      also_sources: ((orig?.also_sources ?? []) as string[]).filter((x) => x !== rest.source_id),
      kind: rest.kind,
      lift: rest.lift,
      date: rest.date,
      data: rest.data,
      quote: rest.quote,
      location: rest.location,
      confidence: "high",
      scope: rest.scope,
      provider: rest.provider,
      provider_name: providerName ?? null,
      basis: "answer",
      status: "active",
      dedupe_key: `${rest.dedupe_key}|answer`.slice(0, 600),
      received_at: new Date().toISOString(),
      corrects_id: f.id,
      created_by: userId,
    },
    { onConflict: "client_id,dedupe_key" },
  );
}

/** A source's facts brought in line with its answers (unit, completion, start date), in place. */
export async function reapplySourceAnswers(sb: Db, sourceId: string, clientId: string) {
  const { data: src } = await sb.from("athlete_intel_sources").select("unit_answer, completion_answer, start_date, competition_id").eq("id", sourceId).maybeSingle();
  if (!src) return;
  const { data: rows } = await sb.from("athlete_intel_facts").select("*").eq("source_id", sourceId).eq("basis", "source").eq("kind", "training");
  for (const r of (rows ?? []) as any[]) {
    const f = rowToFact(r);
    const [next] = applySourceAnswers([f], src);
    if (JSON.stringify(next.data) === JSON.stringify(f.data) && next.date === f.date) continue;
    const key = dedupeKey({ kind: f.kind, lift: f.lift, date: next.date, data: next.data, scope: f.scope }, f.competition_id);
    const { error } = await sb.from("athlete_intel_facts").update({ data: next.data, date: next.date, dedupe_key: key }).eq("id", f.id);
    // the corrected version already exists (another file said it): this one merges into it
    if (error?.code === "23505") await sb.from("athlete_intel_facts").delete().eq("id", f.id);
  }
}

/** After any change: slots worked out again, the meets re-read, questions settled. */
export async function afterChange(sb: Db, clientId: string) {
  await recompute(sb, clientId);
  const impacts = await reevaluate(sb, clientId);
  await syncQuestions(sb, clientId).catch((e) => console.warn("[athlete-intel] questions failed", e?.message));
  return impacts;
}

/* ------------------------------------------------------------------ */
/* Corrections                                                        */

/** The coach corrects a fact: the original is kept (dismissed, restorable) and the correction is current. */
export async function correctFact(sb: Db, factId: string, data: FactData, patch: { date?: string | null; lift?: Lift | null }, userId: string) {
  const { data: r } = await sb.from("athlete_intel_facts").select("*").eq("id", factId).maybeSingle();
  if (!r) throw new Error("That fact isn't there any more");
  const f = rowToFact(r);
  const row = correctedFrom(f, data, patch);
  if (row.dedupe_key === f.dedupe_key) return { id: f.id, unchanged: true };
  const { data: ins, error } = await sb
    .from("athlete_intel_facts")
    .insert({
      client_id: f.client_id,
      competition_id: f.competition_id,
      source_id: f.source_id,
      // it stands on every upload that said the original, so it keeps counting while any of them does
      also_sources: (f.also_sources ?? []).filter((x) => x !== f.source_id),
      kind: f.kind,
      lift: row.lift,
      date: row.date,
      data: row.data,
      quote: f.quote,
      location: f.location,
      confidence: "high",
      scope: f.scope,
      provider: f.provider,
      provider_name: f.provider_name,
      basis: "coach",
      status: "active",
      dedupe_key: `${row.dedupe_key}|coach`.slice(0, 600),
      received_at: new Date().toISOString(),
      corrects_id: f.id,
      created_by: userId,
    })
    .select("id")
    .single();
  if (error) throw new Error(error.code === "23505" ? "That's already on file" : error.message);
  await sb.from("athlete_intel_facts").update({ status: "dismissed", status_reason: "Corrected by the coach" }).eq("id", f.id);
  await logIntel(sb, { clientId: f.client_id, competitionId: f.competition_id, factId: ins.id, actorId: userId, actor: "coach", action: "fact_corrected", detail: { from: f.id } });
  await afterChange(sb, f.client_id);
  return { id: ins.id, unchanged: false };
}

/** Dismiss a fact (it stops counting), or bring a dismissed one back (a correction undone restores what it replaced). */
export async function setFactDismissed(sb: Db, factId: string, dismissed: boolean, userId: string) {
  const { data: r } = await sb.from("athlete_intel_facts").select("id, client_id, competition_id, corrects_id, basis, status").eq("id", factId).maybeSingle();
  if (!r) throw new Error("That fact isn't there any more");
  await sb.from("athlete_intel_facts").update({ status: dismissed ? "dismissed" : "active", status_reason: dismissed ? "Dismissed by the coach" : null }).eq("id", factId);
  // undoing a correction or an answer puts the original back
  if (dismissed && r.corrects_id && r.basis !== "source")
    await sb.from("athlete_intel_facts").update({ status: "active", status_reason: null }).eq("id", r.corrects_id).eq("status", "dismissed");
  await logIntel(sb, { clientId: r.client_id, competitionId: r.competition_id, factId, actorId: userId, actor: "coach", action: dismissed ? "fact_dismissed" : "fact_restored" });
  await afterChange(sb, r.client_id);
}

/* ------------------------------------------------------------------ */
/* Recommendations                                                    */

async function externalCoachPriority(sb: Db, clientId: string, competitionId: string) {
  const [{ data: client }, { data: handling }] = await Promise.all([
    sb.from("clients").select("source,assigned_coach_id").eq("id", clientId).maybeSingle(),
    sb.from("competition_handling").select("existing_coach").eq("client_id", clientId).eq("competition_id", competitionId).maybeSingle(),
  ]);
  return !!handling?.existing_coach?.name && (client?.source === "competition_handling" || !client?.assigned_coach_id);
}

/** The chosen recommendations as a new draft gameplan version (the approved one never changes). */
export async function applyRecommendations(sb: Db, competitionId: string, keys: string[], userId: string) {
  const { loadPrep, insertVersion } = await import("@/lib/competition/prep.server");
  const { readGameplan } = await import("@/lib/competition/gameplan");
  const prep = await loadPrep(sb, competitionId, { coach: true });
  const approved = prep.plans.approved;
  if (!approved) throw new Error("There's no approved gameplan: the draft already reads this information");
  const [facts, preferPrimaryCoach] = await Promise.all([loadFacts(sb, prep.competition.client_id),
    externalCoachPriority(sb, prep.competition.client_id, competitionId)]);
  const intel = gameplanIntel(facts, competitionId, preferPrimaryCoach);
  const base = prep.plans.draft ?? approved;
  const recs = buildRecommendations(intel, base.plan).filter((r) => keys.includes(r.key));
  if (!recs.length) return null;
  const plan = readGameplan(base.plan);
  const SRC: Record<string, any> = { primary_coach: "existing_coach", athlete: "athlete" };
  for (const r of recs) {
    const l = r.lift as Lift | null;
    if (r.area === "attempts" && l && intel.attempts[l]) {
      const c = intel.attempts[l]!;
      const { by, label, factId: _factId, basis: _basis, ...weights } = c;
      const current = plan.attempts[l];
      plan.attempts[l] = { opener: null, second: null, third: null, ...current,
        ...Object.fromEntries(Object.entries(weights).filter(([, value]) => value != null)),
        status: "confirmed", source: SRC[by] ?? "coach", note: by === "primary_coach" ? `Set by their coach (${label})` : "Their own plan" };
    }
    if (r.area === "warmups" && l && intel.warmups[l]) {
      const rows = intel.warmups[l]!.rows.filter((x) => x.kg != null) as Array<{ kg: number; reps: number; minutesBefore?: number | null }>;
      plan.warmups[l] = { rows: rows.map((x, i) => ({ kg: x.kg, reps: x.reps, minutesBefore: x.minutesBefore ?? null,
        note: i === rows.length - 1 ? "Last warm-up" : null })), status: "confirmed", source: SRC[intel.warmups[l]!.by] ?? "coach" };
    }
    if (r.area === "equipment" && (l === "squat" || l === "bench")) {
      const rk = intel.racks[l];
      if (rk) plan.equipment.racks[l] = { ...plan.equipment.racks[l], ...rk } as any;
    }
    if (r.area === "cues" && l) plan.cues[l] = [...new Set([...(plan.cues[l] ?? []), ...(intel.cues[l] ?? [])])].slice(0, 4);
    if (r.area === "instructions") plan.instructions = [...new Set([...plan.instructions, ...intel.instructions])].slice(0, 8);
  }
  const v = await insertVersion(sb, prep.competition, plan, {
    source: "cleo",
    status: "draft",
    actorUserId: userId,
    basedOn: base.id,
    expectedVersionId: base.id,
    summary: `From uploaded information: ${recs.map((r) => r.text).join("; ")}`.slice(0, 600),
  });
  await logIntel(sb, { clientId: prep.competition.client_id, competitionId, actorId: userId, actor: "coach", action: "recommendations_drafted", detail: { keys } });
  return v;
}

/* ------------------------------------------------------------------ */
/* The read for the screens                                           */

/**
 * The live files behind facts shown here that this view's own list leaves
 * out (added on another meet, or older than the list), each with the meet it
 * was added on, so a finding is never attributed to "a note" and the file
 * driving it can be opened, corrected or replaced from here.
 */
async function earlierSources(sb: Db, clientId: string, active: Fact[], sources: any[], srcRows: any[]): Promise<any[]> {
  const shown = new Set(sources.map((s) => s.id));
  const ids = new Set<string>();
  for (const f of active) for (const id of [f.source_id, ...(f.also_sources ?? [])]) if (id && !shown.has(id)) ids.add(id);
  if (!ids.size) return [];
  const have = new Map(srcRows.filter((s) => ids.has(s.id)).map((s) => [s.id, s]));
  const missing = [...ids].filter((id) => !have.has(id));
  for (let i = 0; i < missing.length; i += 150) {
    const { data } = await sb.from("athlete_intel_sources").select(SOURCE_COLS).eq("client_id", clientId).in("id", missing.slice(i, i + 150));
    for (const s of (data ?? []) as any[]) have.set(s.id, s);
  }
  const list = [...have.values()].filter((s) => !DEAD_SOURCE.has(s.status));
  const comps = [...new Set(list.map((s) => s.competition_id).filter(Boolean))] as string[];
  const names = new Map<string, string>();
  if (comps.length) {
    const { data } = await sb.from("competitions").select("id, name").eq("client_id", clientId).in("id", comps);
    for (const c of (data ?? []) as any[]) names.set(c.id, c.name);
  }
  return list
    .map((s) => ({ ...s, meet_name: s.competition_id ? names.get(s.competition_id) ?? "Another meet" : null }))
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}

export async function loadIntel(sb: Db, clientId: string, competitionId: string | null, o: { staffView?: boolean } = {}) {
  const today = todayWinnipeg();
  const [{ data: srcRows }, facts, { data: qRows }, { data: links }, comp] = await Promise.all([
    sb.from("athlete_intel_sources").select(SOURCE_COLS).eq("client_id", clientId).order("created_at", { ascending: false }).limit(200),
    loadFacts(sb, clientId, ["active", "superseded", "dismissed"]),
    sb.from("athlete_intel_questions").select("*").eq("client_id", clientId).order("priority", { ascending: false }).limit(200),
    sb.from("athlete_intel_links").select("id, role, name, expires_at, revoked_at, opened_at, last_used_at, uploads, competition_id, created_at").eq("client_id", clientId).order("created_at", { ascending: false }).limit(20),
    competitionId ? sb.from("competitions").select("id, name, meet_date, status, session_label, flight, weigh_in_at, lifting_start, location, division, equipment_event, weight_class").eq("id", competitionId).eq("client_id", clientId).maybeSingle().then((r: any) => r.data) : Promise.resolve(null),
  ]);
  const active = facts.filter((f) => f.status === "active" && (f.competition_id == null || f.competition_id === competitionId));
  const sources = ((srcRows ?? []) as any[]).filter((s) => s.status !== "deleted" && (!competitionId || !s.competition_id || s.competition_id === competitionId));
  const deleted = ((srcRows ?? []) as any[]).filter((s) => s.status === "deleted" && (!competitionId || !s.competition_id || s.competition_id === competitionId));
  // long-term facts read from a file added on another meet (or an older one) drive this view too: that file is listed and named here
  const earlier = await earlierSources(sb, clientId, active, sources, (srcRows ?? []) as any[]);
  const liveIds = new Set([...sources, ...earlier].filter((s) => !DEAD_SOURCE.has(s.status)).map((s) => s.id));
  const findings = buildFindings(active, today, { meetDate: comp?.status === "upcoming" ? String(comp.meet_date).slice(0, 10) : null, competitionId }).map((f) => {
    // a finding names the files that still back it (a deleted or replaced one only when nothing else does)
    const live = f.sourceIds.filter((id) => liveIds.has(id));
    return live.length ? { ...f, sourceIds: live } : f;
  });
  let recommendations: Recommendation[] = [];
  if (competitionId) {
    try {
      const { data: approved } = await sb.from("competition_gameplans").select("plan").eq("competition_id", competitionId).eq("status", "approved").maybeSingle();
      if (approved) {
        const { readGameplan } = await import("@/lib/competition/gameplan");
        const preferPrimaryCoach = await externalCoachPriority(sb, clientId, competitionId);
        recommendations = buildRecommendations(gameplanIntel(active, competitionId, preferPrimaryCoach), readGameplan(approved.plan));
      }
    } catch {
      recommendations = [];
    }
  }
  const qs = ((qRows ?? []) as any[]).filter((q) => q.competition_id === competitionId || competitionId == null);
  const openQs = qs
    .filter((q) => q.status === "open")
    .map((q) => ({ id: q.id, key: q.key, text: q.text, why: q.why, answer: q.answer_spec, askWho: q.ask_who, priority: q.priority, visibleFrom: q.visible_from, askedVia: q.asked_via, askedAt: q.asked_at, lift: q.lift }));
  const shown = questionsToShow(openQs as any, today);
  let consent: { ok: boolean; name: string | null } = { ok: true, name: null };
  if (sources.some((s) => s.status === "waiting_consent")) {
    const { clientAllowsAi } = await import("@/lib/ai-consent/consent.server");
    consent = await clientAllowsAi(clientId).catch(() => ({ ok: false, name: null }));
  }
  return {
    today,
    sources,
    earlier,
    deleted,
    facts: facts.filter((f) => f.competition_id == null || f.competition_id === competitionId).slice(-600),
    findings,
    recommendations,
    meetLogistics: o.staffView && comp ? (await import("./meet-files")).meetFileProposals(active, sources, comp) : [],
    questions: { now: shown.now, later: shown.later, deferred: shown.deferred },
    answered: qs.filter((q) => q.status === "answered").slice(0, 20).map((q) => ({ id: q.id, text: q.text, answer: q.answer, answered_at: q.answered_at, answered_role: q.answered_role })),
    links: o.staffView ? ((links ?? []) as any[]).filter((l) => !l.revoked_at && Date.parse(l.expires_at) > Date.now()) : [],
    // still on its way (never an upload nobody finished, or a read the worker can't get to any more)
    pending: sources.filter((s) => inFlight(s)).length,
    consent,
  };
}

/* ------------------------------------------------------------------ */
/* Contributor links                                                  */

function linkSecret(): string {
  const s = process.env.INTEL_LINK_SECRET || process.env.HANDLING_INVITE_SECRET || process.env.SETUP_INVITE_SECRET || linkSigningKey();
  if (!s) throw new Error("Links can't be made: no server secret configured.");
  return s;
}
// Web Crypto (not Node's "crypto"): this module is reachable from lazily loaded browser chunks through
// the client brief, and a Node built-in there breaks the web build. Same HMAC-SHA256 / SHA-256 either way.
const b64url = (bytes: Uint8Array) => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export async function linkToken(id: string, nonce: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(linkSecret()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`athlete-intel-link:v1:${id}:${nonce}`));
  return b64url(new Uint8Array(sig)).slice(0, 32);
}
export async function hashToken(t: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function createLink(sb: Db, o: { clientId: string; competitionId: string | null; role: "primary_coach" | "athlete" | "other_coach"; name: string | null; userId: string }) {
  const id = crypto.randomUUID();
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(12)));
  const token = await linkToken(id, nonce);
  const expires = new Date(Date.now() + LINK_DAYS * 86_400_000).toISOString();
  const { error } = await sb.from("athlete_intel_links").insert({
    id,
    client_id: o.clientId,
    competition_id: o.competitionId,
    role: o.role,
    name: o.name?.slice(0, 120) ?? null,
    token_hash: await hashToken(token),
    nonce,
    expires_at: expires,
    created_by: o.userId,
  });
  if (error) throw new Error(error.message);
  await logIntel(sb, { clientId: o.clientId, competitionId: o.competitionId, actorId: o.userId, actor: "coach", action: "link_created", detail: { role: o.role } });
  return { id, url: `${SITE}/share/${token}`, expiresAt: expires };
}

export async function resolveLink(sb: Db, token: string): Promise<{ state: "ok" | "expired" | "revoked" | "invalid"; row: any | null }> {
  if (!/^[A-Za-z0-9_-]{32}$/.test(token)) return { state: "invalid", row: null };
  const { data: row } = await sb.from("athlete_intel_links").select("*").eq("token_hash", await hashToken(token)).maybeSingle();
  if (!row) return { state: "invalid", row: null };
  if (row.revoked_at) return { state: "revoked", row };
  if (Date.parse(row.expires_at) <= Date.now()) return { state: "expired", row };
  return { state: "ok", row };
}

/** The questions a contributor in this role can answer (open, visible, asked of them). */
export async function questionsForRole(sb: Db, clientId: string, competitionId: string | null, role: string) {
  const today = todayWinnipeg();
  // ask_who is a text[]; filtered here (a handful of open questions per athlete) rather than with a containment filter
  let q = sb.from("athlete_intel_questions").select("id, text, why, answer_spec, visible_from, ask_who, competition_id, priority").eq("client_id", clientId).eq("status", "open");
  if (competitionId) q = q.eq("competition_id", competitionId);
  const { data } = await q.order("priority", { ascending: false }).limit(100);
  return ((data ?? []) as any[])
    .filter((x) => ((x.ask_who ?? []) as string[]).includes(role) && (!x.visible_from || x.visible_from <= today))
    .slice(0, 5)
    .map((x) => ({ id: x.id, text: x.text, why: x.why, answer: x.answer_spec }));
}

/** A request for one answer, ready for the handler to send (never sent by itself). */
export function draftRequest(q: { text: string }, o: { athleteFirst: string; coachName?: string | null; to: "athlete" | "primary_coach"; handlerFirst?: string | null; link?: string | null }) {
  const base = requestMessage(q as any, { athleteFirst: o.athleteFirst, coachName: o.coachName, to: o.to, handlerFirst: o.handlerFirst });
  return o.link ? `${base}\n\nYou can answer here: ${o.link}` : base;
}

/* ------------------------------------------------------------------ */
/* Uploads and share links (called only from intel.functions.ts handlers) */

/** Sources made for files about to be uploaded, each with a signed upload link (duplicates and what can't be read said instead). */
export async function startUploads(
  sb: any,
  o: {
    clientId: string;
    competitionId: string | null;
    provider: string;
    providerName: string | null;
    purposes: string[];
    context: string | null;
    files: Array<{ name: string; size: number; type: string; hash?: string | null; intakeId?: string }>;
    uploadedBy: string | null;
    viaLinkId: string | null;
    replacesId: string | null;
  },
) {
  const out: Array<{ name: string; sourceId: string | null; path: string | null; token: string | null; signedUrl?: string | null; duplicateOf: string | null; problem: string | null; kind: string | null }> = [];
  // a new version is this athlete's file's: it stays with the meet the old one was added on (so its meet details
  // never move to another meet), and keeps the answers that settle how the old one was read (its unit, when week 1
  // started), so they aren't asked again. Whether its sets were done is carried only to rows the old one had.
  let replaced: { competition_id: string | null; unit_answer: string | null; start_date: string | null } | null = null;
  if (o.replacesId) {
    const { data: old } = await sb.from("athlete_intel_sources").select("id, competition_id, unit_answer, start_date").eq("id", o.replacesId).eq("client_id", o.clientId).maybeSingle();
    if (!old) throw new Error("The file being replaced isn't this athlete's");
    replaced = old;
  }
  for (const f of o.files) {
    const kind = fileKindOf(f.name, f.type);
    if (kind === "xls") {
      out.push({ name: f.name, sourceId: null, path: null, token: null, duplicateOf: null, problem: "Old Excel (.xls): save it as .xlsx and add it again", kind: null });
      continue;
    }
    if (kind === "unsupported") {
      out.push({ name: f.name, sourceId: null, path: null, token: null, duplicateOf: null, problem: "This kind of file can't be read: use a spreadsheet, CSV, PDF, Word, a photo, a video or text", kind: null });
      continue;
    }
    // stored (and uploaded) as one type the bucket takes and the reader reads, never the browser's own;
    // a photo the phone didn't convert (HEIC, GIF…) or a video in another container is refused up front
    const mime = uploadMimeFor(f.name, f.type);
    if (!mime) {
      out.push({ name: f.name, sourceId: null, path: null, token: null, duplicateOf: null, problem: uploadProblem(f.name, f.type) ?? "This file can't be read", kind: null });
      continue;
    }
    if (f.size > (kind === "video" ? MAX_VIDEO_BYTES : MAX_FILE_BYTES)) {
      out.push({ name: f.name, sourceId: null, path: null, token: null, duplicateOf: null, problem: kind === "video" ? "Videos up to 200 MB: trim it or add a link instead" : "Files up to 25 MB", kind });
      continue;
    }
    if (f.hash && !o.replacesId) {
      const dupQuery = sb
        .from("athlete_intel_sources")
        .select("id, file_name, status, created_at")
        .eq("client_id", o.clientId)
        .eq("content_hash", f.hash)
        .not("status", "in", "(deleted,replaced)");
      const { data: same } = await (o.competitionId ? dupQuery.eq("competition_id", o.competitionId) : dupQuery.is("competition_id", null)).limit(5);
      // an earlier upload of it that never finished isn't a duplicate: it goes (its file with it) and this one goes up
      const dup: any[] = [];
      for (const d of (same ?? []) as any[]) {
        if (d.status === "uploading" && !inFlight(d)) await sb.from("athlete_intel_sources").delete().eq("id", d.id).eq("status", "uploading");
        else dup.push(d);
      }
      if (dup[0]) {
        out.push({ name: f.name, sourceId: null, path: null, token: null, duplicateOf: dup[0].file_name ?? "a file already added", problem: null, kind });
        continue;
      }
    }
    const id = f.intakeId ?? crypto.randomUUID();
    const path = `${o.clientId}/${id}/${safeName(f.name)}`;
    const { error } = await sb.from("athlete_intel_sources").insert({
      id,
      client_id: o.clientId,
      competition_id: replaced ? replaced.competition_id : o.competitionId,
      ...(replaced ? { unit_answer: replaced.unit_answer ?? null, start_date: replaced.start_date ?? null } : {}),
      kind,
      file_name: f.name.slice(0, 200),
      file_path: path,
      mime,
      bytes: f.size,
      content_hash: f.hash ?? null,
      provider: o.provider,
      provider_name: o.providerName,
      purposes: o.purposes,
      context: o.context,
      status: "uploading",
      uploaded_by: o.uploadedBy,
      via_link_id: o.viaLinkId,
      replaces_id: o.replacesId,
      rights_text: RIGHTS_TEXT,
      rights_confirmed_at: new Date().toISOString(),
    });
    if (error?.code === "23505" && f.intakeId) {
      out.push({ name: f.name, sourceId: null, path: null, token: null, duplicateOf: f.name, problem: null, kind });
      continue;
    }
    if (error) throw new Error(error.message);
    const { data: signed, error: sErr } = await sb.storage.from(INTEL_BUCKET).createSignedUploadUrl(path);
    if (sErr || !signed) {
      await sb.from("athlete_intel_sources").delete().eq("id", id);
      throw new Error(`The upload couldn't start: ${sErr?.message ?? "no link"}`);
    }
    out.push({ name: f.name, sourceId: id, path, token: signed.token, signedUrl: signed.signedUrl, duplicateOf: null, problem: null, kind });
  }
  return { files: out };
}

/** The file is up: what the phone read from it (spreadsheets, Word, text) goes with it, and it's queued. */
export async function finishUpload(sb: any, src: any, data: { extracted?: { text: string; sheets?: any[] | null } | null; failed?: boolean }) {
  if (src.status !== "uploading") return { status: src.status };
  if (data.failed) {
    await sb.from("athlete_intel_sources").delete().eq("id", src.id).eq("status", "uploading");
    return { status: "cancelled" };
  }
  const folder = String(src.file_path).split("/").slice(0, -1).join("/");
  const name = String(src.file_path).split("/").pop();
  const { data: list } = await sb.storage.from(INTEL_BUCKET).list(folder, { search: name });
  if (!(list ?? []).some((f: any) => f.name === name)) throw new Error("The file didn't arrive. Try adding it again.");
  await sb
    .from("athlete_intel_sources")
    .update({
      status: "queued",
      source_text: data.extracted?.text ?? null,
      sheets: data.extracted?.sheets ?? null,
    })
    .eq("id", src.id)
    .eq("status", "uploading");
  await logIntel(sb, { clientId: src.client_id, competitionId: src.competition_id, sourceId: src.id, actor: "coach", action: "source_added", detail: { kind: src.kind } });
  return { status: "queued" };
}

/** A share link opened from the public page: rate limited per connection, then resolved. */
export async function openLink(token: string, write: boolean) {
  const { supabaseAdmin: sb } = (await import("@/integrations/supabase/client.server")) as { supabaseAdmin: any };
  const { rateOk, callerIp } = await import("@/lib/public-rate-limit.server");
  const ip = callerIp();
  if (ip && !(await rateOk(sb, `intel_share:${ip}`, write ? 60 : 120, "1 hour"))) throw new Error("Too many tries: wait a few minutes");
  const { state, row } = await resolveLink(sb, token);
  return { sb, state, row };
}
