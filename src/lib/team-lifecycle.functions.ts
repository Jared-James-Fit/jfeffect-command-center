import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const kind = z.enum(["coach", "staff", "member"]);
export type InactiveTeamPerson = {
  kind: z.infer<typeof kind>;
  id: string;
  name: string;
  roles: string[];
  state: "archived" | "removed";
  avatarUrl: string | null;
  userId?: string;
  pendingAction?: "archive" | "remove" | "delete" | "restore";
};

export const listInactiveTeam = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }): Promise<{ people: InactiveTeamPerson[] }> => {
    const { listInactive } = await import("./team-lifecycle.server");
    return listInactive(context);
  });

export const changeTeamLifecycle = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    z.object({
      kind,
      id: z.string().uuid(),
      action: z.enum(["archive", "remove", "restore", "delete"]),
    }),
  )
  .handler(async ({ data, context }) => {
    const { changeLifecycle } = await import("./team-lifecycle.server");
    await changeLifecycle(context, data, data.action);
    return { ok: true };
  });
