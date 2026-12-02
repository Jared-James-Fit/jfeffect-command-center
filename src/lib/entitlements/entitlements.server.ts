/**
 * Entitlements on the server: loads what entitlements.ts reads, and runs the
 * automatic move to Free. Server-only; every function takes the database it
 * should use (the service role in jobs and webhooks, the caller's own login
 * where RLS should decide).
 *
 * The move to Free is a plan change like any other (plan_changes: kind 'end',
 * source 'system', scheduled for the end of the grace days), so it shows in the
 * client's plan history, holds the one-change-at-a-time slot, is applied by the
 * plan tick through applyChange (plan_apply_tier: every record kept), and is
 * cancelled by anything that grants access again before its day (a renewal, a
 * new purchase, the admin's override), read again at that moment.
 */
import {
  autoFreeDecision,
  buildEntitlements,
  keepWords,
  parseAutoFreeSettings,
  type AccessOverride,
  type AutoFreeSettings,
  type EntitlementInput,
  type Entitlements,
  type SaleLite,
} from "./entitlements";

type Db = any;

const SALE_COLUMNS =
  "id, offer_name, offer_type, payment_status, service_status, stripe_subscription_id, stripe_subscription_status, cancel_at_period_end, next_billing_date, term_start_date, term_end_date, package_expiry_date, sessions_purchased, sessions_completed, sessions_missed, amount_paid_cents, amount_outstanding_cents, payment_link_expires_at, archived_at, last_payment_update_at, updated_at";

