// CT-06zzzzzs (D10-2134): tools/ci/evidence-check.ts binds a codex review entry to gpt-6.3-astra
// (owner 2026-12-22; gpt-6.2-sol before); entries recorded with gpt-6.2-sol or gpt-6-astra before a
// switch are still accepted (transition); any other model on a codex entry, and any Codex model on an
// independent Claude entry, is refused; an independent Claude entry names the Claude model that ran,
// no version fixed (owner 2026-12-25, approvals 299); the engine checks are otherwise unchanged.
// Every evidence entry (reviews[] and spec_test_review) goes through engineProblem, so it is called
// directly.
import { expect, it } from 'vitest';
import { ENGINE_MODELS, engineProblem } from '../../../../tools/ci/evidence-check.ts';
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

it('[AC-CT-06zzzzzs#1] a codex review entry naming gpt-6.3-astra passes; ENGINE_MODELS binds codex to gpt-6.3-astra and claude-independent to no model', () => {
  expect(engineProblem(codexEntry(CODEX_MODEL))).toBeNull();
  expect(ENGINE_MODELS['codex']).toBe(CODEX_MODEL);
  expect(ENGINE_MODELS).not.toHaveProperty('claude-independent');
});

it('[AC-CT-06zzzzzs#2] transition: a codex entry naming gpt-6-astra or gpt-6.2-sol (recorded before a switch) still passes, alongside gpt-6.3-astra', () => {
  for (const model of CODEX_ACCEPTED) {
    expect(engineProblem(codexEntry(model)), `codex entry with model ${label(model)}`).toBeNull();
  }
  expect(CODEX_ACCEPTED).toContain(CODEX_MODEL_GPT62);
  expect(CODEX_ACCEPTED).toContain(CODEX_MODEL_TRANSITION);
});

it('[AC-CT-06zzzzzs#3] a codex entry naming any other model, or none, is refused, and the problem names gpt-6.3-astra', () => {
  for (const model of [...CODEX_REFUSED, NO_MODEL]) {
    const problem = engineProblem(codexEntry(model));
    expect(problem, `codex entry with model ${label(model)} must be refused`).not.toBeNull();
    expect(problem, `codex entry with model ${label(model)}`).toContain(CODEX_MODEL);
  }
});

it('[AC-CT-06zzzzzs#4] the Codex model names stay codex-only: a claude-independent entry naming gpt-6.3-astra, gpt-6.2-sol or gpt-6-astra is refused, any claude-… name passes and nothing else does', () => {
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
