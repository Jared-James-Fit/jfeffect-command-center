/**
 * What Support Cleo knows about the person it's answering (Dec 12 2026): their
 * own account, program, training, league, bodyweight, nutrition and billing,
 * as short plain lines for the prompt. Read with the service role but only ever
 * for the thread's own person, and only after their AI permission was checked
 * (cleo-support.server.ts calls this after `userAllowsAi`). Each section stands
 * alone: one that can't be read is left out, never guessed. Server only.
 */
import { readClientBilling } from "@/lib/my-billing.functions";
import { AT_HOME_BACKUP_SESSIONS_KEY } from "@/lib/at-home-backup";

type Db = any;

export type AccountFactsInput = { clientId: string | null; userId: string | null; memberId: string | null };

const money = (cents: number | null | undefined, currency = "CAD") =>
  cents == null ? null : `${(cents / 100).toFixed(2)} ${String(currency || "CAD").toUpperCase()}`;

async function section(name: string, read: () => Promise<string[]>): Promise<string[]> {
  try {
    const lines = (await read()).filter(Boolean);
    return lines.length ? [`${name}:`, ...lines.map((l) => `- ${l}`)] : [];
  } catch (e) {
    console.warn(`[support] account facts: ${name} unreadable`, (e as Error)?.message);
    return [];
  }
}

