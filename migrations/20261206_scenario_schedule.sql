-- "Ne Yapardın?": pin every scenario day to one scenario.
--
-- Until now a day's scenario was (days since 2026-12-01) % (active count),
-- so adding a scenario moved every day, today included. Now the server pins
-- a day the first time anyone asks for it (today and tomorrow's teaser are
-- asked together) and never moves it again. A new day gets the active
-- scenario shown longest ago; one never shown goes first. Adding a scenario
-- = inserting a row in scenarios, nothing else (scripts/scenarios/add.ts).
--
-- Safe in either order with the deploy: the old backend never reads this
-- table, and the new one falls back to the old rotation without it.

BEGIN;

CREATE TABLE IF NOT EXISTS public.scenario_schedule (
  day date PRIMARY KEY,
  scenario_id text NOT NULL REFERENCES public.scenarios(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.scenario_schedule ENABLE ROW LEVEL SECURITY;

-- The days the old rotation already showed or announced (prod, 2026-12-06),
-- so nothing a player has seen changes. Skipped where the scenario is absent.
INSERT INTO public.scenario_schedule (day, scenario_id)
SELECT v.day::date, v.scenario_id
FROM (VALUES
  ('2026-12-04', 'own_place'),
  ('2026-12-05', 'another_city'),
  ('2026-12-06', 'old_friend'),
  ('2026-12-07', 'overnight_fame'),
  ('2026-12-08', 'couples_show'),
  ('2026-12-09', 'viral_fight')
) AS v(day, scenario_id)
WHERE EXISTS (SELECT 1 FROM public.scenarios s WHERE s.id = v.scenario_id)
ON CONFLICT (day) DO NOTHING;

COMMIT;
