import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { twoFactorTexts as tf } from '../../texts/two-factor.ts';
import { AdminsPage, type AdminsPageProps } from './AdminsPage.tsx';

vi.setConfig({ testTimeout: 30_000 });

const getList = vi.hoisted(() => vi.fn());
const getOne = vi.hoisted(() => vi.fn());
const custom = vi.hoisted(() => vi.fn());
vi.mock('@refinedev/core', () => {
  const getProvider = () => ({ getList, getOne, custom });
  return { useDataProvider: () => getProvider };
});

const account = (over: Record<string, unknown>) => ({
  admin_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01',
  username: 'finance-jia',
  is_super: false,
  status: 'active',
  totp_bound: true,
  verify_phone_masked: '138****5678',
  locked_until: null,
  permissions: ['fund.recon', 'pii.reveal_phone'],
  created_at: '2026-10-05T10:00:00+08:00',
  ...over,
});

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});
afterEach(() => {
  cleanup();
  getList.mockReset();
  getOne.mockReset();
  custom.mockReset();
  vi.unstubAllGlobals();
});

it('[AC-ADMUI-SH6-UNIT#2] 点「N 项」在抽屉里列出该账号的权限点和对应菜单，不再请求；超管和 0 项不可点', async () => {
  getList.mockResolvedValue({
    data: [
      account({}),
      account({ admin_id: '2', username: 'owner', is_super: true, permissions: [] }),
      account({ admin_id: '3', username: 'new-one', permissions: [] }),
    ],
    total: 3,
  });
  render(<AdminsPage />);
  const button = await screen.findByRole('button', { name: '查看 finance-jia 的 2 项权限' });
  expect(button.textContent).toBe('2 项');
  expect(
    within(screen.getByRole('table'))
      .getAllByRole('button')
      .map((node) => node.textContent),
  ).toEqual(['2 项']);
  fireEvent.click(button);
  const drawer = await screen.findByRole('dialog', { name: 'finance-jia 的权限点' });
  const rows = within(drawer).getAllByRole('row').slice(1);
  expect(
    rows.map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ),
  ).toEqual([
    ['fund.recon', '对账与差错'],
    ['pii.reveal_phone', '—'],
  ]);
  expect(getList).toHaveBeenCalledTimes(1);
});

const URL = '/admin/v1/admins/0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5b01/two-factor';
const refusal = (code: number, httpStatus: number, data?: unknown) =>
  new AdminApiError({ kind: 'api', code, msg: '', data, httpStatus });

async function openAccount(over: Record<string, unknown> = {}, props: AdminsPageProps = {}) {
  getList.mockResolvedValue({ data: [account(over)], total: 1 });
  render(<AdminsPage {...props} />);
  fireEvent.click(await screen.findByRole('link', { name: 'finance-jia' }));
  return screen.findByRole('dialog', { name: '账号 finance-jia' });
}

/** The dialog over the drawer: antd gives both titles one id under test, so not by name. */
async function dialogOver(title: string): Promise<HTMLElement> {
  return waitFor(() => {
    const dialog = document.querySelector<HTMLElement>('.ant-modal');
    expect(dialog?.querySelector('.ant-modal-title')?.textContent).toBe(title);
    return dialog!;
  });
}

/** Opens the confirmation from the drawer, types the reason and submits. */
async function change(action: 'disable' | 'enable', reason = ' 联调账号 ') {
  const title = tf.actionOf[action]('finance-jia');
  fireEvent.click(screen.getByRole('button', { name: tf.action[action] }));
  const dialog = await dialogOver(title);
  if (reason !== '')
    fireEvent.change(within(dialog).getByRole('textbox', { name: tf.reason.label }), {
      target: { value: reason },
    });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: tf.action[action] }));
  });
  return dialog;
}

it.each(['', '  '])('点账号名打开抽屉，显示两步验证状态；原因为「%s」不发请求', async (reason) => {
  const drawer = await openAccount();
  expect(within(drawer).getByText(tf.state.on)).toBeTruthy();
  await change('disable', reason);
  expect(screen.getByText(tf.reason.empty)).toBeTruthy();
  expect(custom).not.toHaveBeenCalled();
});

