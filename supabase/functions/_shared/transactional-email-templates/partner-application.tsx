import * as React from 'npm:react@18.3.1'
import {
  Body, Button, Container, Head, Heading, Hr, Html, Preview, Section, Text,
} from 'npm:@react-email/components@0.0.22'
import type { TemplateEntry } from './registry.ts'

interface Props {
  id?: string
  full_name?: string
  email?: string
  phone?: string
  id_number?: string
  bank_name?: string
  account_holder?: string
  account_number?: string
  branch_code?: string
  account_type?: string
  agreement_version?: string
  signed_name?: string
  submitted?: string
}

const ORIGIN = 'https://app.inreco.co.za'

const Row = ({ label, value }: { label: string; value?: string }) => (
  <Text style={row}>
    <span style={rowLabel}>{label}: </span>
    {value || '-'}
  </Text>
)

const PartnerApplicationEmail = (p: Props) => {
  const approve = `${ORIGIN}/admin/partner-decision?id=${p.id ?? ''}&action=approve`
  const reject = `${ORIGIN}/admin/partner-decision?id=${p.id ?? ''}&action=reject`
  return (
    <Html lang="en" dir="ltr">
      <Head />
      <Preview>New iNRECO partner application from {p.full_name || 'a new applicant'}</Preview>
      <Body style={main}>
        <Container style={container}>
          <Text style={brand}>iNRECO</Text>
          <Heading style={h1}>New partner application</Heading>

          <Text style={sectionTitle}>Applicant</Text>
          <Row label="Name" value={p.full_name} />
          <Row label="Email" value={p.email} />
          <Row label="Phone" value={p.phone} />
          <Row label="ID number" value={p.id_number} />

          <Hr style={hr} />
          <Text style={sectionTitle}>Banking details</Text>
          <Row label="Bank" value={p.bank_name} />
          <Row label="Account holder" value={p.account_holder} />
          <Row label="Account number" value={p.account_number} />
          <Row label="Branch code" value={p.branch_code} />
          <Row label="Account type" value={p.account_type} />

          <Hr style={hr} />
          <Text style={sectionTitle}>Partner Agreement</Text>
          <Row label="Agreement version" value={p.agreement_version} />
          <Row label="Signed as" value={p.signed_name} />
          <Row label="Submitted" value={p.submitted} />

          {p.id ? (
            <Section style={{ margin: '28px 0 12px' }}>
              <Button href={approve} style={approveBtn}>Approve</Button>
              <span>&nbsp;&nbsp;</span>
              <Button href={reject} style={rejectBtn}>Reject</Button>
            </Section>
          ) : null}
          <Text style={muted}>
            You must be signed in as an admin for these buttons to work. If nothing happens,
            sign in first at {ORIGIN}/auth and then tap the button again.
          </Text>
        </Container>
      </Body>
    </Html>
  )
}

export const template = {
  component: PartnerApplicationEmail,
  subject: (data: Record<string, any>) =>
    `Partner application — ${data?.full_name || 'New applicant'}`,
  displayName: 'Partner application (to iNRECO team)',
  previewData: {
    id: '00000000-0000-0000-0000-000000000000',
    full_name: 'Thabo Mokoena',
    email: 'thabo@example.co.za',
    phone: '082 000 0000',
    id_number: '8001015009087',
    bank_name: 'FNB',
    account_holder: 'T Mokoena',
    account_number: '62000000000',
    branch_code: '250655',
    account_type: 'Cheque',
    agreement_version: '1.0',
    signed_name: 'Thabo Mokoena',
    submitted: '2026-12-17T10:00:00.000Z',
  },
} satisfies TemplateEntry

const main = { backgroundColor: '#ffffff', fontFamily: 'Arial, Helvetica, sans-serif' }
const container = { padding: '28px 24px', maxWidth: '520px' }
const brand = { fontSize: '18px', fontWeight: 700, color: '#1d4ed8', margin: '0 0 16px' }
const h1 = { fontSize: '22px', color: '#0f172a', margin: '0 0 16px' }
const sectionTitle = { fontSize: '13px', fontWeight: 700, color: '#0f172a', textTransform: 'uppercase' as const, letterSpacing: '0.04em', margin: '0 0 8px' }
const row = { fontSize: '15px', lineHeight: '22px', color: '#334155', margin: '0 0 4px' }
const rowLabel = { fontWeight: 700, color: '#0f172a' }
const hr = { borderColor: '#e2e8f0', margin: '18px 0' }
const muted = { fontSize: '13px', lineHeight: '20px', color: '#64748b' }
const btn = { color: '#ffffff', padding: '14px 28px', borderRadius: '10px', fontSize: '16px', fontWeight: 700, textDecoration: 'none' }
const approveBtn = { ...btn, backgroundColor: '#15803d' }
const rejectBtn = { ...btn, backgroundColor: '#b91c1c' }
