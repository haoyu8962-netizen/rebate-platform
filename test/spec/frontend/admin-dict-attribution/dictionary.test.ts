import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';

const groups = {
  buy_type: { self: '自购', share: '分享' },
  scene_basis: { pid: '推广位', param: '推广参数', link: '转链记录', fallback: '兜底' },
  user_basis: { param: '推广参数', claim: '找回', admin: '管理员' },
};

it('[AC-F1-08czo#1] 三组归属字典的编码与中文名逐字匹配 BR-TEXT-25，不多不少', () => {
  const file = new URL('../../../../contracts/texts.admin.default.json', import.meta.url);
  const { texts } = JSON.parse(readFileSync(file, 'utf8')) as { texts: Record<string, string> };
  for (const [group, expected] of Object.entries(groups)) {
    const prefix = `admin_dict.${group}.`;
    const entries = Object.entries(texts)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, text]) => [key.slice(prefix.length), text]);
    expect(Object.fromEntries(entries), group).toEqual(expected);
  }
});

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

it('[AC-F1-08czo#2] 9 个键各命中普通清单一次，均不命中资金术语清单', () => {
  const file = new URL('../../../../specs/fund-term-keys.yaml', import.meta.url);
  const spec = parseYamlLite(readFileSync(file, 'utf8')) as {
    fund_terms: Segment;
    ordinary: Segment;
  };
  const keys = Object.entries(groups).flatMap(([group, labels]) =>
    Object.keys(labels).map((code) => `admin_dict.${group}.${code}`),
  );
  for (const key of keys) {
    expect(hits(spec.fund_terms, key), key).toBe(0);
    expect(hits(spec.ordinary, key), key).toBe(1);
  }
});
