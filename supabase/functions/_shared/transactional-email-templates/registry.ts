import type * as React from 'npm:react@18.3.1'
import { template as trialEnding } from './trial-ending.tsx'
import { template as ccmaDeadlineReminder } from './ccma-deadline-reminder.tsx'
import { template as partnerApplication } from './partner-application.tsx'

export interface TemplateEntry {
  component: React.ComponentType<any>
  subject: string | ((data: Record<string, any>) => string)
  displayName?: string
  previewData?: Record<string, any>
  to?: string
}

export const TEMPLATES: Record<string, TemplateEntry> = {
  'trial-ending': trialEnding,
  'ccma-deadline-reminder': ccmaDeadlineReminder,
  'partner-application': partnerApplication,
}
