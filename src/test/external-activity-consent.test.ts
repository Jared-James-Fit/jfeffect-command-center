import { expect, it, vi } from "vitest";
import { consentedExternalRecoveryContext } from "@/lib/activity/context.server";

const { clientAllowsAi } = vi.hoisted(() => ({ clientAllowsAi: vi.fn() }));
vi.mock("@/lib/ai-consent/consent.server", () => ({ clientAllowsAi }));

it("keeps newly logged activity and symptoms out of Cleo's tool results until the athlete consents", async () => {
  const today = "2026-12-03";
  const db = { from: vi.fn() };
  clientAllowsAi.mockResolvedValue({ ok: false });
  await expect(consentedExternalRecoveryContext(db, "client", today)).resolves.toBe("");
  expect(db.from).not.toHaveBeenCalled();

  clientAllowsAi.mockResolvedValue({ ok: true });
  const query = {
    select: () => query,
    eq: () => query,
    is: () => query,
    in: () => query,
    gte: () => query,
    lte: () => query,
    order: () => query,
    limit: () => Promise.resolve({ data: [] }),
  };
  db.from.mockReturnValue(query);
  await expect(consentedExternalRecoveryContext(db, "client", today)).resolves.toBe("");
  expect(db.from.mock.calls).toEqual([["external_activities"], ["pain_reports"]]);
});
