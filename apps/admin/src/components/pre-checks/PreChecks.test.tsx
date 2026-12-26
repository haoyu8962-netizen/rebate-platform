import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { PreChecks } from './index.ts';

afterEach(cleanup);

const OK = { text: '打款开关：已开启（满足）', ok: true };
const UNMET = { text: '队列运行状态：已暂停（未满足）', ok: false };

it('[AC-ADMUI-S12-UNIT#1] 逐条照原文、原顺序列出；有未满足项时提示数量，全部满足时没有提示', () => {
  const view = render(<PreChecks items={[UNMET, OK]} />);
  const texts = (): (string | null)[] =>
    screen.getAllByRole('listitem').map((item) => item.textContent);
  expect(texts()).toEqual([UNMET.text, OK.text]);
  expect(screen.getByRole('alert').textContent).toBe('有 1 项检查未满足，提交后很可能被拒绝');

  view.rerender(<PreChecks items={[OK]} />);
  expect(texts()).toEqual([OK.text]);
  expect(screen.queryByRole('alert')).toBeNull();
});
