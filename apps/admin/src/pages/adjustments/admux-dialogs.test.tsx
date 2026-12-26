// 后台体验 D-3 / D-4（新建调账抽屉）、D-6（红冲后余额为负）、N-1（坏账核销拦截提示）的单元测试。
// 写入与读取不在这里测：useAdjustmentWrite 与 useRead 都换成桩，打开不发任何请求。
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import { componentsTexts } from '../../texts/components.ts';
import { ApproveDialog } from './ApproveDialog.tsx';
import { CreateDrawer } from './CreateDrawer.tsx';
import { directionLabel, reasonLabel, type Adjustment, type Writeoff } from './model.ts';
import { ReverseDialog } from './ReverseDialog.tsx';
import { WriteNotices } from './WriteNotices.tsx';
import { WriteoffApproveDialog } from './WriteoffApproveDialog.tsx';
import { WriteoffsTab } from './WriteoffsTab.tsx';

const submit = vi.fn();
let undetermined = false;
let busy = false;
vi.mock('./useAdjustmentWrite.tsx', () => ({
  useAdjustmentWrite: () => ({
    busy,
    unknown: false,
    undetermined,
    phoneMissing: false,
    stepUp: null,
    submit,
    retry: vi.fn(),
  }),
}));
const read = vi.fn<(...args: unknown[]) => unknown>(() => ({ status: 'idle' }));
vi.mock('./useRead.ts', () => ({ useRead: (...args: unknown[]) => read(...args) }));

// antd Modal / Drawer 在 jsdom 下注入样式后 getComputedStyle 变慢，单条可能超过默认 5 秒。
vi.setConfig({ testTimeout: 20_000 });

const w = adjustmentsTexts.write;
const clock = { now: () => 0 };

beforeEach(() => {
  // antd Descriptions reads breakpoints through matchMedia, which jsdom does not provide.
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
  vi.unstubAllGlobals();
  submit.mockReset();
  undetermined = false;
  busy = false;
  read.mockReset();
  read.mockImplementation(() => ({ status: 'idle' }));
});

function renderCreate(onClose: () => void): HTMLElement {
  // Without motion: jsdom never ends a leave animation, so a closed dialog would stay in the page.
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CreateDrawer
        open
        planned={false}
        clock={clock}
        onClose={onClose}
        onCreated={() => {}}
        onCheck={() => {}}
      />
    </ConfigProvider>,
  );
  return screen.getByRole('dialog');
}

function pressEscape(node: HTMLElement): void {
  fireEvent.keyDown(node, { key: 'Escape', code: 'Escape', keyCode: 27 });
}

it('[AC-ADMUX-D-4-UNIT#1] 新建调账：没填任何内容时按 Esc 直接关，不问', () => {
  const onClose = vi.fn();
  const drawer = renderCreate(onClose);
  pressEscape(drawer);
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(w.discard.title)).toBeNull();
});

it('[AC-ADMUX-D-4-UNIT#2] 新建调账：填了内容按 Esc 先问；【继续填写】留着已填，【放弃】才关；不发请求', async () => {
  const onClose = vi.fn();
  const drawer = renderCreate(onClose);
  fireEvent.change(within(drawer).getByLabelText(w.labels.amount), { target: { value: '100' } });
  pressEscape(drawer);
  await waitFor(() => expect(screen.getAllByText(w.discard.title).length).toBeGreaterThan(0));
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: w.discard.keep }));
  await waitFor(() => expect(screen.queryByRole('button', { name: w.discard.keep })).toBeNull());
  expect(onClose).not.toHaveBeenCalled();
  expect((within(drawer).getByLabelText(w.labels.amount) as HTMLInputElement).value).toBe('100');
  pressEscape(drawer);
  await waitFor(() => expect(screen.getByRole('button', { name: w.discard.discard })).toBeTruthy());
  fireEvent.click(screen.getByRole('button', { name: w.discard.discard }));
  await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  expect(submit).not.toHaveBeenCalled();
});

