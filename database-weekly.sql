-- Run once after database-migration.sql. Safe to reapply. No signup is re-dated.
BEGIN;

-- PostgreSQL derives the Monday date even for older bot versions during rollout.
ALTER TABLE public.current_week_signups ADD COLUMN IF NOT EXISTS week_of date
  GENERATED ALWAYS AS (date_trunc('week', created_at AT TIME ZONE 'America/Chicago')::date) STORED;
ALTER TABLE public.current_week_pairings ADD COLUMN IF NOT EXISTS week_of date
  GENERATED ALWAYS AS (date_trunc('week', created_at AT TIME ZONE 'America/Chicago')::date) STORED;
ALTER TABLE public.pending_reports ADD COLUMN IF NOT EXISTS week_of date
  GENERATED ALWAYS AS (date_trunc('week', created_at AT TIME ZONE 'America/Chicago')::date) STORED;

ALTER TABLE public.current_week_signups DROP CONSTRAINT IF EXISTS current_week_signups_pkey;
ALTER TABLE public.current_week_signups ADD PRIMARY KEY (guild_id, week_of, user_id);
ALTER TABLE public.current_week_pairings ADD COLUMN IF NOT EXISTS publication_pending boolean NOT NULL DEFAULT false;
ALTER TABLE public.guild_settings
  -- Optional one-time closing date, at the regular closing hour in Central Time.
  ADD COLUMN IF NOT EXISTS signup_extended_to date,
  ADD COLUMN IF NOT EXISTS signup_message_id text,
  ADD COLUMN IF NOT EXISTS signup_message_channel_id text,
  ADD COLUMN IF NOT EXISTS last_cleanup_week date,
  ADD COLUMN IF NOT EXISTS job_claim_until timestamptz,
  ADD COLUMN IF NOT EXISTS last_healthy_at timestamptz;

-- The bot runs entirely on the server. Never grant client access to these tables.
ALTER TABLE public.guild_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.current_week_signups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.current_week_pairings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pending_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.guild_settings, public.profiles, public.current_week_signups,
  public.current_week_pairings, public.history, public.pending_reports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.guild_settings, public.profiles, public.current_week_signups,
  public.current_week_pairings, public.history, public.pending_reports TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
