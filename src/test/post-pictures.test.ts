import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  AUTO_PICTURE_KINDS,
  KIND_PICTURE,
  PICTURE_STYLE,
  SCENE_PICTURE,
  imageSize,
  pictureKind,
  picturedByItself,
  postPicturePrompt,
  scenePicturePrompt,
} from "@/lib/post-pictures";
import { gatewayImage, generatePictureWithRefs, libraryDaysInOrder } from "@/lib/post-pictures.server";
import { SPIRIT_SCENE_KEYS } from "@/components/community/spirit-scenes";

vi.mock("@/lib/ai/ai-health.server", () => ({
  pausedReason: vi.fn(async () => null),
  recordAiCall: vi.fn(async () => {}),
  usageOf: vi.fn(),
}));

const read = (p: string) => readFileSync(p, "utf8");

it("uses the OpenAI catalog and falls back from refused reference edits to generation", async () => {
  const png = new Uint8Array(32);
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 4, 0, 0, 0, 6, 0]);
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [{ id: "gpt-image-2.5-test" }, { id: "gpt-5.1" }] }))
    .mockResolvedValueOnce(Response.json({ error: { message: "Unsupported image input" } }, { status: 400 }))
    .mockResolvedValueOnce(Response.json({ data: [{ b64_json: Buffer.from(png).toString("base64") }] }));
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("OPENAI_API_KEY", "test");
  vi.stubEnv("OPENAI_IMAGE_MODEL", "gpt-image-unlisted");
  try {
    const made = await generatePictureWithRefs("anime", [{ bytes: png, mime: "image/png" }], "anime with reference");
    expect(made.ok && made.picture.provider).toBe("openai:gpt-image-2.5-test");
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.openai.com/v1/models",
      "https://api.openai.com/v1/images/edits",
      "https://api.openai.com/v1/images/generations",
    ]);
    expect(fetch.mock.calls[1][1].body.get("prompt")).toBe("anime with reference");
    expect(JSON.parse(fetch.mock.calls[2][1].body)).toMatchObject({ prompt: "anime", model: "gpt-image-2.5-test" });
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});

