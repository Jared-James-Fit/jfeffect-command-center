import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

const read = (p: string) => readFileSync(p, "utf8");

/* ------------------------------------------------------------------ */
/* Mocks: one Supabase client the progress and water code talk to     */
/* ------------------------------------------------------------------ */

const signCalls: Array<{ paths: string[]; seconds: number }> = [];
const inserts: Array<Record<string, unknown>> = [];
let insertError: { code: string; message: string } | null = null;

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    storage: {
      from: () => ({
        createSignedUrls: async (paths: string[], seconds: number) => {
          signCalls.push({ paths, seconds });
          return { data: paths.map((p) => ({ path: p, signedUrl: `https://cdn.test/${p}?token=${signCalls.length}` })), error: null };
        },
      }),
    },
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        inserts.push(row);
        return { error: insertError };
      },
    }),
    rpc: async () => ({ error: null }),
  },
}));

const handlers = new Map<string, (p: unknown) => Promise<void>>();
vi.mock("@/lib/workout-offline-queue", () => ({
  registerQueueHandler: (key: string, fn: (p: unknown) => Promise<void>) => handlers.set(key, fn),
  enqueueOfflineWrite: () => true,
}));

beforeEach(() => {
  signCalls.length = 0;
  inserts.length = 0;
  insertError = null;
});

describe("progress photos keep one link", () => {
  it("signs every missing path in one request and reuses the same link after", async () => {
    const { getSignedMediaUrlsBatch, getSignedMediaUrl, clearProgressSignedUrls } = await import("@/lib/progress");
    clearProgressSignedUrls();
    const first = await getSignedMediaUrlsBatch(["u/a.jpg", "u/b.jpg", "u/a.jpg"]);
    expect(signCalls).toHaveLength(1);
    expect(signCalls[0].paths).toEqual(["u/a.jpg", "u/b.jpg"]);
    // a day, like Crew's and the chat's links
    expect(signCalls[0].seconds).toBe(24 * 3600);
    // the same address again: the phone's cache serves the photo, no new download
    expect(await getSignedMediaUrl("u/a.jpg")).toBe(first.get("u/a.jpg"));
    expect(signCalls).toHaveLength(1);
    clearProgressSignedUrls();
    await getSignedMediaUrl("u/a.jpg");
    expect(signCalls).toHaveLength(2);
  });

  it("is forgotten on sign-out with the other cached links", () => {
    expect(read("src/lib/pwa/register-sw.ts")).toContain('import("@/lib/progress").then((m) => m.clearProgressSignedUrls())');
  });
});

describe("a queued glass of water lands once", () => {
  it("replays with the id it was queued with, and a duplicate key means it already landed", async () => {
    await import("@/lib/offline/data-handlers");
    const replay = handlers.get("water_insert")!;
    await replay({ id: "0f6b6c4e-0000-4000-8000-000000000001", user_id: "u", amount_ml: 250, created_by: "u" });
    expect(inserts[0]).toMatchObject({ id: "0f6b6c4e-0000-4000-8000-000000000001", amount_ml: 250 });
    insertError = { code: "23505", message: "duplicate key" };
    await expect(replay({ id: "0f6b6c4e-0000-4000-8000-000000000001", user_id: "u", amount_ml: 250, created_by: "u" })).resolves.toBeUndefined();
    // an older queued entry without an id still surfaces real errors
    await expect(replay({ user_id: "u", amount_ml: 250, created_by: "u" })).rejects.toMatchObject({ code: "23505" });
    expect(read("src/lib/water.ts")).toContain("payload: { id: crypto.randomUUID(), user_id: args.userId");
  });
});

describe("saves that survive the app closing", () => {
  it("hands an unsaved value to the durable queue when the app goes to the background", () => {
    const hook = read("src/hooks/use-autosave.ts");
    expect(hook).toContain('document.addEventListener("visibilitychange", onHide);');
    expect(hook).toContain('window.addEventListener("pagehide", onPagehide);');
    expect(hook).toContain('error: new Error("page hidden"), hidden: true');
    // only an enabled, hydrated record with a real change: never a mount snapshot
    expect(hook).toContain("if (!enabledRef.current || !lastSavedSet.current) return;");
    expect(hook).toContain("if (equals(lastSaved.current, v)) return;");
    const day = read("src/components/workout-day/WorkoutDayView.tsx");
    // the screen's own save gets the first go; the queued copy waits
    expect(day.match(/notBefore: hidden \? Date\.now\(\) \+ HIDDEN_QUEUE_GRACE_MS : undefined/g)).toHaveLength(2);
  });

  it("never submits a check-in with an answer that didn't save", () => {
    const form = read("src/components/forms/client-form-renderer.tsx");
    expect(form).toContain("withRetry(() => upsertAnswer(payload), { retries: 2, shouldRetry: (e) => isTransientError(e) })");
    expect(form).toContain("failedAnswers.current.set(q.id, { q, raw });");
    expect(form).toContain("if (failedAnswers.current.size > 0) {");
    expect(form).toContain("await flushAllForSubmit();\n    await submitSubmission(submission.id);");
  });

  it("logs a meal once even when the first answer is lost and it retries", () => {
    const fn = read("src/lib/nutrition-dashboard.functions.ts");
    expect(fn).toContain("id: z.string().uuid().optional(),");
    expect(fn).toContain("...(data.id ? { id: data.id } : {}),");
    expect(fn).toContain('if (error?.code === "23505" && data.id) {');
    // only the caller's own entry comes back
    expect(fn).toContain('.eq("id", data.id).eq("user_id", userId).maybeSingle()');
    const hook = read("src/components/nutrition/food-log-context.tsx");
    expect(hook).toContain("const withId = { ...meal, id: crypto.randomUUID() };");
    expect(hook).toContain("withRetry(() => log({ data: withId })");
  });
});

describe("uploads", () => {
  it("shrinks check-in photos and sends them through the retrying uploader", () => {
    const forms = read("src/lib/native-forms.ts");
    expect(forms).toContain("await compressImage(file, { maxDimension: 1800, quality: 0.82 })");
    expect(forms).toContain('await uploadLiftFileToStorage({ file: send, userId, bucket: "form-uploads", path })');
    expect(forms).not.toContain('supabase.storage.from("form-uploads").upload(');
  });

  it("marks immutable avatar uploads cacheable for a year", () => {
    expect(read("src/components/profile-picture-capture.tsx")).toContain('upsert: true, cacheControl: "31536000"');
    expect(read("src/lib/community-media.ts").match(/upsert: false, cacheControl: "31536000"/g)).toHaveLength(2);
  });

  it("reuses links already signed instead of making new ones", () => {
    expect(read("src/components/settings-menu.tsx")).toContain("const signedPic = useAvatarSrc(mePic);");
    expect(read("src/components/chat-media-attachment.tsx")).toContain("chatUrlCache.get(att.storage_path) ?? (await createFreshSignedUrl(att.storage_path))");
  });

  it("removed upload helpers nothing called", () => {
    expect(read("src/lib/lift-videos.ts")).not.toContain("export async function uploadVideoFile");
    expect(read("src/lib/group-chats.ts")).not.toContain("export async function uploadGroupAttachment");
  });
});