export function winnipegToday(tz = "America/Winnipeg"): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** Everything entitlements.ts needs for several clients at once (the client list's service line). */
export async function loadEntitlementsMany(db: Db, clientIds: string[]): Promise<Map<string, Entitlements>> {
  const ids = [...new Set(clientIds)].filter(Boolean);
  const out = new Map<string, Entitlements>();
  if (!ids.length) return out;
  const nowIso = new Date().toISOString();
  const chunk = <T,>(arr: T[]) => {
    const parts: T[][] = [];
    for (let i = 0; i < arr.length; i += 150) parts.push(arr.slice(i, i + 150));
    return parts;
  };
  const read = async (fn: (part: string[]) => any): Promise<any[]> => {
    const rows: any[] = [];
    for (const part of chunk(ids)) {
      const { data, error } = await fn(part);
      if (error) throw new Error(error.message);
      rows.push(...(data ?? []));
    }
    return rows;
  };
  const [clients, sales, enrollments, sessions, handling, overrides] = await Promise.all([
    read((p) => db.from("clients").select("id, service_tier, status, archived, payment_status, timezone, user_id").in("id", p)),
    read((p) => db.from("purchase_records").select(`client_id, ${SALE_COLUMNS}`).in("client_id", p).is("archived_at", null)),
    read((p) =>
      db
        .from("coaching_package_enrollments")
        .select("id, client_id, sale_id, starts_on, contracted_price_cents, coaching_packages(slug, name, kind, features, included_calls, price_cents)")
        .in("client_id", p)
        .eq("status", "active"),
    ),
    read((p) => db.from("pt_sessions").select("client_id").in("client_id", p).eq("status", "Scheduled").gte("starts_at", nowIso).limit(5000)),
    read((p) => db.from("competition_handling").select("client_id, cancelled_at, completed_at, competitions(name, meet_date)").in("client_id", p)).catch(() => []),
    read((p) => db.from("client_access_overrides").select("id, client_id, mode, reason, ends_on, created_at").in("client_id", p).is("revoked_at", null)).catch(() => []),
  ]);
  const userIds = clients.map((c: any) => c.user_id).filter(Boolean);
  const premium = new Set<string>();
  if (userIds.length) {
    try {
      const { data: members } = await db.from("app_members").select("id, user_id").in("user_id", userIds);
      const byMember = new Map<string, string>((members ?? []).map((m: any) => [m.id, m.user_id]));
      if (byMember.size) {
        const { data } = await db
          .from("member_access")
          .select("member_id, expires_at")
          .in("member_id", [...byMember.keys()])
          .eq("access_level_key", "jf_premium")
          .eq("active", true);
        for (const r of data ?? []) if (!r.expires_at || Date.parse(r.expires_at) > Date.now()) premium.add(byMember.get(r.member_id)!);
      }
    } catch {
      /* premium is a service line only, never a grant */
    }
  }
  for (const c of clients) {
    const today = winnipegToday(c.timezone ?? "America/Winnipeg");
    const enr = enrollments.find((e: any) => e.client_id === c.id) ?? null;
    const input: EntitlementInput = {
      today,
      client: c,
      enrollment: enr
        ? {
            id: enr.id,
            sale_id: enr.sale_id,
            starts_on: enr.starts_on,
            contracted_price_cents: enr.contracted_price_cents,
            package: enr.coaching_packages
              ? { ...enr.coaching_packages, features: enr.coaching_packages.features ?? [], included_calls: enr.coaching_packages.included_calls ?? 0 }
              : null,
          }
        : null,
      sales: sales.filter((s: any) => s.client_id === c.id) as SaleLite[],
      futureSessions: sessions.filter((s: any) => s.client_id === c.id).length,
      handling: handling
        .filter((h: any) => h.client_id === c.id)
        .map((h: any) => ({ status: h.cancelled_at ? "cancelled" : h.completed_at ? "completed" : "active", competition_name: h.competitions?.name ?? null, meet_date: h.competitions?.meet_date ?? null })),
      premium: !!c.user_id && premium.has(c.user_id),
      override: (overrides.find((o: any) => o.client_id === c.id) as AccessOverride | undefined) ?? null,
    };
    out.set(c.id, buildEntitlements(input));
  }
  return out;
}

export async function loadEntitlements(db: Db, clientId: string): Promise<Entitlements | null> {
  return (await loadEntitlementsMany(db, [clientId])).get(clientId) ?? null;
}

export async function loadAutoFreeSettings(db: Db): Promise<AutoFreeSettings> {
  const { data } = await db.from("app_settings").select("value").eq("key", "access_auto_free").maybeSingle();
  return parseAutoFreeSettings(data?.value ?? null);
}

export async function logAccessEvent(db: Db, clientId: string, kind: string, detail: Record<string, unknown>, actor: string | null = null) {
  const { error } = await db.from("client_access_events").insert({ client_id: clientId, kind, detail, actor });
  if (error) console.warn("[entitlements] event not recorded", kind, error.message);
}

const CHANGE_COLUMNS = "id, client_id, kind, status, source, from_label, to_label, from_family, to_family, effective_at, note, created_at";

/** The automatic move to Free waiting on this client, if any. */
export async function pendingAutoFree(db: Db, clientId: string) {
  const { data } = await db
    .from("plan_changes")
    .select(CHANGE_COLUMNS)
    .eq("client_id", clientId)
    .eq("source", "system")
    .eq("kind", "end")
    .eq("status", "scheduled")
    .maybeSingle();
  return data ?? null;
}

/**
 * After paid access ended (a subscription Stripe ended, a term that ran out),
 * schedule the move to Free when nothing else covers coaching. Idempotent: an
 * open change of any kind (this one, or anything else in flight) leaves it alone.
 */
export async function scheduleAutoFreeIfDue(db: Db, clientId: string, trigger: string): Promise<"scheduled" | "kept" | "open" | "none"> {
  const [ent, settings] = await Promise.all([loadEntitlements(db, clientId), loadAutoFreeSettings(db)]);
  if (!ent) return "none";
  const today = winnipegToday();
  const d = autoFreeDecision(ent, settings, today);
  if (d.action === "keep") return "kept";
  const { data: open } = await db.from("plan_changes").select("id").eq("client_id", clientId).in("status", ["checkout", "processing", "awaiting_payment", "scheduled"]).limit(1);
  if (open?.length) return "open";
  const [{ data: client }, { data: free }, { data: enr }] = await Promise.all([
    db.from("clients").select("assigned_coach_id").eq("id", clientId).maybeSingle(),
    db.from("coaching_packages").select("id, name").eq("kind", "free").eq("status", "active").limit(1),
    db.from("coaching_package_enrollments").select("package_id, coaching_packages(name, kind)").eq("client_id", clientId).eq("status", "active").maybeSingle(),
  ]);
  const { data: row, error } = await db
    .from("plan_changes")
    .insert({
      client_id: clientId,
      kind: "end",
      status: "scheduled",
      source: "system",
      from_package_id: enr?.package_id ?? null,
      to_package_id: free?.[0]?.id ?? null,
      from_family: "coaching",
      to_family: "free",
      from_label: (enr?.coaching_packages?.name ?? ent.serviceLabel ?? "Coaching").slice(0, 120),
      to_label: free?.[0]?.name ?? "Free app",
      to_price_cents: 0,
      previous_coach_id: client?.assigned_coach_id ?? null,
      effective_at: `${d.effectiveOn}T15:00:00.000Z`,
      note: `Automatic: ${d.reason} (${trigger})`.slice(0, 1000),
    })
    .select("*")
    .single();
  if (error) {
    if (error.code === "23505") return "open";
    throw new Error(error.message);
  }
  await logAccessEvent(db, clientId, "auto_free_scheduled", { change_id: row.id, effective_on: d.effectiveOn, trigger, ended_on: ent.lastEndedOn });
  const { notifyPlanChange } = await import("@/lib/plans/plans.server");
  await notifyPlanChange(db, row, "scheduled");
  return "scheduled";
}

/** A due automatic move: read everything again now, then move them, or keep them and say why. */
export async function settleAutoFree(db: Db, row: { id: string; client_id: string }): Promise<"applied" | "kept"> {
  const [ent, settings] = await Promise.all([loadEntitlements(db, row.client_id), loadAutoFreeSettings(db)]);
  const d = ent ? autoFreeDecision(ent, settings, winnipegToday()) : ({ action: "keep", why: "inactive" } as const);
  if (d.action === "keep") {
    const note = `Kept: ${keepWords(d.why)}`;
    const { data } = await db.from("plan_changes").update({ status: "cancelled", note }).eq("id", row.id).eq("status", "scheduled").select("id");
    if (data?.length) await logAccessEvent(db, row.client_id, "auto_free_kept", { change_id: row.id, why: d.why });
    return "kept";
  }
  const { applyChange } = await import("@/lib/plans/plans.server");
  const res = await applyChange(db, row.id);
  if (res.applied) await logAccessEvent(db, row.client_id, "auto_free_applied", { change_id: row.id });
  return "applied";
}

/** The daily look: every coaching client whose paid access ran out since the cutover. */
export async function runAccessExpiryScan(db: Db): Promise<Record<string, number>> {
  const out = { checked: 0, scheduled: 0, kept: 0, open: 0, errors: 0 };
  const settings = await loadAutoFreeSettings(db);
  if (!settings.enabled) return out;
  const { data: clients, error } = await db
    .from("clients")
    .select("id")
    .eq("service_tier", "coaching")
    .or("archived.is.null,archived.eq.false")
    .not("status", "in", "(Deactivated,Deleted,Archived,Lead)")
    .limit(1000);
  if (error) throw new Error(error.message);
  const ids = (clients ?? []).map((c: any) => c.id);
  const ents = await loadEntitlementsMany(db, ids);
  const today = winnipegToday();
  for (const id of ids) {
    out.checked++;
    const e = ents.get(id);
    if (!e || autoFreeDecision(e, settings, today).action !== "schedule") continue;
    try {
      const r = await scheduleAutoFreeIfDue(db, id, "daily check");
      if (r === "scheduled") out.scheduled++;
      else if (r === "open") out.open++;
      else out.kept++;
    } catch (err) {
      out.errors++;
      console.error("[entitlements] scan failed for", id, err);
    }
  }
  return out;
}

/* ───────────────────────── the admin's overrides ───────────────────────── */

export async function setAccessOverride(
  db: Db,
  clientId: string,
  input: { mode: "complimentary" | "keep_access"; reason: string | null; endsOn: string | null; actor: string },
) {
  const now = new Date().toISOString();
  const { data: live } = await db.from("client_access_overrides").select("id, mode").eq("client_id", clientId).is("revoked_at", null).maybeSingle();
  if (live) {
    const { error } = await db.from("client_access_overrides").update({ revoked_at: now, revoked_by: input.actor }).eq("id", live.id).is("revoked_at", null);
    if (error) throw new Error(error.message);
  }
  const { data: row, error } = await db
    .from("client_access_overrides")
    .insert({ client_id: clientId, mode: input.mode, reason: input.reason, ends_on: input.endsOn, set_by: input.actor })
    .select("id")
    .single();
  if (error) throw new Error(error.code === "23505" ? "Their access was just changed. Refresh and try again." : error.message);
  await logAccessEvent(db, clientId, "override_set", { override_id: row.id, mode: input.mode, ends_on: input.endsOn, reason: input.reason, replaced: live?.id ?? null }, input.actor);
  // an automatic move waiting on them no longer applies
  const pending = await pendingAutoFree(db, clientId);
  if (pending) {
    const { data } = await db
      .from("plan_changes")
      .update({ status: "cancelled", note: `Kept: ${input.mode === "complimentary" ? "complimentary access" : "access kept by the admin"}`, cancelled_at: now })
      .eq("id", pending.id)
      .eq("status", "scheduled")
      .select("id");
    if (data?.length) await logAccessEvent(db, clientId, "auto_free_kept", { change_id: pending.id, why: "override" }, input.actor);
  }
  return { ok: true as const, id: row.id };
}

export async function endAccessOverride(db: Db, clientId: string, actor: string) {
  const { data } = await db
    .from("client_access_overrides")
    .update({ revoked_at: new Date().toISOString(), revoked_by: actor })
    .eq("client_id", clientId)
    .is("revoked_at", null)
    .select("id, mode");
  if (!data?.length) return { ok: true as const, ended: false };
  await logAccessEvent(db, clientId, "override_ended", { override_id: data[0].id, mode: data[0].mode }, actor);
  return { ok: true as const, ended: true };
}
