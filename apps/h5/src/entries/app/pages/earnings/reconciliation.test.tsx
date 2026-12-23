import { onlineManager } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import { ApiError, type H5ApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { t } from '../../../../shared/texts.ts';
import { earningsText, earningsTexts } from '../../../../texts/earnings.ts';
import { MemoryRouter } from '../help/router.ts';
import { EarningsPage } from './earnings-page.tsx';
import type { EarningsSummary } from './model.ts';

vi.mock('@couli/bridge-sdk', async (original) => ({
  ...(await original<typeof import('@couli/bridge-sdk')>()),
  has: (method: string) => (method === 'app.getConfig' ? method : null),
  call: () => Promise.resolve({ values: { features: { platform_status: { jd: 'on' } } } }),
}));
const clients: ReturnType<typeof createQueryClient>[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  onlineManager.setOnline(true);
});
const zero = { paid_count: 0, est_fen: 0, credited_fen: 0 };
const periods = { today: zero, yesterday: zero, this_month: zero, last_month: zero };
const summary: EarningsSummary = {
  as_of: '2026-11-01T10:00:00+08:00',
  self: periods,
  share: periods,
  referral: null,
};
function mount(first: unknown, second: unknown = summary, route = '/earnings') {
  const request = vi.fn().mockResolvedValueOnce(first).mockResolvedValue(second);
  const client = createQueryClient();
  clients.push(client);
  render(
    createQueryProvider(
      <ApiProvider api={{ request } as unknown as H5ApiClient}>
        <MemoryRouter initialEntries={[route]}>
          <EarningsPage />
        </MemoryRouter>
      </ApiProvider>,
      client,
    ),
  );
  return request;
}

it('[AC-B4-08-EARNINGS-UNIT#1] 部分数据缺失时保留正常栏与负数；主动重试恢复，保留原平台', async () => {
  const user = userEvent.setup();
  let restore!: (value: EarningsSummary) => void;
  const pending = new Promise<EarningsSummary>((resolve) => {
    restore = resolve;
  });
  const request = mount(
    {
      ...summary,
      self: { ...periods, this_month: null },
      share: { ...periods, this_month: { ...zero, credited_fen: -520 } },
    },
    pending,
    '/earnings?platform=jd',
  );
  const failure = await screen.findByText(t('state.load_failed.title'));
  const self = within(failure.closest('section')!);
  expect(self.getByText(earningsText('earnings.section.self'))).toBeTruthy();
  expect(self.getByText(t('state.load_failed.desc'))).toBeTruthy();
  expect(self.queryByText('—')).toBeNull();
  const share = screen.getByText('-¥5.2');
  expect(screen.queryByText(/已结算金额为负|扣回与调整/)).toBeNull();
  expect(request).toHaveBeenCalledTimes(1);
  const retry = self.getByRole('button', { name: t('state.retry') });
  await user.click(retry);
  expect(retry.getAttribute('aria-busy')).toBe('true');
  expect(retry.textContent).toBe(t('state.loading'));
  expect(document.activeElement).toBe(retry);
  expect(screen.getByText('-¥5.2')).toBe(share);
  expect(screen.getByRole('button', { name: '京东' }).getAttribute('aria-pressed')).toBe('true');
  restore(summary);
  await waitFor(() => expect(screen.queryByText(t('state.load_failed.title'))).toBeNull());
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('GET', '/v1/earnings/summary', {
    params: { query: { platform: 'jd' } },
  });
});
it('[AC-B4-08-EARNINGS-UNIT#2] 筛选无结果可一键返回所有平台，不显示未开放的邀请核对入口', async () => {
  const user = userEvent.setup();
  const request = mount(summary, summary, '/earnings?platform=jd');
  await user.click(await screen.findByRole('button', { name: earningsTexts.filterReset }));
  await screen.findByText(earningsText('earnings.section.self'));
  expect(screen.queryByText(earningsTexts.checkInvitation)).toBeNull();
  expect(request).toHaveBeenLastCalledWith('GET', '/v1/earnings/summary', {
    params: { query: {} },
  });
});
it('[AC-B4-08-EARNINGS-UNIT#3] 邀请收益单独说明入账与隐私，仅使用看板汇总，不读取好友或订单', async () => {
  const user = userEvent.setup();
  const value = { est_fen: 200, credited_fen: 100 };
  const request = mount({ ...summary, referral: { this_month: value, last_month: value } });
  await user.click(await screen.findByRole('button', { name: earningsTexts.checkInvitation }));
  const note = screen.getByRole('dialog').textContent;
  expect(note).toContain(earningsTexts.checkReferral);
  expect(note).toContain('包括邀请分佣入账和好友推广奖励');
  expect(note).toContain('扣回、补差、邀请奖励不计入已结算金额');
  expect(request).toHaveBeenCalledExactlyOnceWith('GET', '/v1/earnings/summary', {
    params: { query: {} },
  });
});

