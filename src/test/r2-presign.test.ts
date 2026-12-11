import { describe, expect, it } from "vitest";
import { presignV4, r2Config, r2PresignGet } from "@/lib/r2.server";

describe("R2 / S3 presigned URLs", () => {
  it("matches AWS's published query-string example", async () => {
    // AWS: "Authenticating Requests: Using Query Parameters (AWS Signature Version 4)".
    const url = await presignV4({
      method: "GET",
      host: "examplebucket.s3.amazonaws.com",
      path: "/test.txt",
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      amzDate: "20130524T000000Z",
      expiresSeconds: 86400,
    });
    expect(url).toBe(
      "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
    );
  });

  it("signs a path-style R2 URL for one key", async () => {
    const cfg = r2Config({ R2_ACCESS_KEY_ID: "id", R2_SECRET_ACCESS_KEY: "secret" })!;
    const url = new URL(await r2PresignGet(cfg, "exports/db 1.dump", 900, "20261210T000000Z"));
    expect(url.host).toBe("e10958b17e19c8651d2257cab987c666.r2.cloudflarestorage.com");
    expect(url.pathname).toBe("/jfeffect-backups/exports/db%201.dump");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect(url.toString()).not.toContain("secret");
  });
});