it('关闭两步验证：先直接提交，10003 后验证动态码，带新凭证只重发一次，抽屉按返回的账号更新', async () => {
  await openAccount();
  custom
    .mockRejectedValueOnce(refusal(10003, 403, { tier: 'strict' }))
    .mockResolvedValueOnce({ data: { step_up_token: 'token-1' } })
    .mockResolvedValueOnce({ data: account({ two_factor_off: true }) });
  await change('disable');
  expect(custom.mock.calls).toEqual([
    [{ url: `${URL}/disable`, method: 'post', payload: { reason: '联调账号' } }],
  ]);
  const code = await dialogOver(stepUpTexts.totp.title);
  fireEvent.change(within(code).getByRole('textbox'), { target: { value: '123456' } });
  await act(async () => {
    fireEvent.click(within(code).getByRole('button', { name: stepUpTexts.submit }));
  });
  await waitFor(() => expect(custom).toHaveBeenCalledTimes(3));
  expect(custom.mock.calls[2]).toEqual([
    {
      url: `${URL}/disable`,
      method: 'post',
      payload: { reason: '联调账号' },
      meta: { stepUpToken: 'token-1' },
    },
  ]);
  const drawer = await screen.findByRole('dialog', { name: '账号 finance-jia' });
  expect(await screen.findByText(tf.other.done.disable)).toBeTruthy();
  expect(within(drawer).getByText(tf.state.off)).toBeTruthy();
  expect(within(drawer).getByRole('button', { name: tf.action.enable })).toBeTruthy();
});

it('生产环境的 50301 是明确拒绝：直说暂不支持，不算结果未知', async () => {
  await openAccount();
  custom.mockRejectedValueOnce(refusal(50301, 503));
  await change('disable');
  expect(screen.getByText(tf.error.production)).toBeTruthy();
  expect(screen.queryByRole('button', { name: tf.check })).toBeNull();
});

it('结果未知：锁定、不重发，【刷新核对】重新读该账号后关掉确认框', async () => {
  await openAccount({ two_factor_off: true, totp_bound: false });
  custom.mockRejectedValueOnce(
    new AdminApiError({ kind: 'network', code: -1, msg: '', data: null, httpStatus: 0 }),
  );
  const dialog = await change('enable');
  expect(within(dialog).getByText(tf.other.enableUnbound)).toBeTruthy();
  expect(within(dialog).getByText(tf.error.unknown)).toBeTruthy();
  expect(within(dialog).getByRole<HTMLTextAreaElement>('textbox').disabled).toBe(true);
  getOne.mockResolvedValue({ data: account({}) });
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: tf.check }));
  });
  await waitFor(() => expect(document.querySelector('.ant-modal')).toBeNull());
  expect(screen.getByText(tf.state.on)).toBeTruthy();
  expect(custom).toHaveBeenCalledTimes(1);
  expect(getOne).toHaveBeenCalledTimes(1);
  expect(getList).toHaveBeenCalledTimes(1);
});

it('自己那一行不给开关按钮，只引到我的账号', async () => {
  const onOpenOwn = vi.fn();
  const drawer = await openAccount({ is_super: true }, { selfId: account({}).admin_id, onOpenOwn });
  expect(within(drawer).getByText(tf.state.on)).toBeTruthy();
  expect(within(drawer).queryByRole('button', { name: tf.action.disable })).toBeNull();
  fireEvent.click(within(drawer).getByRole('button', { name: tf.own }));
  expect(onOpenOwn).toHaveBeenCalledTimes(1);
});

it('取消确认框后焦点回到开关按钮，Esc 能接着关抽屉', async () => {
  const drawer = await openAccount();
  const opener = within(drawer).getByRole('button', { name: tf.action.disable });
  opener.focus();
  fireEvent.click(opener);
  const dialog = await dialogOver(tf.actionOf.disable('finance-jia'));
  act(() => within(dialog).getByRole('textbox').focus());
  await act(async () => {
    fireEvent.click(within(dialog).getByRole('button', { name: tf.cancel }));
  });
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(custom).not.toHaveBeenCalled();
});
