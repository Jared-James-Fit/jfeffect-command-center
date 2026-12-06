import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { listFriendReferrals } from "@/lib/membership-referrals.functions";
import { referralStatusLabel, type ReferralReceipt } from "@/lib/membership-referrals";
import type { MemberApplication } from "@/lib/membership-apply";
import { normalizePhone } from "@/lib/sms-policy";
import { useAuth } from "@/lib/auth";

function referred(app: MemberApplication, receipt: ReferralReceipt) {
  if (app.utm_source !== "referral" || app.utm_campaign !== receipt.referrer) return false;
  return (
    app.email?.trim().toLowerCase() === receipt.contact ||
    normalizePhone(app.phone) === receipt.contact
  );
}

export function MemberReferrals({
  applications,
  onOpen,
}: {
  applications: MemberApplication[];
  onOpen: (id: string) => void;
}) {
  const { user } = useAuth();
  const [expanded, setExpanded] = useState(false);
  const load = useServerFn(listFriendReferrals);
  const result = useQuery({
    queryKey: ["admin-friend-referrals", user?.id],
    queryFn: () => load(),
    enabled: expanded && !!user,
  });
  const direct = (result.data ?? []).map((receipt) => {
    const app = applications.find((candidate) => referred(candidate, receipt));
    return {
      firstName: receipt.firstName,
      contact: receipt.contact,
      referrer: receipt.referrer,
      at: receipt.at,
      app,
      status: referralStatusLabel[receipt.status],
      id: receipt.contact,
    };
  });
  const matched = new Set(direct.map((row) => row.app?.id));
  const shared = applications
    .filter((app) => app.utm_source === "referral" && !matched.has(app.id))
    .map((app) => ({
      firstName: app.full_name,
      contact: app.email || app.phone,
      referrer: app.utm_campaign,
      at: app.created_at,
      app,
      status: "Application received",
      id: app.id,
    }));
  const rows = [...direct, ...shared].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <details className="rounded-2xl border" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary className="cursor-pointer p-4 text-sm font-semibold">Member referrals</summary>
      {expanded && (
        <div className="px-4 pb-4 text-sm">
          {result.isLoading ? (
            "Loading referrals…"
          ) : result.isError ? (
            <button onClick={() => result.refetch()}>Couldn’t load referrals. Try again</button>
          ) : !rows.length ? (
            "No referrals yet."
          ) : (
            <ul className="divide-y">
              {rows.map((r) => (
                <li key={r.id} className="py-3">
                  <div className="font-semibold">{r.firstName}</div>
                  <div className="break-all">{r.contact}</div>
                  <div className="text-muted-foreground">
                    {r.referrer ? `Referred by ${r.referrer}` : "Shared invite link"} ·{" "}
                    {new Date(r.at).toLocaleDateString()}
                  </div>
                  {r.app ? (
                    <button className="text-primary underline" onClick={() => onOpen(r.app!.id)}>
                      {r.app.activated_at ? "Joined" : "Application received"}
                    </button>
                  ) : (
                    <span className="text-muted-foreground">{r.status}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </details>
  );
}
