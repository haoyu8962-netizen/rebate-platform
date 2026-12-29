import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';
import { groups, keys } from './groups.ts';

it.each(Object.entries(groups))(
  '[AC-B1-34y-DICT#1] %s 的编码与中文名逐字匹配 BR-TEXT-25，不多不少',
  (group, expected) => {
    const file = new URL('../../../../contracts/texts.admin.default.json', import.meta.url);
    const { texts } = JSON.parse(readFileSync(file, 'utf8')) as { texts: Record<string, string> };
    const prefix = `admin_dict.${group}.`;
    const entries = Object.entries(texts)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, text]) => [key.slice(prefix.length), text]);
    expect(Object.fromEntries(entries)).toEqual(expected);
  },
);

interface Segment {
  prefixes: string[];
  keys: string[];
}

function hits(segment: Segment, key: string) {
  return (
    segment.prefixes.filter((prefix) => key.startsWith(prefix)).length +
    segment.keys.filter((entry) => entry === key).length
  );
}

it('[AC-B1-34y-DICT#2] 14 个键各命中普通清单一次，均不命中资金术语清单', () => {
  const file = new URL('../../../../specs/fund-term-keys.yaml', import.meta.url);
  const spec = parseYamlLite(readFileSync(file, 'utf8')) as {
    fund_terms: Segment;
    ordinary: Segment;
  };
  expect(new Set(keys).size).toBe(14);
  for (const key of keys) {
    expect(hits(spec.fund_terms, key), key).toBe(0);
    expect(hits(spec.ordinary, key), key).toBe(1);
  }
});
