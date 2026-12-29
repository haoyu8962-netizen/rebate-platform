-- Up Migration
-- Marketing campaigns of the unions: collection, calendar, venue entry and start reminders
-- (08 BR-WATCH-22, BR-ATTR-29; 01 F-H5-08; writer: catalog). Task B1-38.
-- Compatibility: additive. Three new ordinary tables in schema app; no existing object changes.
-- Recovery: restore from backup; no down migration.
--
-- campaigns: one row per campaign of one platform.
-- - source api: collected from the platform's union, unique by source_ref (the union's own id).
--   source manual: entered in the admin console; source_ref is the campaign's own id.
-- - target_ref: what the union converts into a promotion link (jd: the venue URL urlM; taobao: the
--   activity material id; pdd: `tmc:<id>`). NULL: shown only, never enterable. It is never sent to
--   a client (BR-ATTR-29).
-- - start_at / end_at: the campaign is on in [start_at, end_at).
-- - hidden_reason: NULL = shown; text_blocked (forbidden words, set by the collection) or admin.
-- - curated: an operator changed the texts or the visibility; the collection then leaves title,
--   summary, rules and hidden_reason alone and only follows times, cover and target_ref.
-- - last_seen_at: the last collection run that returned it; NULL for manual rows.
-- - ids are UUIDv7 from the application; times come from the injected Clock.
-- No retention job: rows hold no personal data and a year is some ten thousand rows.
--
-- campaign_collect_states: the collection's schedule, one row per (app, platform). A run claims it
-- with a conditional update of next_run_at, so several workers never collect the same platform at
-- the same time.
--
-- campaign_reminders: one row per pending reminder a user set. A row is physically deleted when the
-- reminder fires, when it can no longer fire, when the user cancels it and by the account deletion
-- cleanup (BR-WATCH-23), so there is no status column. No foreign key to app.users (the deletion
-- cleanup deletes the rows itself, never by cascade).
--
-- Grants: couli_app gets what the application uses; couli_readonly gets SELECT; no other role.
-- Timeouts: only new, empty tables are created; 5s lock wait so a blocked deploy fails fast, 30s
-- overall as a ceiling.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE app.campaigns (
  id uuid NOT NULL,
  app_id text NOT NULL,
  platform text NOT NULL,
  source text NOT NULL,
  source_ref text NOT NULL,
  title text NOT NULL,
  summary text,
  rules text,
  cover_url text,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  target_ref text,
  hidden_reason text,
  curated boolean NOT NULL DEFAULT false,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaigns_pkey PRIMARY KEY (id),
  CONSTRAINT campaigns_app_id_platform_source_source_ref_key
    UNIQUE (app_id, platform, source, source_ref),
  CONSTRAINT campaigns_source_check CHECK (source IN ('api', 'manual')),
  CONSTRAINT campaigns_hidden_reason_check CHECK (hidden_reason IN ('text_blocked', 'admin')),
  CONSTRAINT campaigns_window_check CHECK (end_at > start_at),
  CONSTRAINT campaigns_title_check CHECK (char_length(title) >= 1 AND char_length(title) <= 100),
  CONSTRAINT campaigns_target_ref_check CHECK (source = 'api' OR target_ref IS NULL)
);

-- The days of the calendar: rows whose window overlaps [from, to).
CREATE INDEX campaigns_app_id_end_at_start_at_idx ON app.campaigns (app_id, end_at, start_at);

CREATE TABLE app.campaign_collect_states (
  app_id text NOT NULL,
  platform text NOT NULL,
  next_run_at timestamptz NOT NULL,
  last_started_at timestamptz,
  last_success_at timestamptz,
  last_error_code text,
  last_item_count integer,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaign_collect_states_pkey PRIMARY KEY (app_id, platform)
);

CREATE TABLE app.campaign_reminders (
  id uuid NOT NULL,
  app_id text NOT NULL,
  user_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT campaign_reminders_pkey PRIMARY KEY (id),
  CONSTRAINT campaign_reminders_app_id_user_id_campaign_id_key UNIQUE (app_id, user_id, campaign_id),
  CONSTRAINT campaign_reminders_campaign_id_fkey FOREIGN KEY (campaign_id) REFERENCES app.campaigns (id)
);

-- The due scan goes from a campaign to its reminders.
CREATE INDEX campaign_reminders_campaign_id_idx ON app.campaign_reminders (campaign_id);

GRANT SELECT, INSERT, UPDATE ON app.campaigns TO couli_app;
GRANT SELECT, INSERT, UPDATE ON app.campaign_collect_states TO couli_app;
GRANT SELECT, INSERT, DELETE ON app.campaign_reminders TO couli_app;
GRANT SELECT ON app.campaigns TO couli_readonly;
GRANT SELECT ON app.campaign_collect_states TO couli_readonly;
GRANT SELECT ON app.campaign_reminders TO couli_readonly;
