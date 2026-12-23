import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { earningsText, earningsTexts } from '../../../../texts/earnings.ts';
import type { EarningsSummary, MonthKey } from './model.ts';
import { MonthCompare, type Column } from './month-compare.tsx';

afterEach(cleanup);
const zero = { paid_count: 0, est_fen: 0, credited_fen: 0 };
const summary: EarningsSummary = {
  as_of: '2026-11-01T10:00:00+08:00',
  self: {
    today: zero,
    yesterday: zero,
    this_month: { ...zero, paid_count: 2, est_fen: 115 },
    last_month: { ...zero, credited_fen: -520 },
  },
  share: {
    today: zero,
    yesterday: zero,
    this_month: { ...zero, paid_count: 3, credited_fen: 1250 },
    last_month: zero,
  },
  referral: null,
};

function Fixture({ onMonth }: { onMonth: (month: MonthKey) => void }) {
  const [column, setColumn] = useState<Column | null>('self');
  return (
    <MonthCompare
      platform="jd"
      column={column}
      summary={summary}
      onChange={setColumn}
      onMonth={onMonth}
    />
  );
}

it('[AC-B4-08-COMPARE-UNIT#1] 自购与分享只比较当前平台的两个月，保留负数并可切回上月汇总', async () => {
  const user = userEvent.setup();
  const change = vi.fn();
  render(<Fixture onMonth={change} />);
  const table = within(screen.getByRole('table'));
  expect(screen.getByText('余额流水不分平台。')).toBeTruthy();
  expect(table.getByText('¥1.15')).toBeTruthy();
  expect(table.getByText('-¥5.2')).toBeTruthy();
  expect(table.queryByText('¥12.5')).toBeNull();
  await user.click(screen.getByRole('radio', { name: earningsText('earnings.section.share') }));
  expect(table.getByText('¥12.5')).toBeTruthy();
  expect(table.queryByText('¥1.15')).toBeNull();
  expect(screen.getByText(earningsTexts.orderPath.share)).toBeTruthy();
  expect(screen.getByText('余额流水不分平台。')).toBeTruthy();
  await user.click(
    screen.getByRole('button', {
      name: earningsTexts.viewSummary(earningsText('earnings.period.last_month')),
    }),
  );
  expect(change).toHaveBeenCalledExactlyOnceWith('last_month');
});
