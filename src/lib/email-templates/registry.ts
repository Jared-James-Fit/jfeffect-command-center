import { template as friendReferral } from './friend-referral'
import { InviteEmail } from './invite'
import { MagicLinkEmail } from './magic-link'
import { RecoveryEmail } from './recovery'
import type { ComponentType } from 'react'
import type { EmailIdentityKey } from '@/lib/email-identity'
import { template as membershipOnboarding } from './membership-onboarding'
import { template as setupReminder } from './setup-reminder'
import { template as agreementSigned } from './agreement-signed'
import { template as agreementRequested } from './agreement-requested'
import { approvedTemplate, codeTemplate, receivedTemplate } from './membership-emails'
import { twoStepCodeTemplate } from './two-step-code'
import { template as applicationReceived } from './application-received'
import { template as paymentLink } from './payment-link'
import { template as planChangeTemplate } from './plan-change'
import { template as clientNotice } from './client-notice'

export interface TemplateEntry {
  component: ComponentType<any>
  subject: string | ((data: Record<string, any>) => string)
  displayName?: string
  previewData?: Record<string, any>
  /** Fixed recipient — overrides caller-provided recipientEmail when set. */
  to?: string
  /** Which JF Effect department it comes from: sets the From name and Reply-To (default support). */
  identity?: EmailIdentityKey
}

/**
 * Template registry — maps template names to their React Email components.
 * Import and register new templates here after creating them in this directory.
 *
 * Example:
 *   import { template as welcomeTemplate } from './welcome'
 *   // then add to TEMPLATES: 'welcome': welcomeTemplate
 */
export const TEMPLATES: Record<string, TemplateEntry> = {
  'friend-referral': friendReferral,
  'account-invitation': { component: InviteEmail, subject: 'Set up your JF Effect account', identity: 'account' },
  'account-setup-code': { component: InviteEmail, subject: 'Your JF Effect verification code', identity: 'account' },
  // The auth emails' own designs, for a sign-in or reset link a coach sends (sms-links.functions.ts).
  'auth-sign-in-link': {
    component: MagicLinkEmail,
    subject: 'Your JF Effect sign-in link',
    identity: 'account',
    displayName: 'Sign-in link (sent by a coach)',
    previewData: { siteName: 'JF Effect', confirmationUrl: 'https://jfeffect.com/setup?token_hash=preview&type=magiclink' },
  },
  'auth-password-reset': {
    component: RecoveryEmail,
    subject: 'Reset your JF Effect password',
    identity: 'account',
    displayName: 'Password reset link (sent by a coach)',
    previewData: { siteName: 'JF Effect', confirmationUrl: 'https://jfeffect.com/reset-password?token_hash=preview&type=recovery' },
  },
  'membership-onboarding': membershipOnboarding,
  'setup-reminder': setupReminder,
  'agreement-signed': agreementSigned,
  'agreement-requested': agreementRequested,
  'membership-received': receivedTemplate,
  'membership-approved': approvedTemplate,
  'membership-code': codeTemplate,
  'two-step-code': twoStepCodeTemplate,
  'application-received': applicationReceived,
  'payment-link': paymentLink,
  'plan-change': planChangeTemplate,
  'client-notice': clientNotice,
}
