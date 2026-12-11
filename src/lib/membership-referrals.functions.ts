import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { referralInput, type ReferralReceipt } from "./membership-referrals";

export const myReferralName = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { referralSender } = await import("./membership-referrals.server");
    const { name, basis } = await referralSender(context.userId);
    return { name, canSend: !!basis };
  });

export const sendFriendReferral = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((input: unknown) => referralInput.parse(input))
  .handler(async ({ context, data }) => {
    const { createReferral } = await import("./membership-referrals.server");
    return createReferral(context.userId, data);
  });

export const listFriendReferrals = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    // The existing table's SELECT policy restricts all receipts to administrators.
    const { data, error } = await context.supabase
      .from("notification_dedupe")
      .select("created_at, metadata")
      .like("key", "friend-invite:%")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw new Error("Couldn’t load referrals.");
    return (data ?? []).map((row) => ({
      at: row.created_at,
      ...(row.metadata as unknown as ReferralReceipt),
    }));
  });
