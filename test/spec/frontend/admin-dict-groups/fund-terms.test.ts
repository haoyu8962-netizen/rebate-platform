import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import { GROUPS } from './helpers.ts';

interface Segment {
  prefixes: string[];
  keys: string[];
}

function hits(segment: Segment, key: string): number {
  return (
    segment.prefixes.filter((prefix) => key.startsWith(prefix)).length +
    segment.keys.filter((entry) => entry === key).length
  );
}

it('[AC-F1-08czj#2] 月结批次类型归资金术语，其余 22 个键归普通，各恰好命中一次', () => {
  const file = new URL('../../../../specs/fund-term-keys.yaml', import.meta.url);
  const spec = parseYamlLite(readFileSync(file, 'utf8')) as {
    fund_terms: Segment;
    ordinary: Segment;
  };
  for (const [group, labels] of Object.entries(GROUPS)) {
    const fund = group === 'settle_batch.kind';
    const expected = fund ? { fund_terms: 1, ordinary: 0 } : { fund_terms: 0, ordinary: 1 };
    for (const code of Object.keys(labels)) {
      const key = `admin_dict.${group}.${code}`;
      const actual = { fund_terms: hits(spec.fund_terms, key), ordinary: hits(spec.ordinary, key) };
      expect(actual, key).toEqual(expected);
    }
  }
});