it('[AC-ADMUX-D-4-UNIT#3] 新建调账：填了内容点【取消】照旧直接关，不问', () => {
  const onClose = vi.fn();
  const drawer = renderCreate(onClose);
  fireEvent.change(within(drawer).getByLabelText(w.labels.amount), { target: { value: '100' } });
  fireEvent.click(within(drawer).getByRole('button', { name: w.cancel }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(w.discard.title)).toBeNull();
});

it('[AC-ADMUI-FIX-adjustments#2] 新建调账与红冲：点了提交、验证码还没发出时，已填内容就不能再改', () => {
  busy = true;
  const drawer = within(renderCreate(() => {}));
  const enabled = [...drawer.getAllByRole('textbox'), ...drawer.getAllByRole('radio')].filter(
    (node) => !(node as HTMLInputElement).disabled,
  );
  expect(enabled).toEqual([]);
  cleanup();
  render(
    <ReverseDialog
      item={original()}
      planned={false}
      clock={clock}
      onClose={() => {}}
      onReversed={() => {}}
      onStale={() => {}}
      onCheck={() => {}}
    />,
  );
  const note = screen.getByLabelText(w.reverse.noteLabel) as HTMLTextAreaElement;
  expect(note.disabled).toBe(true);
});

it('[AC-ADMUX-D-3-UNIT#1] 新建调账：记账预览放在底栏按钮旁（始终在视线内）', async () => {
  const drawer = renderCreate(() => {});
  const user = 'c1000001-0000-4000-8000-000000000001';
  fireEvent.change(within(drawer).getByLabelText(w.labels.user), { target: { value: user } });
  fireEvent.click(within(drawer).getByRole('radio', { name: directionLabel('increase') }));
  fireEvent.change(within(drawer).getByLabelText(w.labels.amount), { target: { value: '1' } });
  const reason = within(drawer).getByLabelText(w.labels.reason);
  fireEvent.mouseDown(reason.closest('.ant-select')!.querySelector('.ant-select-selector')!);
  fireEvent.click(await screen.findByTitle(reasonLabel('RECON_FIX')));
  const footer = drawer.querySelector<HTMLElement>('.ant-drawer-footer');
  expect(footer).not.toBeNull();
  const preview = w.preview(user, directionLabel('increase'), '¥1.00', reasonLabel('RECON_FIX'));
  await waitFor(() => expect(within(footer!).getByText(preview)).toBeTruthy());
  expect(within(footer!).getByRole('button', { name: w.submit })).toBeTruthy();
});

it('[AC-ADMUI-MO-UNIT#5] 新建调账：校验不过时第一个有错的字段滚到可见处，不发请求', async () => {
  const shown: string[] = [];
  const scrollIntoView = vi.fn(function scroll(this: Element) {
    shown.push(this.id);
  });
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    value: scrollIntoView,
  });
  try {
    const drawer = renderCreate(() => {});
    const user = within(drawer).getByLabelText(w.labels.user);
    const amount = within(drawer).getByLabelText(w.labels.amount);
    fireEvent.change(user, { target: { value: 'c1000001-0000-4000-8000-000000000001' } });
    fireEvent.click(within(drawer).getByRole('radio', { name: directionLabel('increase') }));
    fireEvent.click(within(drawer).getByRole('button', { name: w.submit }));
    await waitFor(() => expect(shown).toEqual([amount.id]));
    fireEvent.change(user, { target: { value: '' } });
    fireEvent.click(within(drawer).getByRole('button', { name: w.submit }));
    await waitFor(() => expect(shown).toEqual([amount.id, user.id]));
    expect(submit).not.toHaveBeenCalled();
  } finally {
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
});

it('[AC-ADMUI-MO-UNIT#6] 结果未知时，笼统的「提交失败」并进未知提示，不单独标红；明确的拒绝仍单独显示', () => {
  const alerts = () => screen.queryAllByRole('alert').map((node) => node.textContent);
  const view = render(<WriteNotices unknown={undefined} error={undefined} />);
  expect(alerts()).toEqual([]);
  view.rerender(<WriteNotices unknown={undefined} error={w.errors.failed} />);
  expect(alerts()).toEqual([w.errors.failed]);
  view.rerender(<WriteNotices unknown={w.unknown} error={w.errors.failed} />);
  expect(alerts()).toEqual([w.unknown + w.errors.failed]);
  view.rerender(<WriteNotices unknown={w.unknown} error={w.errors.forbidden} />);
  expect(alerts()).toEqual([w.unknown, w.errors.forbidden]);
});

function original(): Adjustment {
  return {
    adjust_id: 'ad_1',
    user_id: 'u_1',
    direction: 'increase',
    amount_fen: 10000,
    reason_code: 'RECON_FIX',
    status: 'APPROVED',
    reversed_by_adjust_id: null,
    reverses_adjust_id: null,
    created_by: null,
    created_at: '2026-11-18T00:00:00+08:00',
  } as unknown as Adjustment;
}

