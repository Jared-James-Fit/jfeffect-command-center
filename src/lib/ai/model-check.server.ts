/**
 * Which AI models this deployment can really reach, checked live (never assumed):
 * OpenAI directly (OPENAI_API_KEY) and Anthropic (ANTHROPIC_API_KEY, when set).
 * The Lovable AI gateway is gone (Dec 2026): `keys.lovable` is always false and
 * `lists.gateway` says so, kept only so stored checks and the admin panel read the same.
 * Lists each provider's models, sends a tiny prompt to each candidate (latency, error),
 * and checks that OpenAI's background mode works (a long run that no request has to
 * wait on). Server only; no key ever leaves it.
 */

type Probe = { provider: string; model: string; ok: boolean; ms: number; reply?: string; error?: string; note?: string };
export type ModelCheck = {
  at: string;
  keys: { lovable: boolean; openai: boolean; anthropic: boolean };
  lists: { gateway: string[] | string; openai: string[] | string; anthropic: string[] | string | null };
  probes: Probe[];
  background: Probe | null;
};

const PROMPT = 'Reply with exactly this JSON and nothing else: {"ok":true}';

async function timed<T>(f: () => Promise<T>): Promise<{ v?: T; e?: string; ms: number }> {
  const t0 = Date.now();
  try {
    return { v: await f(), ms: Date.now() - t0 };
  } catch (err: any) {
    return { e: String(err?.message ?? err).slice(0, 300), ms: Date.now() - t0 };
  }
}

async function getJson(url: string, headers: Record<string, string>, body?: unknown, timeoutMs = 60_000): Promise<any> {
  const res = await fetch(url, { method: body ? "POST" : "GET", headers: { "Content-Type": "application/json", ...headers }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  if (!res.ok) throw new Error(`${res.status} ${text.slice(0, 240)}`);
  return text ? JSON.parse(text) : {};
}

const wanted = (id: string) => /gpt-5|gpt-6|gpt-4\.1|^o\d|o\d-|claude|gemini/i.test(id);

export async function checkModels(opts: { probe?: boolean; extra?: string[] } = {}): Promise<ModelCheck> {
  const openai = process.env.OPENAI_API_KEY;
  const anthropic = process.env.ANTHROPIC_API_KEY;
  const oa = { Authorization: `Bearer ${openai ?? ""}` };

  const [oList, aList] = await Promise.all([
    openai ? timed(() => getJson("https://api.openai.com/v1/models", oa, undefined, 20_000)) : Promise.resolve({ e: "no key", ms: 0 }),
    anthropic ? timed(() => getJson("https://api.anthropic.com/v1/models", { "x-api-key": anthropic, "anthropic-version": "2023-06-01" }, undefined, 20_000)) : Promise.resolve(null),
  ]);
  const ids = (r: any) => (Array.isArray(r?.v?.data) ? (r.v.data as any[]).map((m) => String(m.id)).filter(wanted).sort() : r?.e ?? "unreadable");
  const lists = { gateway: "removed (all AI runs on OpenAI)", openai: ids(oList), anthropic: aList ? ids(aList) : null };

  const probes: Probe[] = [];
  let background: Probe | null = null;
  if (opts.probe) {
    const oaListed = Array.isArray(lists.openai) ? lists.openai : [];
    const oaModels = [...new Set([...oaListed.filter((m) => /^(gpt-5\.5|gpt-5\.5-pro|gpt-6[\w.-]*|gpt-5\.2|gpt-5\.1|gpt-5|gpt-5-mini|o3|o3-pro)$/.test(m)), ...(opts.extra ?? []).map((m) => m.replace(/^openai\//, "")).filter((m) => !m.includes("/"))])];
    const tasks: Array<Promise<Probe>> = [];
    if (openai)
      for (const model of oaModels)
        tasks.push(
          timed(() => getJson("https://api.openai.com/v1/responses", oa, { model, input: PROMPT, reasoning: /^(gpt-5|gpt-6|o\d)/.test(model) ? { effort: "low" } : undefined }, 90_000)).then((r) => ({
            provider: "openai",
            model,
            ok: !r.e && r.v?.status === "completed",
            ms: r.ms,
            reply: String(r.v?.output_text ?? (r.v?.output ?? []).flatMap((o: any) => o.content ?? []).map((c: any) => c.text ?? "").join("")).slice(0, 40),
            error: r.e ?? (r.v?.status !== "completed" ? `status ${r.v?.status}` : undefined),
          })),
        );
    if (anthropic && Array.isArray(lists.anthropic))
      for (const model of lists.anthropic.filter((m) => /opus|sonnet/i.test(m)).slice(0, 4))
        tasks.push(
          timed(() => getJson("https://api.anthropic.com/v1/messages", { "x-api-key": anthropic, "anthropic-version": "2023-06-01" }, { model, max_tokens: 20, messages: [{ role: "user", content: PROMPT }] }, 90_000)).then((r) => ({
            provider: "anthropic",
            model,
            ok: !r.e,
            ms: r.ms,
            reply: r.v?.content?.[0]?.text?.slice(0, 40),
            error: r.e,
          })),
        );
    probes.push(...(await Promise.all(tasks)));

    // Background mode: submit, then poll; nothing waits on the model itself.
    const bgModel = oaModels.find((m) => m === "gpt-5.5") ?? oaModels.find((m) => /^gpt-5/.test(m));
    if (openai && bgModel) {
      const t0 = Date.now();
      try {
        const sub = await getJson("https://api.openai.com/v1/responses", oa, { model: bgModel, input: PROMPT, background: true, reasoning: { effort: "low" } }, 30_000);
        let r = sub;
        while (r?.status && !["completed", "failed", "cancelled", "incomplete"].includes(r.status) && Date.now() - t0 < 80_000) {
          await new Promise((res) => setTimeout(res, 2000));
          r = await getJson(`https://api.openai.com/v1/responses/${sub.id}`, oa, undefined, 20_000);
        }
        background = { provider: "openai", model: bgModel, note: "background mode", ok: r?.status === "completed", ms: Date.now() - t0, reply: String(r?.output_text ?? "").slice(0, 40), error: r?.status === "completed" ? undefined : `status ${r?.status}` };
      } catch (e: any) {
        background = { provider: "openai", model: bgModel, note: "background mode", ok: false, ms: Date.now() - t0, error: String(e?.message ?? e).slice(0, 300) };
      }
    }
  }
  return { at: new Date().toISOString(), keys: { lovable: false, openai: !!openai, anthropic: !!anthropic }, lists, probes, background };
}
