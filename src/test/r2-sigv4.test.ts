import { describe, expect, it, vi } from "vitest";
import { r2Config, r2GetText, r2Put, s3Encode, signV4, UNSIGNED_PAYLOAD } from "@/lib/r2.server";

// AWS's published Signature V4 examples for S3 (example credentials).
const AWS = {
  accessKeyId: "AKIAIOSFODNN7EXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  region: "us-east-1",
  host: "examplebucket.s3.amazonaws.com",
  amzDate: "20130524T000000Z",
  empty: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
};

describe("R2 / S3 Signature V4", () => {
  it("matches AWS's GET Object example", async () => {
    const h = await signV4({
      method: "GET",
      host: AWS.host,
      path: "/test.txt",
      headers: { Range: "bytes=0-9" },
      payloadHash: AWS.empty,
      accessKeyId: AWS.accessKeyId,
      secretAccessKey: AWS.secretAccessKey,
      region: AWS.region,
      amzDate: AWS.amzDate,
    });
    expect(h.authorization).toBe(
      "AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
    );
    expect(h.host).toBeUndefined();
  });

  it("matches AWS's List Objects example (sorted, encoded query)", async () => {
    const h = await signV4({
      method: "GET",
      host: AWS.host,
      path: "/",
      query: { prefix: "J", "max-keys": "2" },
      payloadHash: AWS.empty,
      accessKeyId: AWS.accessKeyId,
      secretAccessKey: AWS.secretAccessKey,
      region: AWS.region,
      amzDate: AWS.amzDate,
    });
    expect(h.authorization).toContain(
      "Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7",
    );
  });

  it("encodes keys like S3 (slashes kept in paths only)", () => {
    expect(s3Encode("lift-videos/a b/ü.mp4", true)).toBe("lift-videos/a%20b/%C3%BC.mp4");
    expect(s3Encode("a/b")).toBe("a%2Fb");
  });

  it("is off until both R2 keys are set; bucket defaults to jfeffect-backups", () => {
    expect(r2Config({})).toBeNull();
    expect(r2Config({ R2_ACCESS_KEY_ID: "a" })).toBeNull();
    expect(r2Config({ R2_ACCESS_KEY_ID: "a", R2_SECRET_ACCESS_KEY: "b" })).toMatchObject({
      bucket: "jfeffect-backups",
      endpoint: "https://e10958b17e19c8651d2257cab987c666.r2.cloudflarestorage.com",
      region: "auto",
    });
  });

  it("puts with an unsigned payload and the exact length; a missing object reads as null", async () => {
    const cfg = r2Config({ R2_ACCESS_KEY_ID: "a", R2_SECRET_ACCESS_KEY: "b" })!;
    const fetchImpl = vi.fn(async () => new Response("", { status: 200 }));
    await r2Put(cfg, "storage/lift-videos/x y.mp4", new Uint8Array([1, 2, 3]), {
      contentType: "video/mp4",
      contentLength: 3,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(
      "https://e10958b17e19c8651d2257cab987c666.r2.cloudflarestorage.com/jfeffect-backups/storage/lift-videos/x%20y.mp4",
    );
    const headers = init.headers as Record<string, string>;
    expect(headers["x-amz-content-sha256"]).toBe(UNSIGNED_PAYLOAD);
    expect(headers["content-length"]).toBe("3");
    expect(headers.authorization).toMatch(
      /SignedHeaders=content-length;content-type;host;x-amz-content-sha256;x-amz-date/,
    );
    const missing = vi.fn(async () => new Response("", { status: 404 }));
    await expect(
      r2GetText(cfg, "_manifest/storage.json", missing as unknown as typeof fetch),
    ).resolves.toBeNull();
  });
});
