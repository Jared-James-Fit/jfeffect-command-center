import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

/**
 * The GIF / sticker provider's settings for a signed-in device.
 *
 * KLIPY requires every API request and media load to come from the person's
 * own app or browser (docs.klipy.com/integration-requirements: no partner
 * servers, proxies or caches without written approval). So our server never
 * calls KLIPY: it only hands the app key (a client key by design, like any
 * key shipped inside a mobile app) to signed-in people. Set `KLIPY_API_KEY`
 * as a secret; with none, the picker runs on the JF Effect library alone.
 */
export const getMediaConfig = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    const key = (process.env.KLIPY_API_KEY ?? "").trim();
    return {
      klipyKey: /^[^\s/?#]{8,200}$/.test(key) ? key : null,
      // safe for a coaching community; KLIPY's Partner Panel adds keyword / search blocks on top
      contentFilter: "medium" as const,
      locale: "ca",
    };
  });
