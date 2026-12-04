/**
 * Admin → My Voice: read / save the coach voice profile, per-client voice
 * settings, and a "Try it" sample. Also the server helper every generator
 * that writes as the coach uses to load the voice for a client.
 *
 * The voice is the owner's own (his private rules and examples): only the
 * business owner reads, saves or tries it (RLS: "Owner reads coach voice").
 * Any other coach sees only their own clients' settings here, and drafts for
 * them are written in a plain coach voice.
 */
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import {
  DEFAULT_VOICE,
  VOICE_LIST_KEYS,
  buildVoicePrompt,
  casualize,
  normalizeVoiceProfile,
  type VoiceAudience,
  type VoiceProfile,
} from "@/lib/coach-voice";

async function adminClient(): Promise<any> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  return supabaseAdmin as any;
}

async function isStaff(sb: any, userId: string): Promise<boolean> {
  const [{ data: a }, { data: c }] = await Promise.all([
    sb.rpc("has_role", { _user_id: userId, _role: "admin" }),
    sb.rpc("has_role", { _user_id: userId, _role: "coach" }),
  ]);
  return !!a || !!c;
}

/** Whether the caller is the business owner (with their two-step sign-in), asked through their own login. */
async function isOwner(sb: any, userId: string): Promise<boolean> {
  const { data } = await sb.rpc("is_business_owner", { _uid: userId });
  return data === true;
}

const OWNER_ONLY = "Only the owner can change how the app sounds as them.";

/** Server helper: the saved voice profile (defaults when none is saved). */
export async function loadCoachVoice(sb: any): Promise<VoiceProfile> {
  try {
    const { data } = await sb.from("coach_voice").select("profile").eq("id", true).maybeSingle();
    return normalizeVoiceProfile(data?.profile ?? {});
  } catch {
    return DEFAULT_VOICE;
  }
}

/**
 * Server helper: who the reply is for (guy / girl, nickname, edgy OK) and the
 * coach's private relationship with them as a tone line (only readable with a
 * staff or service-role session; RLS hides it from anyone else).
 */
export async function loadVoiceAudience(sb: any, clientId: string | null | undefined): Promise<VoiceAudience | null> {
  if (!clientId) return null;
  try {
    const [{ data }, rel] = await Promise.all([
      sb.from("clients").select("sex, voice_nickname, voice_edgy_ok").eq("id", clientId).maybeSingle(),
      import("@/lib/client-context/load.server").then((m) => m.loadRelationship(sb, clientId)).catch(() => null),
    ]);
    if (!data) return null;
    const { relationshipToneLine } = await import("@/lib/client-context/lifestyle");
    return { sex: data.sex ?? null, nickname: data.voice_nickname ?? null, edgyOk: !!data.voice_edgy_ok, relationship: relationshipToneLine(rel) };
  } catch {
    return null;
  }
}

/** Server helper: the full voice block for a prompt about one client. */
export async function voicePromptForClient(sb: any, clientId: string | null | undefined): Promise<string> {
  const [profile, audience] = await Promise.all([loadCoachVoice(sb), loadVoiceAudience(sb, clientId)]);
  return buildVoicePrompt(profile, audience);
}

const listSchema = z.array(z.string().max(120)).max(200);
const profileSchema = z.object({
  rules: z.string().max(6000),
  examples: z.array(z.string().max(2000)).max(20),
  ...Object.fromEntries(VOICE_LIST_KEYS.map((k) => [k, listSchema])),
});

export type ClientVoiceRow = {
  id: string;
  full_name: string;
  sex: string | null;
  voice_nickname: string | null;
  voice_edgy_ok: boolean;
};

export const getCoachVoiceFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    if (!(await isStaff(context.supabase, context.userId))) throw new Error("Coach access required");
    const owner = await isOwner(context.supabase, context.userId);
    const sb = await adminClient();
    const [{ data: row }, { data: clients }] = await Promise.all([
      owner ? sb.from("coach_voice").select("profile, updated_at").eq("id", true).maybeSingle() : Promise.resolve({ data: null }),
      // The client list through the caller's own login: a coach sees their own clients, the admin everyone.
      (context.supabase as any)
        .from("clients")
        .select("id, full_name, sex, voice_nickname, voice_edgy_ok")
        .eq("archived", false)
        .order("full_name", { ascending: true })
        .limit(500),
    ]);
    return {
      owner,
      // the owner's private voice never leaves the server for anyone else
      profile: owner ? normalizeVoiceProfile(row?.profile ?? {}) : null,
      defaults: owner ? DEFAULT_VOICE : null,
      updatedAt: owner ? ((row?.updated_at as string | null) ?? null) : null,
      clients: (clients ?? []) as ClientVoiceRow[],
    };
  });