function renderReverse(afterFen: number): HTMLElement {
  read.mockImplementation(() => ({
    status: 'ready',
    data: {
      adjustment: original(),
      balance_preview: {
        available_before_fen: 500,
        available_after_fen: afterFen,
        amount_fen: 10000,
      },
    },
  }));
  render(
    <ReverseDialog
      item={original()}
      planned={false}
      clock={clock}
      onClose={() => {}}
      onReversed={() => {}}
      onStale={() => {}}
      onCheck={() => {}}
    />,
  );
  return screen.getByRole('dialog');
}

it('[AC-ADMUX-D-6-UNIT#1] 红冲：读到红冲后可用余额为负时标红并提示后果，按钮照常可用', () => {
  const dialog = renderReverse(-9500);
  expect(within(dialog).getByText(w.reverse.negativeAfter)).toBeTruthy();
  const after = within(dialog).getByText('-¥95.00');
  expect(after.closest('.ant-typography-danger')).not.toBeNull();
  const button = within(dialog).getByRole('button', { name: w.submit });
  expect(button.hasAttribute('disabled')).toBe(false);
});

it('[AC-ADMUX-D-6-UNIT#2] 红冲：红冲后不为负时不提示、不标红', () => {
  const dialog = renderReverse(0);
  expect(within(dialog).queryByText(w.reverse.negativeAfter)).toBeNull();
  expect(within(dialog).getByText('¥0.00').closest('.ant-typography-danger')).toBeNull();
});

function candidate(id: string, approveBlocked: boolean): Writeoff {
  return {
    id,
    account_id: 'acc_1',
    user_id: 'user_frozen',
    negative_since: '2026-11-01',
    negative_days: 109,
    candidate_fen: 12000,
    available_fen: -12345,
    frozen_fen: approveBlocked ? 5000 : 0,
    status: 'PENDING',
    approve_blocked: approveBlocked,
    initiator_id: null,
    approver_id: null,
    approved_at: null,
    voucher_id: null,
    created_at: '2026-11-18T00:00:00+08:00',
  } as Writeoff;
}

it('[AC-ADMUX-N-1-UNIT#1] 坏账核销对话框：拦截时冻结提示排在后果说明之前，【批准核销】仍可点', () => {
  render(
    <MemoryRouter>
      <WriteoffApproveDialog
        item={candidate('wo_1', true)}
        planned={false}
        clock={clock}
        onClose={() => {}}
        onApproved={() => {}}
        onStale={() => {}}
        onCheck={() => {}}
      />
    </MemoryRouter>,
  );
  const dialog = screen.getByRole('dialog');
  const frozen = within(dialog).getByText(adjustmentsTexts.writeoffApprove.frozenPending);
  const consequence = within(dialog).getByText(adjustmentsTexts.writeoffApprove.consequence);
  // Node.DOCUMENT_POSITION_FOLLOWING
  expect(frozen.compareDocumentPosition(consequence) & 0x4).not.toBe(0);
  const approve = within(dialog).getByRole('button', {
    name: adjustmentsTexts.writeoffApprove.approve,
  });
  expect(approve.hasAttribute('disabled')).toBe(false);
});

it('红冲：没填原因时按 Esc 关闭，填了之后 Esc 不关', () => {
  const onClose = vi.fn();
  render(
    <ReverseDialog
      item={original()}
      planned={false}
      clock={clock}
      onClose={onClose}
      onReversed={() => {}}
      onStale={() => {}}
      onCheck={() => {}}
    />,
  );
  const dialog = screen.getByRole('dialog');
  const note = within(dialog).getByLabelText(w.reverse.noteLabel);
  fireEvent.change(note, { target: { value: '录错' } });
  pressEscape(dialog);
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.change(note, { target: { value: '' } });
  pressEscape(dialog);
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUX-N-1-UNIT#2] 坏账核销列表：被拦截的待批准行在【批准核销】旁有提示，按钮照常可用；未拦截的行没有', () => {
  read.mockImplementation(() => ({
    status: 'ready',
    data: { items: [candidate('wo_1', true), candidate('wo_2', false)], total: 2 },
  }));
  render(
    <MemoryRouter>
      <WriteoffsTab canWriteoff clock={clock} onNotice={() => {}} />
    </MemoryRouter>,
  );
  const rows = screen.getAllByRole('row').filter((row) => row.querySelector('td') !== null);
  const blocked = rows.find((row) => row.textContent?.includes('wo_1'));
  const free = rows.find((row) => row.textContent?.includes('wo_2'));
  const t = adjustmentsTexts.writeoffs;
  expect(within(blocked!).getByText(t.blocked)).toBeTruthy();
  expect(
    within(blocked!)
      .getByRole('button', { name: t.rowAction(t.approveEntry, 'wo_1') })
      .hasAttribute('disabled'),
  ).toBe(false);
  expect(within(free!).queryByText(t.blocked)).toBeNull();
});

