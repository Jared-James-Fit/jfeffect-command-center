import { z } from "zod";

export const linkedChatAttachment = z.object({
  url: z.string().max(2048).refine((url) => url === "" || /^https?:\/\//i.test(url)),
  type: z.enum(["link", "image", "video", "audio", "pdf", "file", "drive", "sheets", "youtube"]),
  name: z.string().max(255).optional(),
  storage_path: z.string().max(512).optional(),
  thumbnail_storage_path: z.string().max(512).optional(),
  mime: z.string().max(255).optional(),
  size: z.number().nonnegative().optional(),
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
  duration: z.number().nonnegative().optional(),
  peaks: z.array(z.number()).max(100).optional(),
  preview: z.string().max(2048).nullish(),
  still: z.string().max(2048).nullish(),
  category: z.string().max(255).optional(),
  fallback_emoji: z.string().max(32).optional(),
  kind: z.enum(["gif", "sticker", "sound"]).optional(),
}).refine((value) => !!value.url || !!value.storage_path);
