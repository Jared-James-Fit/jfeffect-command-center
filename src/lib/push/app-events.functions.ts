/**
 * Client-callable trigger for "important event" pushes whose underlying write
 * happens in the browser (lift videos, comments, reviews, forms, targets).
 * The caller only names the event + the record; the server re-reads the
 * record and checks the caller actually did it before anything is sent.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { NUTRITION_REQUEST_FORM_ID } from "@/lib/nutrition-request";

/** Automatic Nutrition Update plans: at most one per client in this long. */
const AUTO_PLAN_GAP_MS = 24 * 60 * 60 * 1000;

const Input = z.object({
  event: z.enum([
    "form_submitted",
    "lift_video_uploaded",
    "client_lift_comment",
    "lift_reviewed",
    "checkin_reviewed",
    "nutrition_targets_updated",
    "community_coach_recognition",
    "community_activity",
    "health_updated",
  ]),
  /** Record id (submission / video / comment / review / community post), or client id for targets. */
  id: z.string().uuid(),
});

export const notifyAppEventFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((i: unknown) => Input.parse(i))
  .handler(async ({ data, context }) => {
    const { userId, supabase } = context;
    const { supabaseAdmin: sb } = await import("@/integrations/supabase/client.server");
    const { notifyAppEvent } = await import("@/lib/push/app-events.server");
    const db = sb as any;

    const clientUserId = async (clientId: string) =>
      ((await db.from("clients").select("user_id").eq("id", clientId).maybeSingle()).data?.user_id ?? null) as string | null;
    const isStaff = async () => {
      const [{ data: a }, { data: c }] = await Promise.all([
        (supabase as any).rpc("has_role", { _user_id: userId, _role: "admin" }),
        (supabase as any).rpc("has_role", { _user_id: userId, _role: "coach" }),
      ]);
      return !!a || !!c;
    };

    // Crew activity: whatever this person just caused (claimed once, by them).
    if (data.event === "community_activity") {
      const { pushCommunityActivity } = await import("@/lib/push/community-push.server");
      return pushCommunityActivity(sb, userId);
    }

    let clientId: string | null = null;
    let sourceId = data.id;
    /** Already told about the same thing another way (a meeting's coach), so not twice. */
    let exclude: string[] = [];

    switch (data.event) {
      case "form_submitted": {
        const { data: s } = await db.from("nf_submissions").select("client_id, form_id, status").eq("id", data.id).maybeSingle();
        if (!s || s.status === "in_progress") return { skipped: true };
        if ((await clientUserId(s.client_id)) !== userId) return { skipped: true };
        // A Nutrition Update Request: the coach hears it's in right now, then
        // the AI targets and meal plan are written here (never on the phone,
        // which can close or miss a file after a publish), with "plan ready" after.
        // What a powerlifting form says about their classes goes on their competition profile (only what it asked).
        {
          const { syncCompetitionProfile } = await import("@/lib/competition-profile.server");
          await syncCompetitionProfile(db, data.id);
        }
        if (s.form_id === NUTRITION_REQUEST_FORM_ID) {
          // a meeting that asked for it shows the answers; "Nutrition update from" already tells the coach
          try {
            const { notifyMeetingFormAnswered } = await import("@/lib/coaching-sessions/forms.ops.server");
            await notifyMeetingFormAnswered(db, data.id, { actorUserId: userId, push: false });
          } catch (e) {
            console.warn("[meeting forms] couldn't settle", e);
          }
          await notifyAppEvent(sb, "nutrition_submitted", { clientId: s.client_id, sourceId: data.id, actorUserId: userId });
          // One automatic plan per client a day: a phone can send any number of
          // submissions, and each plan is a top-tier AI run. A second one the
          // same day is written when the coach opens it (the panel writes a
          // missing plan itself).
          const { data: recentPlan } = await sb
            .from("nutrition_ai_plans")
            .select("id")
            .eq("client_id", s.client_id)
            .neq("submission_id", data.id)
            .gte("created_at", new Date(Date.now() - AUTO_PLAN_GAP_MS).toISOString())
            .limit(1);
          if (recentPlan && recentPlan.length) return { skipped: true, reason: "plan_recent" as const };
          const { startNutritionPlan } = await import("@/lib/nutrition-ai-plans.server");
          return startNutritionPlan(sb, data.id);
        }
        // A Competition Calendar + Strategy form: kept as a structured plan for the coach to approve
        // (it never changes a program by itself). A failure here never stops the coach hearing it's in.
        try {
          const { recordCompetitionPlan } = await import("@/lib/competition-plan.server");
          await recordCompetitionPlan(db, data.id);
        } catch (e) {
          console.error("[competition plan] couldn't record", e);
        }
        // A form a meeting asked for: its coach hears it from the meeting (once per link, opening it),
        // and the generic "Form from" push leaves them out so nobody is told twice.
        try {
          const { notifyMeetingFormAnswered } = await import("@/lib/coaching-sessions/forms.ops.server");
          exclude = (await notifyMeetingFormAnswered(db, data.id, { actorUserId: userId })).notified;
        } catch (e) {
          console.warn("[meeting forms] couldn't notify", e);
        }
        clientId = s.client_id;
        break;
      }
      case "lift_video_uploaded": {
        const { data: v } = await db.from("lift_videos").select("client_id, batch_id").eq("id", data.id).maybeSingle();
        if (!v || (await clientUserId(v.client_id)) !== userId) return { skipped: true };
        clientId = v.client_id;
        // A batch upload = one push.
        if (v.batch_id) sourceId = v.batch_id;
        break;
      }
      case "client_lift_comment":
      case "lift_reviewed": {
        const { data: c } = await db
          .from("lift_video_comments")
          .select("client_id, author_id, author_role, is_internal_note")
          .eq("id", data.id).maybeSingle();
        if (!c || c.is_internal_note || c.author_id !== userId) return { skipped: true };
        const wantRole = data.event === "lift_reviewed" ? "admin" : "client";
        if (c.author_role !== wantRole) return { skipped: true };
        clientId = c.client_id;
        break;
      }
      case "checkin_reviewed": {
        const { data: r } = await db
          .from("manual_check_in_reviews")
          .select("client_id, coach_user_id, notify_client")
          .eq("id", data.id).maybeSingle();
        if (!r || r.coach_user_id !== userId || r.notify_client === false) return { skipped: true };
        clientId = r.client_id;
        break;
      }
      case "community_coach_recognition": {
        // Staff only, on a post that is actually shared, and only if this
        // person really reacted or commented on it (the caller just names the post).
        if (!(await isStaff())) return { skipped: true };
        const { data: p } = await db.from("community_posts").select("client_id, visibility, author_user_id").eq("id", data.id).maybeSingle();
        // shared with others: the crew, a private account's followers, or Close friends (never coach-only / only me)
        if (!p || !["community", "followers", "close_friends"].includes(p.visibility) || p.author_user_id === userId) return { skipped: true };
        const [{ count: reacted }, { count: commented }] = await Promise.all([
          db.from("community_reactions").select("post_id", { count: "exact", head: true }).eq("post_id", data.id).eq("user_id", userId),
          db.from("community_comments").select("id", { count: "exact", head: true }).eq("post_id", data.id).eq("author_user_id", userId),
        ]);
        if (!reacted && !commented) return { skipped: true };
        clientId = p.client_id;
        break;
      }
      case "health_updated": {
        // A client added or changed something in their health profile (Account → Health & injuries).
        const { data: it } = await db.from("client_health_items").select("client_id, source").eq("id", data.id).maybeSingle();
        if (!it || it.source !== "client" || (await clientUserId(it.client_id)) !== userId) return { skipped: true };
        clientId = it.client_id;
        // one push per client a day at most (the rate limit collapses a burst of edits)
        sourceId = `${it.client_id}:${new Date().toISOString().slice(0, 10)}`;
        break;
      }
      case "nutrition_targets_updated": {
        // Staff, and a client they can reach (the admin, or the client's own coach): it posts in their chat as the caller.
        const { staffCanReachClient } = await import("@/lib/staff-client-access.server");
        if (!(await staffCanReachClient(supabase, userId, data.id))) return { skipped: true };
        clientId = data.id;
        // The update lands in their chat as a message with the plan's card (once per plan version).
        const { postPlanMessage } = await import("@/lib/nutrition-targets/plan-message.server");
        const posted = await postPlanMessage(sb, { clientId: data.id, actorUserId: userId });
        // a save the client wouldn't notice (or one already announced) sends no push either
        if (posted.reason === "no_change" || posted.reason === "already_sent") return { skipped: true };
        // One per client per day at most (rate limit inside handles bursts).
        sourceId = `${data.id}:${new Date().toISOString().slice(0, 10)}`;
        break;
      }
    }
    if (!clientId) return { skipped: true };
    return notifyAppEvent(sb, data.event, { clientId, sourceId, actorUserId: userId, exclude });
  });

/** Fire-and-forget helper for client code — a push must never block the UI. */
export function fireAppEvent(event: z.infer<typeof Input>["event"], id: string | null | undefined) {
  if (!id) return;
  void notifyAppEventFn({ data: { event, id } }).catch(() => {});
}
