-- "Ne Yapardın?": an optional hidden angle per scenario for the end-of-game
-- read (English, internal, never shown to players). Safe to apply before or
-- after the backend deploy: the server selects "*" and treats it as optional.
ALTER TABLE public.scenarios ADD COLUMN IF NOT EXISTS read_hint text;
