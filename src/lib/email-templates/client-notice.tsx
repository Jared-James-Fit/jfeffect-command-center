import * as React from 'react'
import { Body, Button, Container, Head, Heading, Hr, Html, Link, Preview, Section, Text } from '@react-email/components'
import { BrandFooter, BrandHeader } from './brand'
import { CONTACT } from '@/lib/email-identity'
import { LinkHeadsUp } from './link-heads-up'
import type { TemplateEntry } from './registry'

/**
 * A short notice to a client, sent with a push (client-notice.server.ts): session
 * reminders and last-minute changes, unread-message nudges, meet-prep nudges.
 * These were texts until Dec 2026.
 */
export interface ClientNoticeProps {
  first_name?: string
  headline?: string
  body?: string
  rows?: Array<[string, string]>
  url?: string
  button_label?: string
}

const ClientNoticeEmail = (p: ClientNoticeProps) => {
  const firstName = p.first_name?.trim() || 'there'
  const rows = Array.isArray(p.rows) ? p.rows : []
  return (
    <Html lang="en" dir="ltr">
      <Head />
      <Preview>{p.headline || 'A note from JF Effect'}</Preview>
      <Body style={main}>
        <Container style={container}>
          <BrandHeader />
          <Heading style={h1}>{p.headline || 'A note from JF Effect'}</Heading>
          <Text style={text}>Hi {firstName},</Text>
          {p.body ? <Text style={text}>{p.body}</Text> : null}
          {rows.length ? (
            <Section style={recordSection}>
              {rows.map(([k, v]) => (
                <Text key={k} style={recordLine}>
                  <strong>{k}:</strong> {v}
                </Text>
              ))}
            </Section>
          ) : null}
          {p.url ? (
            <Section style={ctaSection}>
              <Button style={button} href={p.url}>
                {p.button_label || 'Open the app'}
              </Button>
              <LinkHeadsUp />
            </Section>
          ) : null}
          <Hr style={hr} />
          <Text style={footer}>
            Questions? Reply to this email or write to{' '}
            <Link href={`mailto:${CONTACT.coaching}`} style={link}>
              {CONTACT.coaching}
            </Link>
            . This is a service message about your coaching, not marketing.
          </Text>
          <BrandFooter />
        </Container>
      </Body>
    </Html>
  )
}

export const template = {
  component: ClientNoticeEmail,
  subject: (data: Record<string, any>) => String(data?.headline || 'A note from JF Effect'),
  displayName: 'Client notice (session reminders, changes, nudges)',
  identity: 'coaching',
  previewData: {
    first_name: 'Jane',
    headline: 'Reminder: Training tomorrow (Thu Oct 15) at 7:00 AM',
    body: 'Need to move it? Open your schedule in the app.',
    rows: [
      ['When', 'Thu Oct 15 at 7:00 AM'],
      ['Where', '800 Vaughan Ave Unit 404'],
    ],
    url: 'https://jfeffect.com/portal/calendar',
    button_label: 'See your schedule',
  },
} satisfies TemplateEntry

export default ClientNoticeEmail

const main = { backgroundColor: '#ffffff', fontFamily: 'Inter, Arial, sans-serif' }
const container = { padding: '24px 28px', maxWidth: '560px' }
const h1 = { fontSize: '24px', fontWeight: 'bold' as const, color: '#0b0b0b', margin: '0 0 16px' }
const text = { fontSize: '15px', color: '#3a3a3a', lineHeight: '1.55', margin: '0 0 14px' }
const link = { color: '#0b0b0b', textDecoration: 'underline' }
const ctaSection = { margin: '20px 0 24px' }
const recordSection = { backgroundColor: '#f5f5f5', borderRadius: '10px', padding: '14px 16px', margin: '0 0 20px' }
const recordLine = { fontSize: '14px', color: '#3a3a3a', lineHeight: '1.5', margin: '0 0 4px' }
const button = {
  backgroundColor: '#0b0b0b',
  color: '#ffffff',
  fontSize: '15px',
  fontWeight: 'bold' as const,
  borderRadius: '10px',
  padding: '12px 22px',
  textDecoration: 'none',
  display: 'inline-block',
}
const hr = { borderColor: '#e5e5e5', margin: '28px 0' }
const footer = { fontSize: '12px', color: '#7a7a7a', margin: '6px 0 0' }
