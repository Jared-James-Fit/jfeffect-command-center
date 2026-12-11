import { describe, expect, it } from "vitest";
import { referralInput, referralLink } from "@/lib/membership-referrals";
import { sourceFrom } from "@/lib/join-source";

describe("member invitations", () => {
  it("uses a public application link and carries the inviter through the join form", () => {
    const link = referralLink("Jamie O’Neil");
    expect(new URL(link).pathname).toBe("/join");
    expect(sourceFrom(link, null)).toMatchObject({
      source: "referral",
      utm_source: "referral",
      utm_campaign: "Jamie O’Neil",
    });
  });

  const base = { firstName: "Jo", requested: true };
  it("deduplicates normalized addresses and numbers", () => {
    expect(
      referralInput.parse({ ...base, channel: "email", contact: " JO@Example.org " }).contact,
    ).toBe("jo@example.org");
    expect(
      referralInput.parse({ ...base, channel: "sms", contact: "(204) 555-0142" }).contact,
    ).toBe("+12045550142");
  });
  it("requires affirmative permission, one valid destination, and a name", () => {
    for (const overrides of [
      { requested: false },
      { channel: "both" },
      { firstName: "bad.example/path" },
      { contact: "oops" },
      { contact: "2045550142ext1" },
    ])
      expect(
        referralInput.safeParse({ ...base, channel: "sms", contact: "2045550142", ...overrides })
          .success,
      ).toBe(false);
  });
});