const discard = componentsTexts.discard;
/** antd puts a space between the two characters. */
const DROP = new RegExp(`^${[...discard.ok].join('\\s*')}$`);

it('[AC-ADMUI-FIX-money-out#10] 红冲：没填时【取消】直接关；填了【取消】先问，【继续填写】留着，点 × 再【放弃】才关', async () => {
  const onClose = vi.fn();
  const dialog = () => within(screen.getByRole('dialog'));
  render(
    <ReverseDialog
      item={original()}
      planned={false}
      clock={clock}
      onClose={onClose}
      onReversed={() => {}}
      onStale={() => {}}
      onCheck={() => {}}
    />,
  );
  const cancel = () => fireEvent.click(dialog().getByRole('button', { name: w.cancel }));
  cancel();
  expect(onClose).toHaveBeenCalledTimes(1);
  const note = dialog().getByLabelText(w.reverse.noteLabel);
  fireEvent.change(note, { target: { value: '录错' } });
  cancel();
  fireEvent.click(await screen.findByRole('button', { name: discard.keep }));
  expect(onClose).toHaveBeenCalledTimes(1);
  expect(note).toHaveProperty('value', '录错');
  fireEvent.click(dialog().getByRole('button', { name: 'Close' }));
  fireEvent.click(await screen.findByRole('button', { name: DROP }));
  expect(onClose).toHaveBeenCalledTimes(2);
  expect(submit).not.toHaveBeenCalled();
});

it('[AC-ADMUI-FIX-money-out#11] 红冲与新建调账：上次提交收到 5xx 而未锁定时，写明可能已经生效；之后又改了备注，【取消】先问', async () => {
  undetermined = true;
  const onClose = vi.fn();
  render(
    <ReverseDialog
      item={original()}
      planned={false}
      clock={clock}
      onClose={onClose}
      onReversed={() => {}}
      onStale={() => {}}
      onCheck={() => {}}
    />,
  );
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText(w.unsettled)).toBeTruthy();
  fireEvent.change(dialog.getByLabelText(w.reverse.noteLabel), { target: { value: '录错' } });
  fireEvent.click(dialog.getByRole('button', { name: w.cancel }));
  expect(await screen.findByText(discard.title)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  cleanup();
  expect(within(renderCreate(() => {})).getByText(w.unsettled)).toBeTruthy();
});

it('[AC-ADMUI-FIX-money-out#12] 批准调账单：填了驳回原因点 × 先问，【取消】照旧直接关', async () => {
  const onClose = vi.fn();
  render(
    <ApproveDialog
      item={{ ...original(), status: 'PENDING', refs: [] } as unknown as Adjustment}
      approvePlanned={false}
      rejectPlanned={false}
      clock={clock}
      onClose={onClose}
      onApproved={() => {}}
      onRejected={() => {}}
      onStale={() => {}}
      onCheck={() => {}}
    />,
  );
  const a = adjustmentsTexts.approve;
  const dialog = within(screen.getByRole('dialog'));
  fireEvent.change(dialog.getByLabelText(a.reasonLabel), { target: { value: '不符' } });
  fireEvent.click(dialog.getByRole('button', { name: 'Close' }));
  expect(await screen.findByText(discard.title)).toBeTruthy();
  expect(onClose).not.toHaveBeenCalled();
  fireEvent.click(dialog.getByRole('button', { name: a.cancel }));
  expect(onClose).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUI-FIX-adjustments#1] 批准调账单与坏账核销：上次提交收到 5xx 而未锁定时，写明可能已经生效', () => {
  undetermined = true;
  render(
    <ApproveDialog
      item={{ ...original(), status: 'PENDING', refs: [] } as unknown as Adjustment}
      approvePlanned={false}
      rejectPlanned={false}
      clock={clock}
      onClose={() => {}}
      onApproved={() => {}}
      onRejected={() => {}}
      onStale={() => {}}
      onCheck={() => {}}
    />,
  );
  expect(within(screen.getByRole('dialog')).getByText(w.unsettled)).toBeTruthy();
  cleanup();
  render(
    <MemoryRouter>
      <WriteoffApproveDialog
        item={candidate('wo_1', false)}
        planned={false}
        clock={clock}
        onClose={() => {}}
        onApproved={() => {}}
        onStale={() => {}}
        onCheck={() => {}}
      />
    </MemoryRouter>,
  );
  expect(within(screen.getByRole('dialog')).getByText(w.unsettled)).toBeTruthy();
});
