-- Apply after database-weekly.sql. A meeting counts toward the leaderboard only
-- in history. For scheduling, retain just the last assignment date per pair.
BEGIN;

CREATE TABLE IF NOT EXISTS public.coffee_match_history (
  guild_id text NOT NULL REFERENCES public.guild_settings(guild_id) ON DELETE CASCADE,
  user_a text NOT NULL,
  user_b text NOT NULL,
  last_week date NOT NULL,
  PRIMARY KEY (guild_id, user_a, user_b),
  CHECK (user_a < user_b)
);
ALTER TABLE public.coffee_match_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.coffee_match_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.coffee_match_history TO service_role;

-- Manual matches are published on insertion. Scheduled matches only count
-- once publication_pending changes to false. A failed draft must not count.
CREATE OR REPLACE FUNCTION public.record_coffee_match() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.coffee_match_history (guild_id, user_a, user_b, last_week)
  SELECT DISTINCT NEW.guild_id, least(a,b), greatest(a,b), NEW.week_of
  FROM (VALUES (NEW.user_a, NEW.user_b), (NEW.user_a, NEW.user_c), (NEW.user_b, NEW.user_c)) AS pairs(a,b)
  WHERE a <> b
  ON CONFLICT (guild_id, user_a, user_b) DO UPDATE
    SET last_week = greatest(coffee_match_history.last_week, excluded.last_week);
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.record_coffee_match() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS record_coffee_match ON public.current_week_pairings;
CREATE TRIGGER record_coffee_match AFTER INSERT OR UPDATE OF publication_pending
  ON public.current_week_pairings FOR EACH ROW WHEN (NOT NEW.publication_pending)
  EXECUTE FUNCTION public.record_coffee_match();

-- Include all known completed meetings, including all three edges of a trio.
WITH meetings AS (
  SELECT guild_id, user_a, user_b, user_c, week_of FROM public.history
  UNION ALL
  SELECT guild_id, user_a, user_b, user_c, week_of FROM public.current_week_pairings WHERE NOT publication_pending
)
INSERT INTO public.coffee_match_history (guild_id, user_a, user_b, last_week)
SELECT guild_id, least(a,b), greatest(a,b), max(week_of)
FROM meetings JOIN public.guild_settings USING (guild_id)
CROSS JOIN LATERAL (VALUES (user_a, user_b), (user_a, user_c), (user_b, user_c)) AS pairs(a,b)
WHERE a <> b AND week_of IS NOT NULL
GROUP BY guild_id, least(a,b), greatest(a,b)
ON CONFLICT (guild_id, user_a, user_b) DO UPDATE
  SET last_week = greatest(coffee_match_history.last_week, excluded.last_week);

NOTIFY pgrst, 'reload schema';
COMMIT;
