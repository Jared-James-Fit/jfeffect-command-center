type DeliveryError = { code?: string; status?: number; message?: string };

function transient(error: unknown) {
  const e = error as DeliveryError | null;
  return e?.status === 408 || e?.status === 429 || (e?.status ?? 0) >= 500 ||
    e?.code === "40001" || e?.code === "40P01" || e?.code === "PGRST000" ||
    e?.code === "PGRST001" || e?.code === "PGRST002" ||
    /failed to fetch|networkerror|network request failed|load failed|^fetch failed/i.test(e?.message ?? "");
}

export function chatDeliveryError(stage: "upload" | "send", error: unknown) {
  const e = error as DeliveryError | null;
  const message = e?.message ?? "";
  const reason = typeof navigator !== "undefined" && navigator.onLine === false ? "offline" :
    e?.code === "42501" || /row-level security|upload failed \((403|401)\)|not allowed|permission denied/i.test(message) ? "permission" :
    /session expired|jwt expired|sign in again/i.test(message) ? "session" :
    /too large|over 50 ?MB|upload failed \(413\)/i.test(message) ? "size" :
    /mime|unsupported|upload failed \(415\)/i.test(message) ? "format" :
    transient(error) || /network|stalled/i.test(message) ? "network" : "unknown";
  console.warn("[messenger] delivery failed", { stage, reason });
  switch (reason) {
    case "offline": return "You’re offline. Reconnect and try again.";
    case "network": return "The connection dropped. Check your connection and try again.";
    case "permission": return "You don’t have permission to send here. Contact JF Effect Support if this is unexpected.";
    case "session": return "Your session expired. Sign in again before retrying.";
    case "size": return "This attachment is too large. Use a smaller file.";
    case "format": return "This file format couldn’t be uploaded. Try another format.";
    default: return stage === "upload" ? "The attachment didn’t upload. Try again." : "The message wasn’t delivered. Try again.";
  }
}

type SendResult<Row> = { data: Row | null; error: DeliveryError | null; status?: number };

/** A caller-generated primary key makes an ambiguous insert safe to repeat. */
export async function insertChatMessage<Row>(
  id: string | undefined,
  insert: () => PromiseLike<SendResult<Row>>,
  findOwn: () => PromiseLike<SendResult<Row>>,
): Promise<{ row: Row; inserted: boolean }> {
  for (let attempt = 0; ; attempt++) {
    let result: SendResult<Row>;
    try {
      result = await insert();
    } catch (error) {
      result = { data: null, error: error as DeliveryError };
    }
    if (!result.error && result.data) return { row: result.data, inserted: true };
    if (id && result.error?.code === "23505") {
      const existing = await findOwn();
      if (existing.data && !existing.error) return { row: existing.data, inserted: false };
    }
    const error = { ...result.error, message: result.error?.message ?? "Message not sent", status: result.status };
    if (!id || attempt > 0 || !transient(error)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
}
