-- "Ne Yapardın?": keep games whose answers Claude found unreadable.
-- Until now a read that returned [[NOREAD]] deleted its row, so the answers
-- were lost and the call could never be checked. Such a game now keeps its
-- row with status 'unreadable'; it holds no scenario day (the backend ignores
-- it), the players get their day and coins back exactly as before.
-- Safe to run before or after the backend deploy: without it the backend
-- falls back to deleting the row.

ALTER TABLE public.scenario_games
  DROP CONSTRAINT IF EXISTS scenario_games_status_check;
ALTER TABLE public.scenario_games
  ADD CONSTRAINT scenario_games_status_check
  CHECK (status IN ('playing', 'analyzing', 'ready', 'unreadable'));