it('核对本月和上月邀请金额，切换到今日仍保留月汇总，统计说明不发请求', async () => {
  const user = userEvent.setup();
  const request = mount({
    ...summary,
    referral: {
      this_month: { est_fen: 804, credited_fen: 100 },
      last_month: { est_fen: 0, credited_fen: -51 },
    },
  });
  const table = await screen.findByRole('table', {
    name: earningsText('earnings.section.referral'),
  });
  const amounts = () =>
    within(table)
      .getAllByRole('cell')
      .map((cell) => cell.textContent);
  expect(amounts()).toEqual(['¥8.04', '¥1', '¥0', '-¥0.51']);
  await user.click(screen.getByRole('radio', { name: earningsText('earnings.period.today') }));
  expect(amounts()).toEqual(['¥8.04', '¥1', '¥0', '-¥0.51']);
  await user.click(screen.getByRole('button', { name: earningsTexts.statistics }));
  expect(screen.getByRole('dialog').textContent).toContain(earningsTexts.billing);
  expect(request).toHaveBeenCalledTimes(1);
});

it('[AC-B4-08-EARNINGS-UNIT#4] 缺失金额用读屏占位，笔数同样处理，真实零不变', async () => {
  const user = userEvent.setup();
  mount({
    ...summary,
    self: { ...periods, this_month: { paid_count: -1, est_fen: null, credited_fen: 0 } },
    referral: { this_month: zero, last_month: { credited_fen: 0 } },
  });
  const label = t('state.value_missing.a11y');
  const self = within(
    (await screen.findByText(earningsText('earnings.section.self'))).closest('section')!,
  );
  expect(self.getByText('¥0')).toBeTruthy();
  expect(self.getAllByText('—')).toHaveLength(2);
  const expectReadable = (nodes: HTMLElement[]) => {
    expect(nodes).toHaveLength(2);
    for (const node of nodes) {
      expect(node.classList.contains('sr-only')).toBe(true);
      expect(node.previousElementSibling?.getAttribute('aria-hidden')).toBe('true');
    }
  };
  expectReadable(self.getAllByText(label));
  const referral = within(screen.getByRole('table'));
  expect(referral.getByText(label).previousElementSibling?.textContent).toBe('—');
  expect(referral.getAllByText('¥0')).toHaveLength(3);
  await user.click(self.getByRole('button', { name: earningsTexts.compareColumn.self }));
  const compare = within(within(screen.getByRole('dialog')).getByRole('table'));
  expectReadable(compare.getAllByText(label));
  expect(compare.getAllByText('—')).toHaveLength(2);
  expect(compare.getAllByText('¥0')).toHaveLength(3);
});

it('[AC-B4-08-EARNINGS-UNIT#5] 邀请两月全缺只替换邀请栏，分享两月全缺时对比可重试', async () => {
  const user = userEvent.setup();
  const request = mount({
    ...summary,
    share: null,
    referral: { this_month: null, last_month: null },
  });
  const section = within(
    (await screen.findByText(earningsText('earnings.section.referral'))).closest('section')!,
  );
  expect(section.getByRole('alert').textContent).toContain(t('state.load_failed.title'));
  expect(screen.queryByRole('table')).toBeNull();
  await user.click(screen.getByRole('button', { name: earningsTexts.compareColumn.self }));
  const dialog = within(screen.getByRole('dialog'));
  await user.click(dialog.getByRole('radio', { name: earningsText('earnings.section.share') }));
  await user.click(dialog.getByRole('button', { name: t('state.retry') }));
  await waitFor(() => expect(dialog.getByRole('table')).toBeTruthy());
  expect(request).toHaveBeenCalledTimes(2);
});

