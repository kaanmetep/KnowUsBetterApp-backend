-- The rating ask after a big update (app What's New). The most active players
-- who never tapped "rate" before get a personal note with their rank
-- (routes/player.ts). One row per player and campaign (the What's New
-- version, e.g. "1.1.0"): shown_at when the note was shown, tapped_at when
-- they tapped the rate button. A player who tapped in an earlier campaign is
-- not asked again, so every big update reaches the next most active players.
-- Written only by the backend (service role); RLS with no policies blocks
-- every other client.

CREATE TABLE IF NOT EXISTS public.rating_prompts (
  app_user_id text NOT NULL,
  campaign text NOT NULL,
  rank integer,
  shown_at timestamptz,
  tapped_at timestamptz,
  PRIMARY KEY (app_user_id, campaign)
);

ALTER TABLE public.rating_prompts ENABLE ROW LEVEL SECURITY;

-- Questions seen per player, most first: everyone, and only the players who
-- never tapped "rate" in a campaign other than p_campaign. The backend
-- caches this for an hour and ranks a player with a binary search, so only
-- two integer arrays leave the database.
CREATE OR REPLACE FUNCTION public.player_question_counts(p_campaign text)
RETURNS TABLE (all_counts integer[], eligible_counts integer[])
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  WITH counts AS (
    SELECT s.app_user_id, count(*)::integer AS c
    FROM seen_questions s
    GROUP BY s.app_user_id
  ),
  tapped AS (
    SELECT DISTINCT r.app_user_id
    FROM rating_prompts r
    WHERE r.tapped_at IS NOT NULL AND r.campaign <> p_campaign
  )
  SELECT
    coalesce(array_agg(c.c ORDER BY c.c DESC), '{}'),
    coalesce(array_agg(c.c ORDER BY c.c DESC) FILTER (WHERE t.app_user_id IS NULL), '{}')
  FROM counts c
  LEFT JOIN tapped t ON t.app_user_id = c.app_user_id;
$$;

REVOKE ALL ON FUNCTION public.player_question_counts(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.player_question_counts(text) TO service_role;
