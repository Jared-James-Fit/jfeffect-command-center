import { describe, expect, it, vi } from "vitest";
import { chatAttachmentMime } from "@/lib/chat-attachment-mime";
import { chatDeliveryError, insertChatMessage } from "@/lib/chat-delivery";

describe("messenger attachment MIME", () => {
  it("recognizes a PDF with the MIME values an iOS document provider can return", () => {
    for (const type of ["", "application/octet-stream", "binary/octet-stream", "application/pdf"]) {
      expect(chatAttachmentMime({ name: "competition-sheet.PDF", type })).toBe("application/pdf");
    }
  });

  it("preserves provided MIME types and normalizes known Office files", () => {
    expect(chatAttachmentMime({ name: "test.webm", type: "audio/webm;codecs=opus" })).toBe("audio/webm;codecs=opus");
    expect(chatAttachmentMime({ name: "training.xlsx", type: "" })).toBe("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    expect(chatAttachmentMime({ name: "unknown.bin", type: "application/octet-stream" })).toBe("application/octet-stream");
  });
});

describe("messenger insert recovery", () => {
  const row = { id: "sender-generated-id" };

  it("recovers a committed insert after a lost response without inserting twice", async () => {
    vi.useFakeTimers();
    try {
      const insert = vi.fn()
        .mockResolvedValueOnce({ error: { message: "Failed to fetch" }, data: null })
        .mockResolvedValueOnce({ error: { code: "23505" }, data: null });
      const findOwn = vi.fn().mockResolvedValue({ data: row, error: null });
      const send = insertChatMessage(row.id, insert, findOwn);
      await vi.runAllTimersAsync();
      await expect(send).resolves.toEqual({ row, inserted: false });
      expect(insert).toHaveBeenCalledTimes(2);
      expect(findOwn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never treats an unrelated ID collision as delivery", async () => {
    await expect(insertChatMessage(row.id,
      async () => ({ error: { code: "23505" }, data: null }),
      async () => ({ data: null, error: { code: "PGRST116" } }),
    )).rejects.toMatchObject({ code: "23505" });
  });

  it("reports a permanent RLS failure without repeating the insert or logging private details", async () => {
    const error = { code: "42501", message: "Confidential details" };
    const insert = vi.fn().mockResolvedValue({ error, data: null });
    const find = vi.fn();
    await expect(insertChatMessage(row.id, insert, find)).rejects.toMatchObject({ code: "42501" });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(find).not.toHaveBeenCalled();
    const log = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(chatDeliveryError("send", error)).toMatch(/permission to send/);
      expect(log).toHaveBeenCalledWith("[messenger] delivery failed", { stage: "send", reason: "permission" });
    } finally {
      log.mockRestore();
    }
  });
});