it.each([earningsTexts.compareColumn.self, earningsTexts.statistics])(
  '[AC-B4-08-EARNINGS-UNIT#6] %s 弹层内下拉不刷新',
  async (name) => {
    const request = mount(summary);
    await userEvent.click(await screen.findByRole('button', { name }));
    const dialog = screen.getByRole('dialog');
    fireEvent.touchStart(dialog, { touches: [{ clientY: 10 }] });
    fireEvent.touchMove(dialog, { touches: [{ clientY: 110 }] });
    fireEvent.touchEnd(dialog);
    expect(request).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(earningsTexts.refreshing)).toBeNull();
  },
);

it.each(['est_fen', 'credited_fen'])(
  '[AC-B4-08-EARNINGS-UNIT#7] %s 过长时同栏两格一起缩小，其他栏保持大字号',
  async (field) => {
    mount({
      ...summary,
      self: { ...periods, this_month: { ...zero, [field]: 987654 } },
      share: { ...periods, this_month: { ...zero, est_fen: 812, credited_fen: 12345 } },
    });
    await screen.findByText('¥9876.54');
    for (const amount of ['¥9876.54', '¥0', '¥8.12', '¥123.45']) {
      const classes = screen.getByText(amount).classList;
      const compact = amount === '¥9876.54' || amount === '¥0';
      for (const prefix of ['text', 'leading']) {
        expect(classes.contains(`${prefix}-couli-title`)).toBe(compact);
        expect(classes.contains(`${prefix}-couli-heading`)).toBe(!compact);
      }
    }
  },
);

it('[AC-F1-12b-EARN#25] 按月对比重试保持焦点，不重复请求，同文失败再播报，成功恢复表格', async () => {
  const user = userEvent.setup();
  const request = mount({ ...summary, share: null });
  let fail!: () => void;
  request.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = () => reject(new Error('offline'));
      }),
  );
  await user.click(await screen.findByRole('button', { name: earningsTexts.compareColumn.self }));
  const dialog = within(screen.getByRole('dialog'));
  const share = dialog.getByRole('radio', { name: earningsText('earnings.section.share') });
  await user.click(share);
  const initial = dialog.getByRole('alert');
  expect(dialog.queryByText(earningsTexts.ledgerPlatforms)).toBeNull();
  const retry = dialog.getByRole('button', { name: t('state.retry') });
  await user.dblClick(retry);
  await waitFor(() => expect(retry.getAttribute('aria-busy')).toBe('true'));
  expect(retry.textContent).toBe(t('state.loading'));
  expect(request).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(retry);
  fail();
  const failure = await dialog.findByRole('alert');
  expect(failure).not.toBe(initial);
  expect(failure.textContent).toBe(t('state.load_failed.title') + t('state.load_failed.desc'));
  expect(document.activeElement).toBe(retry);
  await user.click(dialog.getByRole('button', { name: t('state.retry') }));
  expect(await dialog.findByRole('table')).toBeTruthy();
  expect(dialog.queryByRole('alert')).toBeNull();
  expect(document.activeElement).toBe(dialog.getByRole('table'));
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([10405, 50001, 50302])(
  '[AC-F1-12b-EARN#24] 按月对比重试返回 %i 只显示对应说明，版本过低时不再重试',
  async (code) => {
    const user = userEvent.setup();
    const request = mount({ ...summary, share: null });
    request.mockRejectedValueOnce(new ApiError(code, 'raw'));
    const compare = await screen.findByRole('button', { name: earningsTexts.compareColumn.self });
    await user.click(compare);
    const dialog = within(screen.getByRole('dialog'));
    await user.click(dialog.getByRole('radio', { name: earningsText('earnings.section.share') }));
    await user.click(dialog.getByRole('button', { name: t('state.retry') }));
    await dialog.findByText(t(`error.${code}`));
    expect(dialog.getByRole('alert').textContent).toBe(
      t('state.load_failed.title') + t(`error.${code}`),
    );
    expect(dialog.queryByRole('button', { name: t('state.retry') }) === null).toBe(code === 10405);
    if (code === 10405) expect(document.activeElement).toBe(dialog.getByRole('alert'));
    expect(request).toHaveBeenCalledTimes(2);
  },
);

