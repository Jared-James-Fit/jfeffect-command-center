import { z } from "zod";
import { normalizePhone } from "@/lib/sms-policy";

export const referralInput = z
  .object({
    channel: z.enum(["sms", "email"]),
    firstName: z
      .string()
      .trim()
      .min(1, "Enter their first name.")
      .max(60)
      .regex(/^[\p{L}\p{M}'’ -]+$/u, "Enter a first name."),
    contact: z.string().trim().min(1).max(254),
    requested: z.literal(true),
  })
  .transform((input, ctx) => {
    const contact =
      input.channel === "sms"
        ? /^[+\d\s().-]+$/.test(input.contact) && normalizePhone(input.contact)
        : z.string().email().safeParse(input.contact).success && input.contact.toLowerCase();
    if (!contact) {
      ctx.addIssue({
        code: "custom",
        message:
          input.channel === "sms" ? "Enter a valid mobile number." : "Enter a valid email address.",
      });
      return z.NEVER;
    }
    return { ...input, contact };
  });

export type ReferralInput = z.output<typeof referralInput>;

/** A public application link, never an access or sign-in token. */
export function referralLink(name: string | null): string {
  const link = new URL("https://jfeffect.com/join");
  link.searchParams.set("from", "referral");
  link.searchParams.set("utm_source", "referral");
  if (name) link.searchParams.set("utm_campaign", name);
  return link.href;
}

export type ReferralStatus = "pending" | "queued" | "sent" | "unconfirmed" | "unsent";
export const referralStatusLabel: Record<ReferralStatus, string> = {
  pending: "Processing",
  queued: "Email queued",
  sent: "Text submitted",
  unconfirmed: "Delivery unconfirmed",
  unsent: "Invite unavailable",
};

export type ReferralReceipt = {
  firstName: string;
  referrer: string;
  contact: string;
  userId: string;
  status: ReferralStatus;
};
