import { createServerFn } from "@tanstack/react-start";
import { setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { assertWorkChat, linkedStaffFor } from "@/lib/linked-inbox.server";
import type { StoredAnalysis, VelocityJob } from "./queries";
import type { LoggedSet } from "./verdict";
import type { StoredPose } from "./pose/pose-queries";

const accessSchema = z.object({
  clientId: z.string().uuid(),
  messageId: z.string().uuid(),
  videoId: z.string().uuid(),
});
export type LinkedVideoAccess = z.infer<typeof accessSchema>;

async function authorizedVideo(context: Parameters<typeof linkedStaffFor>[0], data: LinkedVideoAccess) {
  setResponseHeader("Cache-Control", "private, no-store");
  await linkedStaffFor(context);
  const db = (await import("@/integrations/supabase/client.server")).supabaseAdmin;
  await assertWorkChat(db, data.clientId);
  const [message, video] = await Promise.all([
    db.from("messages").select("attachments").eq("id", data.messageId).eq("client_id", data.clientId)
      .is("deleted_at", null).in("delivery_status", ["sent", "sending"]).maybeSingle(),
    db.from("pl_set_videos").select("result_id").eq("id", data.videoId).eq("client_id", data.clientId)
      .is("deleted_at", null).maybeSingle(),
  ]);
  const attachments = message.data?.attachments;
  if (message.error || video.error || !video.data || !Array.isArray(attachments) ||
      !attachments.some((attachment: any) => attachment?.type === "video" && attachment?.set_video?.id === data.videoId))
    throw new Error("This video is unavailable in the conversation");
  return { db, resultId: video.data.result_id };
}

export const readLinkedVideo = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => accessSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { db, resultId } = await authorizedVideo(context, data);
    const q = db as any;
    const [analysis, job, set] = await Promise.all([
      q.from("pl_set_video_analyses").select("*").eq("set_video_id", data.videoId).maybeSingle(),
      q.from("set_velocity_jobs").select("status,enabled,worker,stage,available_at,server_attempts,error")
        .eq("set_video_id", data.videoId).maybeSingle(),
      resultId ? q.from("pl_row_results")
        .select("actual_reps,actual_load_kg,is_bodyweight,mean_concentric_velocity_mps,velocity_source,velocity_quality,velocity_set_video_id,velocity_excluded,velocity_selected_video_id")
        .eq("id", resultId).eq("client_id", data.clientId).maybeSingle() : Promise.resolve({ data: null, error: null }),
    ]);
    if (analysis.error || job.error || set.error) throw new Error("Could not load the analysis");
    return {
      analysis: analysis.data as StoredAnalysis | null,
      job: job.data as VelocityJob | null,
      set: set.data as (LoggedSet & { velocity_excluded: boolean; velocity_selected_video_id: string | null }) | null,
    };
  });

export const readLinkedVideoPose = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => accessSchema.parse(input))
  .handler(async ({ data, context }): Promise<StoredPose | null> => {
    const { db } = await authorizedVideo(context, data);
    const pose = await (db as any).from("pl_set_video_poses")
      .select("status,window_start,window_end,window_whole,clip_seconds,track,engine,updated_at")
      .eq("set_video_id", data.videoId).maybeSingle();
    if (pose.error) throw new Error("Could not load the technique analysis");
    const row = pose.data;
    if (!row) return null;
    return {
      status: row.status, track: row.track, engine: row.engine, updated_at: row.updated_at,
      window: row.window_start != null && row.window_end != null
        ? { start: +row.window_start, end: +row.window_end, whole: !!row.window_whole,
            duration: row.clip_seconds == null ? null : +row.clip_seconds }
        : null,
    };
  });

export const saveLinkedVideoAnalysis = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => accessSchema.extend({
    result: z.object({ engine: z.string(), reps: z.array(z.unknown()).max(150), units: z.enum(["px", "mm"]) }).passthrough(),
    expected: z.string().datetime({ offset: true }).nullable(),
  }).parse(input))
  .handler(async ({ data, context }) => {
    const { db, resultId } = await authorizedVideo(context, data);
    const q = db as any;
    const { data: set, error: setError } = resultId
      ? await q.from("pl_row_results").select("actual_reps").eq("id", resultId).eq("client_id", data.clientId).maybeSingle()
      : { data: null, error: null };
    if (setError) throw new Error("Could not verify the logged set");
    const { forVelocityWriteback } = await import("./writeback");
    const result = forVelocityWriteback(data.result, set?.actual_reps);
    const { data: saved, error } = await q.rpc("velocity_analysis_commit", {
      _video: data.videoId, _result: result, _expected: data.expected,
    });
    if (error || !saved) throw new Error(error?.message ?? "A newer read was kept. Open it again.");
  });

export const changeLinkedVideo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => accessSchema.extend({
    action: z.enum(["retry", "enable", "disable", "include", "exclude", "include_set", "exclude_set", "select", "edit", "restore"]),
    value: z.number().positive().max(3.5).optional(),
    history: z.string().uuid().optional(),
    reason: z.string().max(240).optional(),
  }).parse(input))
  .handler(async ({ data, context }) => {
    const { db } = await authorizedVideo(context, data);
    const q = db as any;
    const result = ["retry", "enable", "disable"].includes(data.action)
      ? await q.rpc("velocity_job_retry", { _video: data.videoId, _enabled: data.action !== "disable" })
      : await q.rpc("velocity_control", {
          _video: data.videoId, _action: data.action,
          _value: data.value ?? null, _history: data.history ?? null, _reason: data.reason ?? null,
        });
    if (result.error) throw new Error(result.error.message);
  });

export const readLinkedVideoHistory = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input) => accessSchema.parse(input))
  .handler(async ({ data, context }) => {
    const { db } = await authorizedVideo(context, data);
    const history = await (db as any).from("set_velocity_history")
      .select("id,happened_at,operation,reason,after_value").eq("subject_id", data.videoId)
      .eq("client_id", data.clientId).eq("subject_kind", "analysis").order("happened_at", { ascending: false }).limit(30);
    if (history.error) throw new Error("Could not load analysis history");
    return history.data as any[];
  });
