// CT-06zzzzzs (D10-2134, ledger scope ④): ops/approvals.yaml gains an entry that records the
// owner's words 「Codex 对抗评审模型请修改为 gpt-6.2 sol」 and grants the switch of the review model
// to gpt-6.2-sol. Read as text: the entry is the `- id:` block holding those words; its number,
// title wording and the rest of the file are not pinned. A second entry records the owner's words of
// 2026-12-22 「改用 6.3」 and grants the switch to gpt-6.3-astra; the first stays as history.
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { APPROVALS, CODEX_MODEL, CODEX_MODEL_GPT62 } from './kit.ts';

const OWNER_WORDS = 'Codex 对抗评审模型请修改为 gpt-6.2 sol';

/** The `- id: N` entries of ops/approvals.yaml, as text blocks. */
function approvalEntries(yaml: string): string[] {
  return yaml.split(/^(?=\s*- id:\s*\d+\s*$)/m).filter((b) => /^\s*- id:\s*\d+\s*$/m.test(b));
}

/** At least one granted entry records the owner's words and names the model. */
function expectGranted(words: string, model: string): void {
  const entries = approvalEntries(readFileSync(APPROVALS, 'utf8'));
  expect(entries.length, 'ops/approvals.yaml lists its entries as "- id: N"').toBeGreaterThan(0);
  const hits = entries.filter((b) => b.includes(words));
  expect(hits.length, `entries recording the owner words 「${words}」`).toBeGreaterThan(0);
  const granted = hits.filter((b) => b.includes(model) && /^\s*granted:\s*true\s*$/m.test(b));
  expect(granted.length, `a granted entry with the owner words names ${model}`).toBeGreaterThan(0);
}

it('[AC-CT-06zzzzzs#7] ops/approvals.yaml: a granted entry records the owner words and the switch to gpt-6.2-sol', () => {
  expectGranted(OWNER_WORDS, CODEX_MODEL_GPT62);
});

it('[AC-CT-06zzzzzs#8] ops/approvals.yaml: a granted entry records the owner words 「改用 6.3」 and the switch to gpt-6.3-astra', () => {
  expectGranted('改用 6.3', CODEX_MODEL);
});
