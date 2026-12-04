-- Announcements created from an admin push: shown only to the languages the
-- push went to (NULL = every language), and marked so the panel can tell them apart.
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS languages text[];
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS source text;