describe("Saturday's scene as a real picture", () => {
  it("has a picture for every scene, asked for with no words in it", () => {
    for (const key of SPIRIT_SCENE_KEYS) expect(SCENE_PICTURE[key]?.length).toBeGreaterThan(40);
    const prompt = scenePicturePrompt("bamboo_roots", "growth you cant see yet\\nis still growth");
    expect(prompt).toContain("bamboo sprout");
    expect(prompt).toContain('The post says: "growth you cant see yet\\nis still growth"');
    expect(prompt).toContain("Absolutely no text, letters, numbers, logos or watermarks");
    expect(prompt).toContain("4:5");
  });

  it("reads a picture's type and size from its first bytes", () => {
    const png = new Uint8Array(32);
    png.set([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 4,
      0, 0, 0, 6, 0,
    ]);
    expect(imageSize(png)).toEqual({ mime: "image/png", width: 1024, height: 1536 });

    // SOI, an APP0 segment, then SOF0 with height 1350 and width 1080
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 17, 8, 0x05, 0x46, 0x04, 0x38, 3, 0, 0, 0,
      0,
    ]);
    expect(imageSize(jpeg)).toEqual({ mime: "image/jpeg", width: 1080, height: 1350 });

    const webp = new Uint8Array(32);
    webp.set([
      0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x58, 0, 0, 0,
      0, 0, 0, 0, 0, 0xff, 0x03, 0, 0xff, 0x03, 0,
    ]);
    expect(imageSize(webp)).toEqual({ mime: "image/webp", width: 1024, height: 1024 });

    expect(imageSize(new TextEncoder().encode("<html>nope</html>"))).toBeNull();
  });

  it("finds the picture in the image model's reply, wherever it puts it", () => {
    const url = "data:image/png;base64,iVBORw0KGgo=";
    expect(
      gatewayImage({
        choices: [{ message: { images: [{ type: "image_url", image_url: { url } }] } }],
      }),
    ).toBe("iVBORw0KGgo=");
    expect(
      gatewayImage({
        choices: [{ message: { content: [{ type: "image_url", image_url: { url } }] } }],
      }),
    ).toBe("iVBORw0KGgo=");
    expect(gatewayImage({ choices: [{ message: { content: `here you go ${url}` } }] })).toBe(
      "iVBORw0KGgo=",
    );
    expect(gatewayImage({ choices: [{ message: { content: "I can't draw that" } }] })).toBeNull();
  });

  it("is made ahead, on a schedule, one at a time, and never over the coach's own photo", () => {
    const server = read("src/lib/post-pictures.server.ts");
    expect(server).toContain(
      "if (post.media_path && !madeHere(post.media_path)) return { ok: false",
    );
    expect(server).toContain("if (media.some((m) => !madeHere(m?.path))) return { ok: false");
    expect(server).toContain('return { skipped: "waiting after a failed try", last }');
    expect(server).toContain("if (settings && !settings.paused) {");
    expect(server).toContain('libraryDaysInOrder(on, isoDowIn("America/Winnipeg"))');
    expect(read("src/routes/api/public/hooks/post-pictures-tick.ts")).toContain(
      "authorizeHookRequest(request)",
    );
    expect(read("supabase/migrations/20261230090000_post_pictures_tick.sql")).toContain(
      "'post-pictures-tick'",
    );
    // the coach can ask for another, on the post and a week ahead in Posts
    expect(read("src/components/community/post-actions.tsx")).toContain("data-new-picture");
    expect(read("src/components/community/coach-weekly-posts.tsx")).toContain(
      "<NextPicture item={next} series={series} on={on} />",
    );
    expect(read("src/lib/post-pictures.functions.ts")).toContain(
      'r.role === "admin" || r.role === "coach"',
    );
  });

  it("every automated post gets a real, bright photo of its own", () => {
    // which posts: the daily series, Wins, the Recap, lessons, holidays and birthdays; never a member's own post
    for (const s of [
      "monday_motivation",
      "tuesday_tips",
      "wednesday_wins",
      "try_it_thursday",
      "finish_strong_friday",
      "saturday_spirit",
      "sunday_recap",
      "lesson",
      "holiday",
    ])
      expect(pictureKind({ series: s })).toBe(s);
    expect(pictureKind({ series_data: { birthday: { name: "Amanda" } } })).toBe("birthday");
    expect(pictureKind({ series: null })).toBeNull();
    expect(pictureKind({ series: "lesson_draft" })).toBeNull();
    // light and true to life: a dark, moody picture sinks into the dark feed
    expect(PICTURE_STYLE).toContain("Natural daylight, bright and airy");
    expect(PICTURE_STYLE).toContain("Not dark, not moody, no black background");
    expect(PICTURE_STYLE).not.toMatch(/rich blacks|deep shadows/);
    // its kind's shot plus what it says, never words in it
    const p = postPicturePrompt("wednesday_wins", "yall are cooking. 41 PRs last week");
    expect(p).toContain(KIND_PICTURE.wednesday_wins);
    expect(p).toContain('The post says: "yall are cooking. 41 PRs last week"');
    expect(p).toContain("Absolutely no text, letters, numbers, logos or watermarks");
    expect(
      postPicturePrompt("lesson", "drive your feet", { title: "Leg drive on bench" }),
    ).toContain('"Leg drive on bench. drive your feet"');
    expect(
      postPicturePrompt("saturday_spirit", "keep swinging", { scene: "keep_digging" }),
    ).toContain(SCENE_PICTURE.keep_digging);
  });

  it("makes the next library post's picture for the soonest day first", () => {
    const on = [
      "finish_strong_friday",
      "monday_motivation",
      "saturday_spirit",
      "try_it_thursday",
      "tuesday_tips",
    ];
    // a Wednesday: Thursday, Friday, Saturday, then next Monday and Tuesday
    expect(libraryDaysInOrder(on, 3)).toEqual([
      "try_it_thursday",
      "finish_strong_friday",
      "saturday_spirit",
      "monday_motivation",
      "tuesday_tips",
    ]);
    // only days that are on
    expect(libraryDaysInOrder(["saturday_spirit"], 1)).toEqual(["saturday_spirit"]);
  });

  it("only Saturday's scene gets a made photo by itself; every other post leads with its own card", () => {
    expect(AUTO_PICTURE_KINDS).toEqual(["saturday_spirit"]);
    expect(picturedByItself("saturday_spirit")).toBe(true);
    for (const k of [
      "monday_motivation",
      "tuesday_tips",
      "wednesday_wins",
      "try_it_thursday",
      "finish_strong_friday",
      "sunday_recap",
      "lesson",
      "holiday",
      "birthday",
    ] as const)
      expect(picturedByItself(k), k).toBe(false);
    const server = read("src/lib/post-pictures.server.ts");
    // asked for in the query, so a newer lesson without a photo can't hide a Saturday post
    expect(server).toContain('.in("series", [...AUTO_PICTURE_KINDS])');
    // the coach can still ask for one on any automated post
    expect(server).toContain(
      'const kind = post.kind === "note" && !post.story_only ? pictureKind(post) : null;',
    );
    expect(read("src/components/community/coach-weekly-posts.tsx")).toContain(
      "picturedByItself(series) && <NextPicture",
    );
  });
});
