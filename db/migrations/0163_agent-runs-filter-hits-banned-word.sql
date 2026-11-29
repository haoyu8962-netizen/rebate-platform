-- Up Migration
-- Opens app.agent_runs.filter_hits to banned_word (规划/08 BR-AI-06 细则补条（2026-11-12）「禁用词」:
-- a sentence of model text dropped for a BR-TEXT-13 word is recorded with hit type banned_word,
-- 规划/04 §3.2; the contract's filter_hits enum already lists it). Task B3-06e.
-- Compatibility: widening only. agent_runs_filter_hits_check keeps its name and its whole shape
-- (an empty array passes; otherwise one dimension, no NULL element, every element a listed value);
-- only the listed values gain 'banned_word'. Every row the old CHECK accepted is accepted by the
-- new one; agent_runs_output_filtered_check, columns, defaults, indexes and grants are unchanged.
-- Writer: agent (couli_app, recordRunFields), as before. app.agent_runs is not a funds or
-- attribution table.
-- The new CHECK is added NOT VALID (new rows and updates are checked at once; existing rows were
-- checked by the narrower CHECK, so they hold): squawk's constraint-missing-not-valid applies, and
-- the two statements below are one replacement of the same name (precedent 0115). The next
-- migration, 0164_agent-runs-filter-hits-banned-word-validate.sql, validates it.
-- Recovery: no down migration. Undoing it is a later migration that narrows the CHECK again, once
-- no row holds banned_word.
--
-- Timeouts: DROP CONSTRAINT and ADD CONSTRAINT … NOT VALID are catalog-only but take ACCESS
-- EXCLUSIVE on app.agent_runs, held to commit (the runner uses one transaction); 5s lock wait so a
-- blocked deploy fails fast instead of queueing run admissions behind it, 30s overall as a ceiling.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE app.agent_runs DROP CONSTRAINT agent_runs_filter_hits_check;

ALTER TABLE app.agent_runs ADD CONSTRAINT agent_runs_filter_hits_check CHECK (
  CASE
    WHEN cardinality(filter_hits) = 0 THEN true
    WHEN array_ndims(filter_hits) = 1 THEN
      CASE
        WHEN array_position(filter_hits, NULL) IS NULL
          THEN filter_hits <@ ARRAY['amount', 'url', 'tpwd', 'banned_word']::text[]
        ELSE false
      END
    ELSE false
  END
) NOT VALID;