const noReferral = { this_month: null, last_month: null };
const restored: EarningsSummary = {
  ...summary,
  referral: { this_month: zero, last_month: zero },
};
const sectionTitle = (column: 'self' | 'referral') =>
  screen.getByRole('heading', { level: 2, name: earningsText(`earnings.section.${column}`) });
const loadFailed = () => screen.queryByText(t('state.load_failed.title'));

it('断网时点某栏【重试】立刻报失败并放开按钮，联网后再点恢复', async () => {
  const user = userEvent.setup();
  const request = mount({ ...summary, self: null });
  request.mockImplementation(() =>
    onlineManager.isOnline()
      ? Promise.resolve(summary)
      : Promise.reject(new TypeError('Failed to fetch')),
  );
  const failure = await screen.findByText(t('state.load_failed.title'));
  const self = within(failure.closest('section')!);
  act(() => onlineManager.setOnline(false));
  await user.click(self.getByRole('button', { name: t('state.retry') }));
  expect((await screen.findByText(t('h5.load_failed'))).getAttribute('role')).toBe('alert');
  const retry = self.getByRole('button', { name: t('state.retry') });
  expect(retry.getAttribute('aria-busy')).not.toBe('true');
  expect(request).toHaveBeenCalledTimes(2);

  act(() => onlineManager.setOnline(true));
  await user.click(retry);
  await waitFor(() => expect(loadFailed()).toBeNull());
  expect(screen.queryByText(t('h5.load_failed'))).toBeNull();
  expect(request).toHaveBeenCalledTimes(3);
});

it('断网时带平台参数打开，不停在骨架，联网后点【重试】恢复并保留平台', async () => {
  const user = userEvent.setup();
  onlineManager.setOnline(false);
  const request = mount(null, summary, '/earnings?platform=jd');
  request
    .mockReset()
    .mockImplementation(() =>
      onlineManager.isOnline()
        ? Promise.resolve(summary)
        : Promise.reject(new TypeError('Failed to fetch')),
    );
  expect(await screen.findByText(t('h5.load_failed'))).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);

  act(() => onlineManager.setOnline(true));
  await user.click(screen.getByRole('button', { name: t('h5.retry') }));
  await screen.findByText(earningsText('earnings.section.self'));
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith('GET', '/v1/earnings/summary', {
    params: { query: { platform: 'jd' } },
  });
});

it.each(['self', 'referral'] as const)(
  '%s 栏【重试】成功后焦点落到该栏标题，不掉到 body',
  async (column) => {
    const user = userEvent.setup();
    mount(
      column === 'self' ? { ...restored, self: null } : { ...restored, referral: noReferral },
      restored,
    );
    await screen.findByText(t('state.load_failed.title'));
    const before = sectionTitle(column);
    await user.click(screen.getByRole('button', { name: t('state.retry') }));
    await waitFor(() => expect(loadFailed()).toBeNull());
    expect(sectionTitle(column)).toBe(before);
    expect(document.activeElement).toBe(before);
  },
);

// 移到别的按钮时，就算代码抢了焦点，React 提交后也会把它还回去；点空白处（焦点在 body）才测得出抢焦点。
it.each(['别的按钮', '空白处'])('某栏重试等待期间焦点已移到%s时，恢复后不抢焦点', async (where) => {
  const user = userEvent.setup();
  let restore!: (value: EarningsSummary) => void;
  mount(
    { ...summary, self: null },
    new Promise<EarningsSummary>((resolve) => {
      restore = resolve;
    }),
  );
  await screen.findByText(t('state.load_failed.title'));
  const retry = screen.getByRole('button', { name: t('state.retry') });
  await user.click(retry);
  expect(document.activeElement).toBe(retry);
  if (where === '空白处') await user.click(screen.getByRole('main'));
  else await user.tab();
  const moved =
    where === '空白处'
      ? document.body
      : screen.getByRole('button', { name: earningsTexts.compareColumn.share });
  expect(document.activeElement).toBe(moved);
  restore(summary);
  await waitFor(() => expect(loadFailed()).toBeNull());
  expect(document.activeElement).toBe(moved);
});
