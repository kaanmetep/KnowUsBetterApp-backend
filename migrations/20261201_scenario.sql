-- "Ne Yapardın?" (What Would You Do?) — mode `scenario`.
--
-- Every evening at 21:00 (the player's LOCAL time) a new scenario opens: a
-- topic with two short situations on it. In one live game both players
-- secretly write what they would do in each (two untimed rounds, 15-100
-- words each), then Claude reads all four answers together and the
-- result streams to both phones word by word: 2-3 insights per person, where
-- they part ways, and a one-line verdict. Then the raw answers are shown.
--
-- - The listed category 'scenario' (own group 'scenario') is what rooms are
--   created with; coins_required is the price, paid by the host at game
--   start (free with Unlimited, refunded if the game or the AI fails).
-- - The app sends its scenario day: the date of its last local 21:00. The
--   server maps a day to a scenario deterministically (active scenarios by
--   order_index, cycling from 2026-12-01, see services/scenario.ts).
-- - One game per player per scenario day: starting claims the day of
--   everyone in the room (a scenario_games row); a game that doesn't finish,
--   or whose AI read fails, deletes the row (gives the day back).
-- - Only app builds that send the "scenario" client feature (and ask for
--   include=scenario) ever see the category.
--
-- Deploy the backend that knows "scenario" BEFORE running this.

BEGIN;

CREATE TABLE IF NOT EXISTS public.scenarios (
  id text PRIMARY KEY,
  order_index integer NOT NULL,
  -- {"tr": "...", "en": "...", ...} for all 10 languages.
  title jsonb NOT NULL,
  -- [{"tr": ..., "en": ...}, {...}]: the night's three situations, in order.
  situations jsonb NOT NULL CHECK (jsonb_typeof(situations) = 'array' AND jsonb_array_length(situations) >= 2),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS scenarios_order_idx
  ON public.scenarios (order_index) WHERE active;

ALTER TABLE public.scenarios ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.scenario_games (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 'YYYY-MM-DD': the host's scenario day (date of their last local 21:00).
  scenario_day date NOT NULL,
  scenario_id text NOT NULL,
  host_app_user_id text NOT NULL,
  -- Everyone who played; none of them can play another game this day.
  participant_ids text[] NOT NULL,
  language text NOT NULL DEFAULT 'en',
  -- playing -> analyzing -> ready. A game that doesn't finish, or whose
  -- read fails, deletes its row.
  status text NOT NULL DEFAULT 'playing'
    CHECK (status IN ('playing', 'analyzing', 'ready')),
  -- [{appUserId, name, avatar, answer}] in seat order.
  players jsonb NOT NULL DEFAULT '[]'::jsonb,
  result jsonb,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ready_at timestamptz
);

CREATE INDEX IF NOT EXISTS scenario_games_participants_idx
  ON public.scenario_games USING gin (participant_ids);
CREATE INDEX IF NOT EXISTS scenario_games_day_idx
  ON public.scenario_games (scenario_day DESC);

ALTER TABLE public.scenario_games ENABLE ROW LEVEL SECURITY;

INSERT INTO public.category_groups (id, labels, order_index, icon_name, icon_type)
VALUES (
  'scenario',
  '{"category_en": "What Would You Do?", "category_tr": "Ne Yapardın?", "category_es": "¿Qué harías?", "category_pt": "O que você faria?", "category_de": "Was würdest du tun?", "category_it": "Cosa faresti?", "category_pl": "Co wtedy robisz?", "category_fr": "Tu ferais quoi ?", "category_ja": "どうする？", "category_nl": "Wat zou jij doen?"}'::jsonb,
  1,
  'clapperboard',
  'FontAwesome6'
)
ON CONFLICT (id) DO UPDATE SET
  labels = EXCLUDED.labels,
  order_index = EXCLUDED.order_index,
  icon_name = EXCLUDED.icon_name,
  icon_type = EXCLUDED.icon_type;

INSERT INTO public.categories (
  id, labels, group_id, color, icon_name, icon_type,
  coins_required, is_premium, recently_added, difficulty, order_index, is_listed,
  coming_soon
) VALUES
(
  'scenario',
  '{"category_en": "What Would You Do?", "category_tr": "Ne Yapardın?", "category_es": "¿Qué harías?", "category_pt": "O que você faria?", "category_de": "Was würdest du tun?", "category_it": "Cosa faresti?", "category_pl": "Co wtedy robisz?", "category_fr": "Tu ferais quoi ?", "category_ja": "どうする？", "category_nl": "Wat zou jij doen?", "short_en": "Scenario", "short_tr": "Senaryo", "short_es": "Escenario", "short_pt": "Cenário", "short_de": "Szenario", "short_it": "Scenario", "short_pl": "Scenariusz", "short_fr": "Scénario", "short_ja": "シナリオ", "short_nl": "Scenario"}'::jsonb,
  'scenario',
  '#FBE3D3',
  'clapperboard',
  'FontAwesome6',
  2, false, true, NULL, 1, true,
  false
)
ON CONFLICT (id) DO UPDATE SET
  labels = EXCLUDED.labels,
  group_id = EXCLUDED.group_id,
  color = EXCLUDED.color,
  icon_name = EXCLUDED.icon_name,
  icon_type = EXCLUDED.icon_type,
  coins_required = EXCLUDED.coins_required,
  is_premium = EXCLUDED.is_premium,
  recently_added = EXCLUDED.recently_added,
  difficulty = EXCLUDED.difficulty,
  order_index = EXCLUDED.order_index,
  is_listed = EXCLUDED.is_listed,
  coming_soon = EXCLUDED.coming_soon;

COMMIT;
