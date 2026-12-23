import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('[AC-F1-08czi#3] 随包字典的风控状态恰好四项，名称逐字符合 BR-TEXT-25', () => {
  const file = new URL('../../../../contracts/texts.admin.default.json', import.meta.url);
  const { texts } = JSON.parse(readFileSync(file, 'utf8')) as { texts: Record<string, string> };
  const entries = Object.entries(texts).filter(([key]) => key.startsWith('admin_dict.risk_state.'));
  expect(Object.fromEntries(entries)).toEqual({
    'admin_dict.risk_state.normal': '正常',
    'admin_dict.risk_state.frozen': '已冻结',
    'admin_dict.risk_state.appealing': '申诉中',
    'admin_dict.risk_state.banned': '已封禁',
  });
});