export async function readAccountFacts(admin: Db, who: AccountFactsInput, now = new Date()): Promise<string> {
  const today = now.toISOString().slice(0, 10);
  const { clientId, userId } = who;
  const out: string[][] = await Promise.all([
    section("Account", async () => {
      if (!clientId) return [];
      const { data: c } = await admin
        .from("clients")
        .select("service_tier, preferred_weight_unit, timezone, account_created_at, bodyweight_goal_type, bodyweight_goal_value, bodyweight_goal_unit, bodyweight_goal_date")
        .eq("id", clientId)
        .maybeSingle();
      if (!c) return [];
      return [
        `Plan: ${c.service_tier === "coaching" ? "coaching client (has a coach who writes their program)" : "JF Effect app member (self-serve, no coach)"}`,
        c.preferred_weight_unit ? `Units: ${c.preferred_weight_unit}` : "",
        c.account_created_at ? `Joined: ${String(c.account_created_at).slice(0, 10)}` : "",
        c.bodyweight_goal_value ? `Bodyweight goal: ${c.bodyweight_goal_type ?? ""} ${c.bodyweight_goal_value} ${c.bodyweight_goal_unit ?? ""}${c.bodyweight_goal_date ? ` by ${c.bodyweight_goal_date}` : ""}`.replace(/\s+/g, " ") : "",
      ];
    }),
    section("App membership", async () => {
      if (!who.memberId) return [];
      const [{ data: m }, { data: access }] = await Promise.all([
        admin
          .from("app_members")
          .select("account_type, access_start_date, access_end_date, current_period_end, cancel_at, cancelled_at, in_grace, last_invoice_status")
          .eq("id", who.memberId)
          .maybeSingle(),
        admin.from("member_access").select("access_level_key, expires_at").eq("member_id", who.memberId).eq("active", true),
      ]);
      if (!m) return [];
      return [
        `Account type: ${m.account_type ?? "member"}`,
        access?.length ? `Access: ${access.map((a: any) => `${a.access_level_key}${a.expires_at ? ` until ${String(a.expires_at).slice(0, 10)}` : ""}`).join(", ")}` : "",
        m.current_period_end ? `Current period ends ${String(m.current_period_end).slice(0, 10)}` : "",
        m.cancel_at ? `Set to cancel on ${String(m.cancel_at).slice(0, 10)}` : "",
        m.cancelled_at ? `Cancelled ${String(m.cancelled_at).slice(0, 10)}` : "",
        m.in_grace ? "Payment is in a grace period (last payment didn't go through)" : "",
        m.last_invoice_status ? `Last invoice: ${m.last_invoice_status}` : "",
      ];
    }),
    section("Program", async () => {
      if (!clientId) return [];
      const { data: blocks } = await admin
        .from("pl_blocks")
        .select("id, name, start_date, end_date, weeks, status, goal, training_focus, source_template_block_key")
        .eq("client_id", clientId)
        .eq("archived", false)
        .order("start_date", { ascending: false })
        .limit(6);
      const programs = (blocks ?? []).filter((b: any) => b.source_template_block_key !== AT_HOME_BACKUP_SESSIONS_KEY);
      const running = programs.filter((b: any) => (!b.end_date || b.end_date >= today) && b.status !== "completed");
      const lines = running.slice(0, 2).map((b: any) =>
        `Running: "${b.name}"${b.start_date ? `, ${b.start_date} to ${b.end_date ?? "open"}` : ""}${b.weeks ? `, ${b.weeks} weeks` : ""}${b.goal ? `, goal: ${b.goal}` : ""}${b.training_focus ? `, focus: ${b.training_focus}` : ""}`,
      );
      if (!running.length) lines.push(programs.length ? `No program running now. Last one: "${programs[0].name}" (ended ${programs[0].end_date ?? "?"})` : "No program yet");
      const { data: next } = await admin
        .from("pl_scheduled_workouts")
        .select("scheduled_date, source_day_id")
        .eq("client_id", clientId)
        .gte("scheduled_date", today)
        .order("scheduled_date")
        .limit(3);
      if (next?.length) {
        const { data: days } = await admin.from("pl_days").select("id, title").in("id", next.map((n: any) => n.source_day_id));
        const title = new Map((days ?? []).map((d: any) => [d.id, d.title]));
        lines.push(`Next workouts: ${next.map((n: any) => `${n.scheduled_date} ${title.get(n.source_day_id) ?? "workout"}`).join("; ")}`);
      }
      return lines;
    }),
    section("Training (last 30 days)", async () => {
      if (!clientId) return [];
      const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
      const { data: rows } = await admin
        .from("pl_day_completions")
        .select("completed_at, day_id, logged_sets_count, required_sets_count, session_rating, session_weight_total, session_weight_unit, actual_duration_min")
        .eq("client_id", clientId)
        .not("completed_at", "is", null)
        .gte("completed_at", since)
        .order("completed_at", { ascending: false })
        .limit(40);
      const done = rows ?? [];
      if (!done.length) return ["No workouts finished in the last 30 days"];
      const { data: days } = await admin.from("pl_days").select("id, title").in("id", [...new Set(done.map((r: any) => r.day_id))].slice(0, 40));
      const title = new Map((days ?? []).map((d: any) => [d.id, d.title]));
      const sets = done.reduce((s: number, r: any) => s + (r.logged_sets_count ?? 0), 0);
      return [
        `${done.length} workouts finished, ${sets} sets logged`,
        `Recent: ${done.slice(0, 6).map((r: any) => `${String(r.completed_at).slice(0, 10)} ${title.get(r.day_id) ?? "workout"} (${r.logged_sets_count ?? 0}/${r.required_sets_count ?? "?"} sets${r.session_rating ? `, rated ${r.session_rating}` : ""})`).join("; ")}`,
      ];
    }),
    section("Performance League (this month)", async () => {
      if (!clientId) return [];
      // the league's own month (league_month_bounds, America/Winnipeg) when no month is given
      const { data } = await admin.rpc("league_month_scores", { _now: now.toISOString() });
      const all = (data ?? []) as any[];
      const me = all.find((r) => r.client_id === clientId);
      if (!me) return ["Not on this month's board yet (finish a workout to join)"];
      return [
        `Rank ${me.rank} of ${all.length}, ${me.total_points} points, ${me.workouts_completed} workouts counted, ${me.qualified ? "qualified" : `not qualified yet (${me.needed_workouts ?? "?"} workouts needed)`}`,
        `Breakdown: workouts ${me.workout_points ?? 0}, logging ${me.logging_points ?? 0}, bodyweight ${me.bodyweight_points ?? 0}, community ${me.community_points ?? 0}, records ${me.improvement_points ?? 0}`,
      ];
    }),
    section("Bodyweight", async () => {
      if (!userId) return [];
      const { data } = await admin
        .from("progress_bodyweight")
        .select("logged_date, weight_value, weight_unit")
        .eq("user_id", userId)
        .order("logged_date", { ascending: false })
        .limit(30);
      const rows = data ?? [];
      if (!rows.length) return ["None logged"];
      const latest = rows[0];
      const oldest = rows[rows.length - 1];
      const change = Number(latest.weight_value) - Number(oldest.weight_value);
      return [
        `Latest ${latest.weight_value} ${latest.weight_unit} on ${latest.logged_date}`,
        rows.length > 1 ? `Change since ${oldest.logged_date}: ${change > 0 ? "+" : ""}${change.toFixed(1)} ${latest.weight_unit} over ${rows.length} entries` : "",
      ];
    }),
    section("Nutrition targets", async () => {
      const lines: string[] = [];
      if (who.memberId) {
        const { data: t } = await admin
          .from("member_nutrition_targets")
          .select("calories, protein_g, carbs_g, fat_g, water_ml, goal")
          .eq("member_id", who.memberId)
          .eq("active", true)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (t) lines.push(`${t.calories ?? "?"} kcal, protein ${t.protein_g ?? "?"} g, carbs ${t.carbs_g ?? "?"} g, fat ${t.fat_g ?? "?"} g${t.water_ml ? `, water ${t.water_ml} ml` : ""}${t.goal ? ` (goal: ${t.goal})` : ""}`);
      }
      if (clientId && !lines.length) {
        const { data: t } = await admin
          .from("nutrition_targets")
          .select("goal, phase, status, water, next_due_date")
          .eq("client_id", clientId)
          .eq("visible_to_client", true)
          .order("created_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (t) lines.push(`Coach's plan: goal ${t.goal ?? "?"}, phase ${t.phase ?? "?"}, status ${t.status ?? "?"}${t.next_due_date ? `, next update ${t.next_due_date}` : ""}. Exact daily numbers are on the Nutrition page`);
      }
      return lines.length ? lines : ["No targets set"];
    }),
    section("Billing", async () => {
      if (!clientId) return [];
      const b = await readClientBilling(admin, clientId);
      const lines: string[] = [];
      for (const s of (b.sales as any[]).slice(0, 4)) {
        lines.push(
          `${s.offer_name ?? "Purchase"}: ${s.purchase_status_v2 ?? s.status ?? "on file"}${s.payment_status ? `, payment ${s.payment_status}` : ""}${s.is_recurring ? ", recurring" : ""}${s.next_billing_date ? `, next charge ${s.next_billing_date}` : ""}${s.cancel_at_period_end ? ", set to cancel at period end" : ""}${s.amount_outstanding_cents ? `, outstanding ${money(s.amount_outstanding_cents, s.currency)}` : ""}`,
        );
      }
      for (const p of (b.ledger as any[]).slice(0, 3)) {
        lines.push(`${p.txn_type === "refund" ? "Refund" : "Payment"} ${p.transaction_date ?? ""}: ${money(p.amount_minor ?? null, p.currency) ?? "?"}${p.method ? ` by ${p.method}` : ""}`);
      }
      return lines.length ? lines : ["No purchases or payments on file (free app)"];
    }),
  ]);
  const lines = out.flat();
  return lines.length ? [`Today: ${today}`, ...lines].join("\n") : "";
}