export const saveCoachVoiceFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ profile: profileSchema }).parse(d))
  .handler(async ({ data, context }) => {
    if (!(await isOwner(context.supabase, context.userId))) throw new Error(OWNER_ONLY);
    const sb = await adminClient();
    const profile = normalizeVoiceProfile(data.profile);
    const { error } = await sb
      .from("coach_voice")
      .upsert({ id: true, profile, updated_at: new Date().toISOString(), updated_by: context.userId }, { onConflict: "id" });
    if (error) throw new Error(error.message);
    return { profile };
  });

export const saveClientVoiceFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        clientId: z.string().uuid(),
        sex: z.enum(["male", "female", "unspecified"]).nullable().optional(),
        nickname: z.string().max(40).nullable().optional(),
        edgyOk: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    if (!(await isStaff(context.supabase, context.userId))) throw new Error("Coach access required");
    const { staffCanReachClient } = await import("@/lib/staff-client-access.server");
    if (!(await staffCanReachClient(context.supabase, context.userId, data.clientId))) throw new Error("Client not found.");
    const sb = await adminClient();
    const patch: Record<string, unknown> = {};
    if (data.sex !== undefined) patch.sex = data.sex;
    if (data.nickname !== undefined) patch.voice_nickname = data.nickname?.trim() || null;
    if (data.edgyOk !== undefined) patch.voice_edgy_ok = data.edgyOk;
    if (!Object.keys(patch).length) return { ok: true };
    const { error } = await sb.from("clients").update(patch).eq("id", data.clientId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const VOICE_SCENARIOS = {
  great_week: "Weekly check-in: overall week 5/5, training 5/5, nutrition 5/5, all 4 planned workouts done, bench top set moved fast, sleep good, no issues. Goal next week: keep it rolling.",
  pr_week: "Weekly check-in: hit a 15lb squat PR (new top set 405 x 2), all 4 workouts done, nutrition 4/5, sleep 7–8 hrs. Biggest win: the squat PR.",
  rough_week: "Weekly check-in: overall week 2/5, 2 of 4 workouts done, nutrition 2/5, stress high from work, sleep 5–6 hrs, hunger high at night. Asked for help with evening snacking.",
  pain: "Weekly check-in: 3 of 4 workouts done, training 3/5, flagged pain: left knee hurts on squats below parallel and on lunges, fine on deadlifts. Nutrition 4/5.",
} as const;
export type VoiceScenario = keyof typeof VOICE_SCENARIOS;

/** "Try it": write one sample reply with the (unsaved) profile, for tuning. */
export const tryCoachVoiceFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        profile: profileSchema,
        scenario: z.enum(Object.keys(VOICE_SCENARIOS) as [VoiceScenario, ...VoiceScenario[]]),
        clientId: z.string().uuid().nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    if (!(await isOwner(context.supabase, context.userId))) throw new Error(OWNER_ONLY);
    if (data.clientId) {
      const { staffCanReachClient } = await import("@/lib/staff-client-access.server");
      if (!(await staffCanReachClient(context.supabase, context.userId, data.clientId))) throw new Error("Client not found.");
    }
    // a sample written for one client's tone profile reads that client's record: only with their permission
    if (data.clientId) await (await import("@/lib/ai-consent/consent.server")).requireClientAiConsent(data.clientId);
    const sb = await adminClient();
    const profile = normalizeVoiceProfile(data.profile);
    const audience = await loadVoiceAudience(sb, data.clientId ?? null);
    // the coach_write route (routing.ts): GPT-5 mini, then GPT-5.5, on the OpenAI key
    const { askRoute } = await import("@/lib/ai/route-call.server");
    const result = await askRoute("coach_write", {
      system: [
        "You write the coach's reply to a client check-in. Reply with the message text only, nothing else.",
        buildVoicePrompt(profile, audience),
      ].join("\n\n"),
      prompt: `CHECK-IN:\n${VOICE_SCENARIOS[data.scenario as VoiceScenario]}\n\nWrite the reply.`,
      timeoutMs: 40_000,
    }, { sb, scope: data.clientId ? { clientId: data.clientId } : { userId: context.userId } });
    return { text: casualize(result.text ?? "") };
  });
