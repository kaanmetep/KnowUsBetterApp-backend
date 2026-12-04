-- "Tell me when it's on Android": emails left on the bio-link page
-- (knowusbetter.app/tt) by Android visitors while the app is iPhone-only.
--
-- Written by POST /api/waitlist (the game server, service role). One row per
-- address; used once, to announce the Android launch, then cleared.
-- unsubscribe_token is for the opt-out link in that one email.

create table if not exists public.android_waitlist (
  email text primary key check (email = lower(email) and length(email) <= 254),
  source text,
  language text,
  created_at timestamptz not null default now(),
  notified_at timestamptz,
  unsubscribe_token uuid not null default gen_random_uuid()
);

create index if not exists android_waitlist_pending_idx
  on public.android_waitlist (created_at)
  where notified_at is null;

alter table public.android_waitlist enable row level security;
-- No policies: only the service role (the game server) reads and writes it.
