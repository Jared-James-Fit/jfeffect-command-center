/**
 * The automatic move to Free (entitlements.ts autoFreeDecision): schedule it
 * once paid access ended, settle it on its day, and the daily scan. Apart from
 * entitlements.server.ts because it reaches the plan engine (plans.server.ts),
 * which the light loaders used by the client list and Cleo's brief must not.
 * Server-only.
 */
import { autoFreeDecision, keepWords } from "./entitlements";
import { loadAutoFreeSettings, loadEntitlements, loadEntitlementsMany, logAccessEvent, winnipegToday } from "./entitlements.server";

type Db = any;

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
export async function settleAutoFree(db: Db, row: { id: string; client_id: string; status: string }): Promise<"applied" | "kept" | "pending"> {
  const [ent, settings] = await Promise.all([loadEntitlements(db, row.client_id), loadAutoFreeSettings(db)]);
  const d = ent ? autoFreeDecision(ent, settings, winnipegToday()) : ({ action: "keep", why: "inactive" } as const);
  // Once this job changed the tier, finish its grants. Otherwise a renewal or hold still wins on retry.
  const completingMove = row.status === "processing" && ent?.tier === "self_serve" && !ent.inactive;
  if (!completingMove && d.action === "keep") {
    const note = `Kept: ${keepWords(d.why)}`;
    const { data, error } = await db.from("plan_changes").update({ status: "cancelled", note }).eq("id", row.id).eq("status", row.status).select("id");
    if (error) throw new Error(error.message);
    if (data?.length) await logAccessEvent(db, row.client_id, "auto_free_kept", { change_id: row.id, why: d.why });
    return "kept";
  }
  const { applyChange } = await import("@/lib/plans/plans.server");
  return (await applyChange(db, row.id)).applied ? "applied" : "pending";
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



/** A billing change ends its own grant. Separately purchased services and access overrides still count. */
export async function hasIndependentCoaching(db: Db, clientId: string, endedSaleId: string) {
  const ent = await loadEntitlements(db, clientId);
  return !!ent && (ent.override?.active || ent.grants.some((grant) =>
    grant.kind !== "package" && grant.saleId !== endedSaleId,
  ));
}
