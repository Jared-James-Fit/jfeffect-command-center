import { createFileRoute } from "@tanstack/react-router";

/**
 * Supabase Auth's Send Email hook (src/lib/auth-email.server.ts). Only used once
 * the database runs on our own Supabase project; there, Auth → Hooks → Send
 * Email points at https://jfeffect.com/api/public/hooks/auth-email with the
 * secret stored on the Worker as SEND_EMAIL_HOOK_SECRET. Every request must
 * carry a valid Standard Webhooks signature.
 */
export const Route = createFileRoute("/api/public/hooks/auth-email")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleSendEmailHook } = await import("@/lib/auth-email.server");
        return handleSendEmailHook(request, {
          secret: process.env.SEND_EMAIL_HOOK_SECRET,
          supabaseUrl: process.env.SUPABASE_URL,
          store: async () => {
            const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
            return supabaseAdmin as unknown as import("@/lib/auth-email.server").AuthEmailStore;
          },
        });
      },
    },
  },
});
