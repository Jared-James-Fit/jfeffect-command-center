import { createHmac, timingSafeEqual } from "node:crypto";
import { linkSigningKey } from "@/lib/link-signing-key.server";

export type SwapFields = {
  exercise_id: string | null;
  exercise_name_override: string | null;
  movement_family: string | null;
  notes: string | null;
};

export type SwapReceiptRow = { id: string; dayId: string; version: string; before: SwapFields };
type SwapReceipt = { userId: string; blockId: string; expiresAt: number; rows: SwapReceiptRow[] };

function signature(body: string) {
  return createHmac("sha256", linkSigningKey()!)
    .update(`exercise-swap:v1:${body}`).digest();
}

export function createSwapReceipt(userId: string, blockId: string, rows: SwapReceiptRow[]) {
  const receipt: SwapReceipt = { userId, blockId, expiresAt: Date.now() + 120_000, rows };
  const body = Buffer.from(JSON.stringify(receipt)).toString("base64url");
  return `${body}.${signature(body).toString("base64url")}`;
}

export function readSwapReceipt(token: string, userId: string): SwapReceipt {
  const [body, encoded, extra] = token.split(".");
  const received = Buffer.from(encoded ?? "", "base64url");
  const expected = signature(body);
  if (!encoded || extra !== undefined || received.length !== expected.length || !timingSafeEqual(received, expected)) {
    throw new Error("This swap can no longer be undone.");
  }
  const receipt = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SwapReceipt;
  if (receipt.userId !== userId || receipt.expiresAt < Date.now()) {
    throw new Error("This swap can no longer be undone.");
  }
  return receipt;
}
