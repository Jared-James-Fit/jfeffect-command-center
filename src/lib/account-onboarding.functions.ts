import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { ACCOUNT_KINDS, adminPasswordError } from "@/lib/account-onboarding";

const ref = z.object({ kind: z.enum(ACCOUNT_KINDS), id: z.string().uuid() });
const contact = z.object({
  email: z.string().trim().max(254).optional(),
  phone: z.string().trim().max(50).optional(),
});
const token = z.object({ token: z.string().max(190) });
const server = () => import("@/lib/account-onboarding.server");
// An admin-set password has no character rules (adminPasswordError).
const adminPassword = z.string().max(200).refine((value) => !adminPasswordError(value),
  (value) => ({ message: adminPasswordError(value) ?? "Choose a password." }));

export const prepareAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    ref.merge(contact).extend({
      name: z.string().trim().min(1).max(200),
      firstName: z.string().trim().max(100).optional(),
      lastName: z.string().trim().max(100).optional(),
      coachingType: z.string().trim().max(80).optional(),
      coachId: z.string().uuid().optional(),
      callAccess: z.boolean().optional(),
      accountType: z.enum(["app_member", "program_only", "jf_member"]).default("jf_member"),
      extraAccess: z.array(z.string().max(100)).max(100).default([]),
      excludedAccess: z.array(z.string().max(100)).max(100).default([]),
    }),
  )
  .handler(async ({ data, context }) => (await server()).prepare(context, data));

export const readAccountOnboarding = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator(ref)
  .handler(async ({ data, context }) => (await server()).readOnboarding(context, data));

export const saveAccountContact = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(
    ref.merge(contact).extend({
      firstName: z.string().trim().min(1).max(100).optional(),
      lastName: z.string().trim().max(100).optional(),
    }),
  )
  .handler(async ({ data, context }) => (await server()).saveContact(context, data));

export const manageAccountInvitation = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(ref.extend({ action: z.enum(["send", "resend", "copy", "revoke"]) }))
  .handler(async ({ data, context }) =>
    (await server()).manageInvitation(context, data, data.action),
  );

export const peekAccountInvitation = createServerFn({ method: "POST" })
  .inputValidator(token)
  .handler(async ({ data }) => (await server()).peekInvitation(data.token));

export const emailAccountSetupCode = createServerFn({ method: "POST" })
  .inputValidator(token.extend({ email: z.string().max(254).optional() }))
  .handler(async ({ data }) => (await server()).emailSetupCode(data.token, data.email));

export const activateAccountInvitation = createServerFn({ method: "POST" })
  .inputValidator(
    token.extend({
      code: z
        .string()
        .trim()
        .regex(/^\d{6,10}$/),
    }),
  )
  .handler(async ({ data }) => (await server()).activateInvitation(data.token, data.code));


export const activateAccountInvitationWithPhone = createServerFn({ method: "POST" })
  .inputValidator(token.extend({ phone: z.string().trim().min(7).max(50), password: z.string().min(8).max(200) }))
  .handler(async ({ data }) =>
    (await server()).activateInvitationWithPhone(data.token, data.phone, data.password),
  );

/** View as for a coach with no login yet: makes the preview login it opens on. */
export const startCoachPreviewFn = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(z.object({ coachId: z.string().uuid() }))
  .handler(async ({ data, context }) => (await server()).startCoachPreview(context, data.coachId));

const teamRef = z.object({ kind: z.enum(["coach", "staff"]), id: z.string().uuid() });

export const startTeamLoginTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(teamRef.extend({ password: adminPassword }))
  .handler(async ({ data, context }) => (await server()).startTeamTest(context, data, data.password));

export const endTeamLoginTest = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(teamRef.extend({ invite: z.boolean(), testUserId: z.string().uuid() }))
  .handler(async ({ data, context }) => (await server()).endTeamTest(context, data, data.invite, data.testUserId));

export const listAssignableCoachesFn = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => (await server()).listAssignableCoaches(context));

export const setAccountPassword = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(ref.extend({ password: adminPassword }))
  .handler(async ({ data, context }) => (await server()).setPassword(context, data, data.password));

export const addAccountLoginEmail = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator(ref.extend({ email: z.string().trim().max(254) }))
  .handler(async ({ data, context }) => (await server()).addLoginEmail(context, data, data.email));
