ALTER TYPE public.marketing_submission_status ADD VALUE IF NOT EXISTS 'changes_requested';
ALTER TABLE public.partner_marketing_submissions ALTER COLUMN storage_path DROP NOT NULL;
ALTER TABLE public.partner_marketing_submissions ADD COLUMN IF NOT EXISTS proposed_copy text;
ALTER TABLE public.partner_marketing_submissions ADD COLUMN IF NOT EXISTS external_url text;