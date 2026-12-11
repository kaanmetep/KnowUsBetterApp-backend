-- "OK mu, NOK mu?" / "OK or Not OK?" (ok_nok): a fast card deck. Both
-- players tap OK or NOK on the same card at once, the two answers flash up
-- together (~1.8 s) and the next card follows by itself, on one phone too.
-- 15 cards a game; same answer = match, unweighted; a card someone let run
-- out isn't scored. Server side: utils/okNok.ts, services/okNokStats.ts
-- ("x% said OK" once a card has 30+ answers, kept in Redis).
--
-- Cards: question_type 'choice', have_answers false (yes = OK, no = NOK), no
-- answers / correct_answer / match_weight (the admin panel and add.ts enforce
-- it). Starter cards: scripts/questions/ok-nok-starter.json (add.ts payloads).
--
-- Three decks: First Dates free, Under One Roof and Jealous Much? at 1 coin.
-- They start as a "Soon" teaser (coming_soon = true): builds that send
-- include=ok_nok get them as normal categories. Once that build is live:
--   UPDATE public.categories SET coming_soon = false WHERE group_id = 'ok_nok';
--
-- Order: deploy the backend that knows "ok_nok" first, then this, then the
-- cards, then the app build.

BEGIN;

INSERT INTO public.category_groups (id, labels, order_index, icon_name, icon_type)
VALUES (  'ok_nok',
  '{"category_en": "OK or Not OK?", "category_tr": "OK mu, NOK mu?", "category_es": "¿OK o no OK?", "category_pt": "OK ou não OK?", "category_de": "OK oder nicht OK?", "category_it": "OK o non OK?", "category_pl": "OK czy nie OK?", "category_fr": "OK ou pas OK ?", "category_ja": "アリ？ナシ？", "category_nl": "Oké of niet oké?"}'::jsonb,
  4,
  'thumbs-up-outline',
  'Ionicons'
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
  'ok_nok_first',
  '{"category_en": "First Dates", "category_tr": "İlk Buluşmalar", "category_es": "Primeras citas", "category_pt": "Primeiros encontros", "category_de": "Erste Dates", "category_it": "Primi appuntamenti", "category_pl": "Pierwsze randki", "category_fr": "Premiers rencards", "category_ja": "初デート", "category_nl": "Eerste dates", "short_en": "First Dates", "short_tr": "İlk Buluşma", "short_es": "Primeras citas", "short_pt": "Encontros", "short_de": "Erste Dates", "short_it": "Primi appuntamenti", "short_pl": "Randki", "short_fr": "Rencards", "short_ja": "初デート", "short_nl": "Eerste dates"}'::jsonb,
  'ok_nok',
  '#F3EFE7',
  'mug-hot',
  'FontAwesome6',
  0, false, true, NULL, 18, true,
  true
),
(
  'ok_nok_long',
  '{"category_en": "Under One Roof", "category_tr": "Aynı Evde", "category_es": "Bajo el mismo techo", "category_pt": "Sob o mesmo teto", "category_de": "Unter einem Dach", "category_it": "Sotto lo stesso tetto", "category_pl": "Pod jednym dachem", "category_fr": "Sous le même toit", "category_ja": "ひとつ屋根の下", "category_nl": "Onder één dak", "short_en": "Under One Roof", "short_tr": "Aynı Evde", "short_es": "Bajo el mismo techo", "short_pt": "Sob o mesmo teto", "short_de": "Unter einem Dach", "short_it": "Sotto lo stesso tetto", "short_pl": "Pod jednym dachem", "short_fr": "Sous le même toit", "short_ja": "ひとつ屋根の下", "short_nl": "Onder één dak"}',
  'ok_nok',
  '#ECE6DA',
  'house',
  'FontAwesome6',
  1, true, true, NULL, 19, true,
  true
),
(
  'ok_nok_lines',
  '{"category_en": "Jealous Much?", "category_tr": "Kıskanır mısın?", "category_es": "¿Celos?", "category_pt": "Ciúmes?", "category_de": "Eifersüchtig?", "category_it": "Gelosia?", "category_pl": "Zazdrość?", "category_fr": "Jalousie ?", "category_ja": "嫉妬する？", "category_nl": "Jaloers?", "short_en": "Jealous Much?", "short_tr": "Kıskanır mısın?", "short_es": "¿Celos?", "short_pt": "Ciúmes?", "short_de": "Eifersüchtig?", "short_it": "Gelosia?", "short_pl": "Zazdrość?", "short_fr": "Jalousie ?", "short_ja": "嫉妬する？", "short_nl": "Jaloers?"}',
  'ok_nok',
  '#E4DDCF',
  'eye',
  'FontAwesome6',
  1, true, true, NULL, 20, true,
  true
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

-- Group order from 30 days of PostHog replay data (2026-12-10): couples who
-- came back to a mode on another day. OK mu, NOK mu? third on purpose.
UPDATE public.category_groups AS g SET order_index = v.o
FROM (VALUES
  ('daily_analysis', 0), ('scenario', 1), ('see_your_match', 2),
  ('know_each_other', 3), ('ok_nok', 4), ('who_knows_better', 5),
  ('who_is_more_likely', 6), ('scale', 7), ('rank_it', 8), ('two_truths', 9),
  ('this_or_that', 10), ('draw', 11)
) AS v(id, o)
WHERE g.id = v.id;

COMMIT;
