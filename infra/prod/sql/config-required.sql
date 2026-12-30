-- First release only (B1-26c): the keys /v1/config needs before the admin console can be used.
-- Run after the first migration, as postgres in database couli. Existing values are kept.
-- psql variables, both required: h5_release (the H5 version deployed), kf_url (customer service link).
\set ON_ERROR_STOP on
BEGIN;
INSERT INTO app.config_items (app_id, key, value, updated_by) VALUES
  ('couli', 'h5_base_url', '"https://h5.couliapp.com"'::jsonb, 'ops-prod-init'),
  ('couli', 'h5_release.stable', to_jsonb(:'h5_release'::text), 'ops-prod-init'),
  ('couli', 'kf', jsonb_build_object('url', :'kf_url'::text), 'ops-prod-init'),
  ('couli', 'legal.privacy.version', '1'::jsonb, 'ops-prod-init'),
  ('couli', 'legal.privacy.min_version', '1'::jsonb, 'ops-prod-init'),
  ('couli', 'legal.agreement.version', '1'::jsonb, 'ops-prod-init'),
  ('couli', 'share_domains', '["s.couliapp.cn"]'::jsonb, 'ops-prod-init')
ON CONFLICT (app_id, key) DO NOTHING;
COMMIT;
