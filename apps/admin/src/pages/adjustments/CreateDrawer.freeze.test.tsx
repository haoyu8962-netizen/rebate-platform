// 新建调账：点提交到有结果之间，显示的就是要发出的内容（真实的写入钩子，验证弹窗换成桩）。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import { CreateDrawer } from './CreateDrawer.tsx';
import { directionLabel, reasonLabel, subjectLabel } from './model.ts';

const custom = vi.fn();
const getIdentity = () => Promise.resolve({ admin_id: 'admin-1' });
vi.mock('@refinedev/core', () => ({
  useDataProvider: () => () => ({ custom }),
  useActiveAuthProvider: () => ({ getIdentity }),
}));
vi.mock('../../components/step-up/index.ts', () => ({
  StepUpModal: (props: {
    open: boolean;
    onVerified: (token: string) => void;
    onClose: () => void;
  }): ReactElement | null =>
    props.open ? (
      <>
        <button onClick={() => props.onVerified('token')}>pass</button>
        <button onClick={props.onClose}>drop</button>
      </>
    ) : null,
}));

vi.setConfig({ testTimeout: 20_000 });
beforeEach(() => {
  // antd reads breakpoints through matchMedia, which jsdom does not provide.
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
});
afterEach(() => {
  cleanup();
  custom.mockReset();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const w = adjustmentsTexts.write;
const USER = 'c1000001-0000-4000-8000-000000000001';

/** Answers the next request when told to. */
function hold() {
  let settle: { ok: (data: unknown) => void; fail: (cause: unknown) => void } | undefined;
  custom.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        settle = { ok: (data) => resolve({ data }), fail: reject };
      }),
  );
  return {
    ok: (data: unknown = {}) => act(async () => settle?.ok(data)),
    fail: (cause: unknown) => act(async () => settle?.fail(cause)),
  };
}

/** Opens the drawer and fills in a correction of ¥100.00. */
async function filled() {
  const onCreated = vi.fn();
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CreateDrawer
        open
        planned={false}
        clock={{ now: () => 0 }}
        onClose={() => {}}
        onCreated={onCreated}
        onCheck={() => {}}
      />
    </ConfigProvider>,
  );
  await act(async () => {});
  const drawer = within(screen.getByRole('dialog'));
  const controls = () =>
    ['textbox', 'radio', 'combobox'].flatMap((role) =>
      drawer.getAllByRole(role).map((node) => (node as HTMLInputElement).disabled),
    );
  const choose = async (label: string, option: string) => {
    const field = drawer.getByLabelText(label);
    fireEvent.mouseDown(field.closest('.ant-select')!.querySelector('.ant-select-selector')!);
    const found = await screen.findAllByTitle(option);
    fireEvent.click(found.at(-1)!);
  };
  const amount = drawer.getByLabelText<HTMLInputElement>(w.labels.amount);
  const submit = () => fireEvent.click(drawer.getByRole('button', { name: w.submit }));

  fireEvent.change(drawer.getByLabelText(w.labels.user), { target: { value: USER } });
  fireEvent.click(drawer.getByRole('radio', { name: directionLabel('increase') }));
  fireEvent.change(amount, { target: { value: '100' } });
  await choose(w.labels.reason, reasonLabel('RECON_FIX'));
  await choose(w.labels.subject, subjectLabel('BAD_DEBT', null));
  await choose(w.labels.refType, '差错单');
  fireEvent.change(drawer.getByLabelText(w.labels.refId), { target: { value: '1' } });
  fireEvent.click(drawer.getByRole('button', { name: w.addRef }));
  expect(new Set(controls())).toEqual(new Set([false]));
  return { onCreated, controls, amount, submit };
}

it('[AC-ADMUI-FIX-adjustments#3] 新建调账：从点提交到有结果，所有控件都锁住；发码失败或取消验证后恢复；发出的就是显示的金额', async () => {
  const { onCreated, controls, amount, submit } = await filled();

  // The code is on its way: nothing can be edited. It fails: everything can.
  const refused = hold();
  submit();
  await waitFor(() => expect(custom).toHaveBeenCalledTimes(1));
  expect(new Set(controls())).toEqual(new Set([true]));
  await refused.fail(
    new AdminApiError({ kind: 'network', code: -1, msg: '', data: null, httpStatus: 0 }),
  );
  expect(new Set(controls())).toEqual(new Set([false]));

  // The verification is cancelled: the amount can be corrected.
  const first = hold();
  submit();
  await first.ok();
  expect(new Set(controls())).toEqual(new Set([true]));
  fireEvent.click(screen.getByText('drop'));
  expect(new Set(controls())).toEqual(new Set([false]));
  fireEvent.change(amount, { target: { value: '10' } });

  const second = hold();
  submit();
  await second.ok();
  const written = hold();
  fireEvent.click(screen.getByText('pass'));
  expect(new Set(controls())).toEqual(new Set([true]));
  expect(amount.value).toBe('10');
  const sent = custom.mock.calls.at(-1)?.[0] as { payload: unknown };
  expect(sent.payload).toMatchObject({ user_id: USER, direction: 'increase', amount_fen: 1000 });
  await written.ok({ id: 'adj_1' });
  expect(onCreated).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUI-FIX-adjustments#4] 新建调账：服务端回 5xx 后可能已经生效，内容锁住，只能原键原体再发；得到确定的拒绝才解锁', async () => {
  const { controls, submit } = await filled();
  const api = (code: number, httpStatus: number) =>
    new AdminApiError({ kind: 'api', code, msg: '', data: null, httpStatus });
  const send = async (answer: AdminApiError) => {
    const code = hold();
    submit();
    await code.ok();
    const written = hold();
    fireEvent.click(screen.getByText('pass'));
    await written.fail(answer);
    return custom.mock.calls.at(-1)?.[0] as {
      payload: unknown;
      meta: { idempotencyKey: string };
    };
  };
  const first = await send(api(50001, 500));
  expect(screen.getByText(w.unsettled)).toBeTruthy();
  expect(new Set(controls())).toEqual(new Set([true]));

  // Leaving the verification of the next try settles nothing.
  const code = hold();
  submit();
  await code.ok();
  fireEvent.click(screen.getByText('drop'));
  expect(new Set(controls())).toEqual(new Set([true]));

  const again = await send(api(20001, 400));
  expect(again.payload).toEqual(first.payload);
  expect(again.meta.idempotencyKey).toBe(first.meta.idempotencyKey);
  expect(screen.queryByText(w.unsettled)).toBeNull();
  expect(new Set(controls())).toEqual(new Set([false]));
});
