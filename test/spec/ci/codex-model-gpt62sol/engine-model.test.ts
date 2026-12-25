// CT-06zzzzzs (D10-2134): tools/ci/evidence-check.ts binds a review entry to the model family of its
// engine, no version fixed (owner 2026-12-25): a codex entry names the gpt-… model that ran
// (approvals 300; gpt-6.3-astra only before, with gpt-6.2-sol and gpt-6-astra as transition names),
// an independent Claude entry the claude-… model that ran (approvals 299). Neither family passes on
// an entry of the other engine; the engine checks are otherwise unchanged.
// Every evidence entry (reviews[] and spec_test_review) goes through engineProblem, so it is called
// directly.
import { expect, it } from 'vitest';
import { engineProblem } from '../../../../tools/ci/evidence-check.ts';
import {
  CLAUDE_MODELS,
  CLAUDE_REFUSED,
  CODEX_ACCEPTED,
  CODEX_MODEL,
  CODEX_MODEL_GPT62,
  CODEX_MODEL_TRANSITION,
  CODEX_REFUSED,
  NO_MODEL,
  codexEntry,
  entry,
  independentEntry,
  label,
} from './kit.ts';

it('[AC-CT-06zzzzzs#1] a codex review entry naming gpt-6.3-astra passes; no version is fixed for either engine', () => {
  expect(engineProblem(codexEntry(CODEX_MODEL))).toBeNull();
  expect(engineProblem(codexEntry('gpt-7-future'))).toBeNull();
  expect(engineProblem(independentEntry('claude-future-9'))).toBeNull();
});

it('[AC-CT-06zzzzzs#2] a codex entry naming any gpt-… model passes, gpt-6-astra and gpt-6.2-sol (recorded before a switch) included', () => {
  for (const model of CODEX_ACCEPTED) {
    expect(engineProblem(codexEntry(model)), `codex entry with model ${label(model)}`).toBeNull();
  }
  expect(CODEX_ACCEPTED).toContain(CODEX_MODEL_GPT62);
  expect(CODEX_ACCEPTED).toContain(CODEX_MODEL_TRANSITION);
});

it('[AC-CT-06zzzzzs#3] a codex entry naming anything but a full gpt-… name (a claude-… model above all), or none, is refused, and the problem says so', () => {
  for (const model of [...CODEX_REFUSED, NO_MODEL]) {
    const problem = engineProblem(codexEntry(model));
    expect(problem, `codex entry with model ${label(model)} must be refused`).not.toBeNull();
    expect(problem, `codex entry with model ${label(model)}`).toContain(
      'engine codex runs a Codex model: the entry must say the model that ran, "gpt-…"',
    );
  }
});

it('[AC-CT-06zzzzzs#4] the Codex model names stay codex-only: a claude-independent entry naming any gpt-… model is refused, any claude-… name passes and nothing else does', () => {
  for (const model of CODEX_ACCEPTED) {
    // The same name passes on a codex entry ...
    expect(engineProblem(codexEntry(model)), `codex entry with model ${label(model)}`).toBeNull();
    // ... and is refused on an independent Claude entry.
    const problem = engineProblem(independentEntry(model));
    expect(
      problem,
      `claude-independent entry with model ${label(model)} must be refused`,
    ).not.toBeNull();
    expect(problem).toContain('claude-independent runs a Claude model');
  }
  for (const model of CLAUDE_MODELS) {
    expect(engineProblem(independentEntry(model)), label(model)).toBeNull();
  }
  for (const model of [...CLAUDE_REFUSED, NO_MODEL]) {
    expect(
      engineProblem(independentEntry(model)),
      `claude-independent entry with model ${label(model)} must be refused`,
    ).not.toBeNull();
  }
});

it('[AC-CT-06zzzzzs#5] the engine checks are otherwise unchanged: with gpt-6.3-astra a codex entry still needs engine equal to reviewer', () => {
  // Control: the entry passes as it stands, so each refusal below comes from the engine field.
  expect(engineProblem(codexEntry(CODEX_MODEL))).toBeNull();
  for (const model of CODEX_ACCEPTED) {
    const noEngine = codexEntry(model);
    delete noEngine['engine'];
    expect(engineProblem(noEngine)).toMatch(/must be "codex"/);
    expect(engineProblem(entry('codex', 'gpt', model))).toMatch(
      /must be one of codex, claude, claude-independent/,
    );
    expect(engineProblem(entry('codex', 'claude-independent', model))).toMatch(
      /engine claude-independent does not match reviewer "codex"/,
    );
    // An independent Claude review filed under reviewer codex is refused by its engine.
    expect(engineProblem(entry('claude-independent', 'codex', model))).toMatch(
      /engine codex does not match reviewer "claude-independent"/,
    );
  }
  // The orchestrator's Claude subagent: engine claude, no model bound.
  expect(engineProblem({ reviewer: 'claude', engine: 'claude' })).toBeNull();
  expect(engineProblem({ reviewer: 'claude' })).toMatch(/must be "claude"/);
});
