import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { dictName } from '../../../../apps/admin/src/providers/dict/index.ts';
import { GROUPS } from './helpers.ts';

const file = new URL('../../../../contracts/texts.admin.default.json', import.meta.url);
const { texts } = JSON.parse(readFileSync(file, 'utf8')) as { texts: Record<string, string> };

it.each(Object.entries(GROUPS))(
  '[AC-F1-08czj#1] 四组中文名逐字等于 BR-TEXT-25，没有多余的键',
  (group, expected) => {
    const prefix = `admin_dict.${group}.`;
    const entries = Object.entries(texts)
      .filter(([key]) => key.startsWith(prefix))
      .map(([key, value]) => [key.slice(prefix.length), value]);
    expect(Object.fromEntries(entries), group).toEqual(expected);
  },
);

it('[AC-F1-08czj#5] 后台字典读取方对九个平台编码返回中文名', () => {
  const names = Object.keys(GROUPS.platform).map((code) => [code, dictName('platform', code)]);
  expect(Object.fromEntries(names)).toEqual(GROUPS.platform);
});
