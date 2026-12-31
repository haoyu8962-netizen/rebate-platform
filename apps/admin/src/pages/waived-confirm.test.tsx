// An account whose step-up is waived (StepUpWaiverContext): operations whose only confirmation is
// the step-up dialog are still confirmed there, without a code; the ones confirmed in a dialog of
// their own are not asked about twice. No button or note promises a verification meanwhile.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { StepUpWaiverContext } from '../components/step-up/index.ts';
import type { AccessControl } from '../providers/access-control/index.ts';
import { createDataProvider } from '../providers/data/index.ts';
import { appVersionsTexts } from '../texts/app-versions.ts';
import { messagesTexts } from '../texts/messages.ts';
import { payOrdersTexts } from '../texts/pay-orders.ts';
import { stepUpTexts } from '../texts/step-up.ts';
import { withdrawalsTexts } from '../texts/withdrawals.ts';
import { adjustmentsTexts } from '../texts/adjustments.ts';
import { configCenterTexts } from '../texts/config-center.ts';
import { exportsTexts } from '../texts/exports.ts';
import { killSwitchesTexts } from '../texts/kill-switches.ts';
import { unionsTexts } from '../texts/unions.ts';
import { usersTexts } from '../texts/users.ts';
import { ApproveDialog } from './adjustments/ApproveDialog.tsx';
import { CreateDrawer } from './adjustments/CreateDrawer.tsx';
import {
  ADJUSTMENTS_URL,
  adjustmentUrl,
  directionLabel,
  reasonLabel,
  subjectLabel,
  type Adjustment,
} from './adjustments/model.ts';
import { ReverseDialog } from './adjustments/ReverseDialog.tsx';
import { ConfirmModal as ConfigConfirm } from './config-center/ConfirmModal.tsx';
import type { ConfigRow } from './config-center/model.ts';
import { ReasonModal as ExportReason } from './exports/ReasonModal.tsx';
import { ConfirmModal as KillSwitchConfirm } from './kill-switches/ConfirmModal.tsx';
import type { SwitchRow } from './kill-switches/model.ts';
import { ActivateDialog } from './unions/ActivateDialog.tsx';
import { AlertPhonesBlock } from './unions/AlertPhones.tsx';
import { CredentialDialog } from './unions/CredentialDialog.tsx';
import { PHONES_URL, type UnionAccount, type UnionPid } from './unions/model.ts';
import { PidFormDialog } from './unions/PidFormDialog.tsx';
import { ReauthDialog } from './unions/ReauthDialog.tsx';
import { RetireDialog } from './unions/RetireDialog.tsx';
import type { StepUp } from './unions/useStepUp.tsx';
import { UsersExportEntries } from './users/ExportUsers.tsx';
import type { UserDetail } from './users/model.ts';
import { ReasonModal as RevealReason } from './users/ReasonModal.tsx';
import { useRiskStateActions } from './users/RiskStateActions.tsx';
import { useUnionBindingActions } from './users/UnionBindingActions.tsx';
import { DialogFooter } from './users/relations/parts.tsx';
import { AppVersionEditor } from './app-versions/AppVersionEditor.tsx';
import { rowUrl } from './app-versions/model.ts';
import { MessagesPage } from './messages/MessagesPage.tsx';
import { LIST_URL, displayName, enableUrl, templateName } from './messages/model.ts';
import { orderResolveUrl, orderUrl } from './pay-orders/model.ts';
import { PayOrderDetailPage } from './pay-orders/PayOrderDetailPage.tsx';
import { AUTO_KEY, CONFIG_ITEMS_URL } from './withdrawals/auto-payout.ts';
import { AutoPayoutSettings } from './withdrawals/AutoPayoutSettings.tsx';
import type { WithdrawalDetail } from './withdrawals/model.ts';
import { UnknownPayoutActions } from './withdrawals/UnknownPayoutActions.tsx';

vi.setConfig({ testTimeout: 60_000 });

const noop = () => {};

interface Sent {
  readonly path: string;
  readonly body: unknown;
}
let reads: Map<string, unknown>;
let writes: Sent[];
let answers: (() => Response)[];

beforeEach(() => {
  reads = new Map();
  writes = [];
  answers = [];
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
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

const ok = (data: unknown) => Response.json({ code: 0, msg: '', data, trace_id: 't' });
const refused = (code: number, status: number, data: unknown) => () =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status });

function tree(node: ReactElement, waived: boolean): ReactElement {
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input));
    if ((init?.method ?? 'GET') === 'GET')
      return ok(reads.get(pathname) ?? { items: [], total: 0, page: 1, page_size: 200 });
    writes.push({
      path: pathname,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    // By default the outcome is a plain refusal: what matters here is whether it was sent.
    return (answers.shift() ?? refused(10403, 403, null))();
  };
  return (
    <MemoryRouter>
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        <ConfigProvider button={{ autoInsertSpace: false }} theme={{ token: { motion: false } }}>
          <StepUpWaiverContext value={waived}>{node}</StepUpWaiverContext>
        </ConfigProvider>
      </Refine>
    </MemoryRouter>
  );
}
async function show(node: ReactElement) {
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(tree(node, true));
  });
  return view;
}
const click = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });
const type = (element: HTMLElement, value: string) =>
  act(async () => {
    fireEvent.change(element, { target: { value } });
  });

const confirmation = () => screen.findByRole('dialog', { name: stepUpTexts.waived.title });

/** 【取消】 sends nothing; the second time the confirmation sends the write exactly once. */
async function confirmed(open: () => Promise<void>, ...says: string[]): Promise<Sent> {
  await open();
  const first = await confirmation();
  for (const text of says) expect(first.textContent).toContain(text);
  expect(within(first).queryByRole('textbox')).toBeNull();
  await click(within(first).getByRole('button', { name: stepUpTexts.cancel }));
  expect(screen.queryByRole('dialog', { name: stepUpTexts.waived.title })).toBeNull();
  expect(writes).toEqual([]);
  await open();
  await click(
    within(await confirmation()).getByRole('button', { name: stepUpTexts.waived.submit }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  return writes[0]!;
}

const all = { can: () => true, stepUpTier: () => 'totp' } as unknown as AccessControl;

it('支付单【立即查询】：先确认再发', async () => {
  const id = '00000000-0000-7000-8000-000000000001';
  reads.set(orderUrl(id), {
    pay_order: {
      pay_order_id: id,
      user_id: '00000000-0000-7000-8000-000000000002',
      biz_type: 'test',
      biz_ref: 'ref-1',
      pay_channel: 'alipay',
      amount_fen: 100,
      refunded_fen: 0,
      status: 'PENDING',
      out_trade_no: 'TRADE-1',
      channel_trade_no: null,
      needs_manual: true,
      closing: false,
      expire_at: '2026-11-14T10:00:00+08:00',
      paid_at: null,
      closed_at: null,
      created_at: '2026-11-14T09:00:00+08:00',
    },
    refunds: [],
    query_attempts: [],
  });
  await show(<PayOrderDetailPage access={all} payOrderId={id} />);
  const sent = await confirmed(
    async () =>
      click(await screen.findByRole('button', { name: payOrdersTexts.detail.resolveEntry })),
    payOrdersTexts.resolve.operation,
    'TRADE-1',
  );
  expect(sent.path).toBe(orderResolveUrl(id));
});

const CODE = 'WD_SUCCESS';
const TEMPLATE = {
  code: CODE,
  category: 'service',
  fund_terms: false,
  channels: ['inbox', 'push'],
  default_channels: ['inbox', 'push'],
  push_switchable: true,
  sms_switchable: true,
  sms_fixed: false,
  sms_ready: true,
  sms_billing_confirm: true,
  sms_state: 'off',
  sms_code_ttl_sec: null,
  sms_registrations: [
    {
      variant: 'default',
      active: null,
      pending: {
        sign_name: '凑狸',
        template_code: 'SMS_000000002',
        template_type: 'notice',
        preview_text: '正文',
        saved_at: '2026-11-05T09:30:00+08:00',
        test: { status: 'accepted', tested_at: '2026-11-05T09:30:01+08:00' },
      },
      variables: [],
    },
  ],
  row_version: 1,
};
async function showMessages() {
  reads.set(LIST_URL, { items: [TEMPLATE] });
  await show(<MessagesPage access={all} />);
}
const channel = (name: 'push' | 'sms') =>
  screen.findByRole('switch', {
    name: messagesTexts.switchName(name, CODE, templateName(CODE)),
  });

it('推送开关：先确认再发', async () => {
  await showMessages();
  const sent = await confirmed(
    async () => click(await channel('push')),
    messagesTexts.switchOperation('push', displayName(CODE), false),
  );
  expect(sent.body).toEqual({ push: false, row_version: 1 });
});

it('打开短信：计费确认框已经问过，不再问第二次', async () => {
  await showMessages();
  await click(await channel('sms'));
  expect(writes).toEqual([]);
  await click(screen.getByRole('button', { name: messagesTexts.confirm.ok }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.body).toEqual({ sms: true, confirm_sms_billing: true, row_version: 1 });
  expect(screen.queryByRole('dialog', { name: stepUpTexts.waived.title })).toBeNull();
});

it('行内【启用】短信新配置：先确认再发，写明影响', async () => {
  await showMessages();
  await click(await screen.findByRole('tab', { name: messagesTexts.tabs.sms }));
  const sent = await confirmed(
    async () =>
      click(screen.getByRole('button', { name: messagesTexts.enableOf(displayName(CODE)) })),
    ...messagesTexts.enableDetails(messagesTexts.signedCode('凑狸', 'SMS_000000002')),
  );
  expect(sent.path).toBe(enableUrl(CODE));
});

it('提高最低支持版本：先确认影响再保存；服务端仍要验证（10003）时弹动态码，不当成验证失败', async () => {
  const row = {
    platform: 'ios',
    channel: 'appstore',
    latest_version: '4.12.3',
    min_supported_version: '4.0.0',
    recommended_version: null,
    update_title: '',
    update_notes: '',
    store_url: 'https://example.test/app',
    default_store: 'demo_store',
    store_listings: [{ store: 'demo_store', listed_version: '4.12.3' }],
    row_version: 3,
    updated_at: '2026-10-22T03:45:09Z',
  };
  reads.set(rowUrl('ios', 'appstore'), row);
  const editor = <AppVersionEditor access={all} platform="ios" channel="appstore" />;
  const view = await show(editor);
  const t = appVersionsTexts;
  await type(await screen.findByLabelText(t.editor.minimum), '4.1.0');
  answers.push(refused(10003, 403, { tier: 'strict' }));
  await confirmed(
    () => click(screen.getByRole('button', { name: t.editor.save })),
    t.editor.stepUpImpact('4.1.0'),
  );
  // In the console the same 10003 has ended the waiver by now.
  await act(async () => view.rerender(tree(editor, false)));
  expect(await screen.findByRole('dialog', { name: stepUpTexts.totp.title })).toBeTruthy();
  expect(screen.queryByText(t.errors.stepUpFailed)).toBeNull();
  expect(writes).toHaveLength(1);
});

it('自动到账设置【保存】：先确认再发', async () => {
  reads.set(CONFIG_ITEMS_URL, {
    items: [
      {
        key: AUTO_KEY.maxAmount,
        value: 50_000,
        value_type: 'number',
        options: null,
        permission: 'config.business',
        admin_editable: true,
        version: 3,
        updated_by: 'ops-yi',
        updated_at: '2001-02-01T10:00:00+08:00',
      },
    ],
    total: 1,
    page: 1,
    page_size: 200,
  });
  const t = withdrawalsTexts.autoPayout;
  await show(<AutoPayoutSettings canReadMaster={false} clock={{ now: () => Date.now() }} />);
  await type(await screen.findByLabelText(t.labels.maxAmount, { exact: true }), '300');
  await confirmed(
    () => click(screen.getByRole('button', { name: t.save })),
    t.stepUpOperation,
    t.stepUpTarget(1),
  );
});

const ITEM = {
  withdrawal_id: '00000000-0000-7000-8000-000000000003',
  out_biz_no: 'WD-1',
  status: 'PAYING',
  needs_manual: true,
  amount_fen: 100,
  net_fen: 100,
} as unknown as WithdrawalDetail;

it('打款结果【立即查询】：先确认再发；【人工处置】填完提交后不再问第二次', async () => {
  const t = withdrawalsTexts.unknown;
  await show(<UnknownPayoutActions item={ITEM} access={all} onChanged={() => {}} />);
  await confirmed(
    () => click(screen.getByRole('button', { name: t.query })),
    t.operationQuery,
    'WD-1',
  );
  await click(screen.getByRole('button', { name: t.resolve }));
  await click(screen.getByRole('radio', { name: t.resolutionFailed }));
  await type(screen.getByLabelText(t.proofLabel), '渠道后台查无此单');
  await click(screen.getByRole('button', { name: t.submit }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]!.body).toMatchObject({ resolution: 'failed' });
  expect(screen.queryByRole('dialog', { name: stepUpTexts.waived.title })).toBeNull();
});

const clock = { now: () => Date.parse('2026-12-20T01:00:00Z') };

it('新建调账：提交后先确认要记的账，不发短信码；连点确认只记一次', async () => {
  const w = adjustmentsTexts.write;
  const user = '00000000-0000-7000-8000-000000000004';
  await show(
    <CreateDrawer
      open
      planned={false}
      clock={clock}
      onClose={noop}
      onCreated={noop}
      onCheck={noop}
    />,
  );
  const drawer = within(screen.getByRole('dialog'));
  const choose = async (label: string, option: string) => {
    const field = drawer.getByLabelText(label).closest('.ant-select')!;
    fireEvent.mouseDown(field.querySelector('.ant-select-selector')!);
    fireEvent.click((await screen.findAllByTitle(option)).at(-1)!);
  };
  await type(drawer.getByLabelText(w.labels.user), user);
  await click(drawer.getByRole('radio', { name: directionLabel('increase') }));
  await type(drawer.getByLabelText(w.labels.amount), '100');
  await choose(w.labels.reason, reasonLabel('RECON_FIX'));
  await choose(w.labels.subject, subjectLabel('BAD_DEBT', null));
  await choose(w.labels.refType, '差错单');
  await type(drawer.getByLabelText(w.labels.refId), '1');
  await click(drawer.getByRole('button', { name: w.addRef }));
  expect(drawer.getByText(w.oneStepWaived)).toBeTruthy();

  const submit = drawer.getByRole('button', { name: w.submitWaived });
  await click(submit);
  // Under test antd gives the drawer and the dialog one title id, so not by name.
  const dialog = await waitFor(() => {
    const found = document.querySelector<HTMLElement>('.ant-modal');
    expect(found?.textContent).toContain(stepUpTexts.waived.title);
    return found!;
  });
  expect(dialog.textContent).toContain(w.createOperation);
  expect(dialog.textContent).toContain(user);
  expect(dialog.textContent).toContain('100.00');
  expect(within(dialog).getByRole('alert').textContent).toContain(w.confirmWarning);
  expect(writes).toEqual([]);
  const confirm = within(dialog).getByRole('button', { name: stepUpTexts.waived.submit });
  await act(async () => {
    fireEvent.click(confirm);
    fireEvent.click(confirm);
  });
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]!.path).toBe(ADJUSTMENTS_URL);
});

const PROMISE = /验证|动态码|短信/;
const stepUp: StepUp = { ask: noop, open: false, modal: <></> };
const PID = {
  pid_id: '00000000-0000-7000-8000-000000000005',
  platform: 'jd',
  union_account_id: '00000000-0000-7000-8000-000000000006',
  site_id: null,
  pid: 'test-pid-1',
  pid_scene: 'share',
  status: 'pending',
  row_version: 0,
} as unknown as UnionPid;
const ACCOUNT = {
  union_account_id: '00000000-0000-7000-8000-000000000006',
  account_name: '测试账号',
} as unknown as UnionAccount;
const SWITCH: SwitchRow = {
  key: 'payout.enabled',
  value: true,
  default: true,
  value_type: 'boolean',
  options: null,
  permissions: ['switch.all', 'switch.payout'],
  admin_editable: true,
  version: 1,
  updated_by: 'ops-yi',
  updated_at: '2026-10-09T02:00:00Z',
};
const ADJUSTMENT = {
  adjust_id: 'adj_1',
  user_id: 'user_1',
  direction: 'decrease',
  amount_fen: 100,
  reason_code: 'ACCOUNT_CLOSED',
  counter_subject: 'BAD_DEBT',
  platform: null,
  refs: [],
  note: null,
  status: 'PENDING',
  creator_id: null,
  created_at: '2026-12-20T09:00:00+08:00',
} as unknown as Adjustment;
const CONFIG: ConfigRow = {
  key: 'test.limit',
  value: 200,
  value_type: 'number',
  options: null,
  permission: 'config.business',
  admin_editable: true,
  version: 3,
  updated_by: null,
  updated_at: null,
};
const u = unionsTexts;

it.each<readonly [string, string, ReactElement]>([
  [
    '红冲调账',
    adjustmentsTexts.write.reverse.submitWaived,
    <ReverseDialog
      item={ADJUSTMENT}
      planned={false}
      clock={clock}
      onClose={noop}
      onReversed={noop}
      onStale={noop}
      onCheck={noop}
    />,
  ],
  [
    '批准调账',
    adjustmentsTexts.approve.approveWaived,
    <ApproveDialog
      item={ADJUSTMENT}
      approvePlanned={false}
      rejectPlanned={false}
      clock={clock}
      onClose={noop}
      onApproved={noop}
      onRejected={noop}
      onStale={noop}
      onCheck={noop}
    />,
  ],
  [
    '紧急开关',
    killSwitchesTexts.submitWaived('暂停'),
    <KillSwitchConfirm row={SWITCH} next={false} onNext={noop} onCancel={noop} onConfirm={noop} />,
  ],
  [
    '重新授权',
    u.reauth.submitWaived,
    <ReauthDialog
      account={ACCOUNT}
      clock={clock}
      stepUp={stepUp}
      onClose={noop}
      onSucceeded={noop}
    />,
  ],
  [
    '录入新凭据',
    u.credential.submitWaived,
    <CredentialDialog account={ACCOUNT} stepUp={stepUp} onClose={noop} onSaved={noop} />,
  ],
  [
    '登记推广位',
    u.pids.registerSubmitWaived,
    <PidFormDialog accounts={[]} stepUp={stepUp} onClose={noop} onSaved={noop} onConflict={noop} />,
  ],
  [
    '修改推广位',
    u.pids.editSubmitWaived,
    <PidFormDialog
      row={PID}
      accounts={[]}
      stepUp={stepUp}
      onClose={noop}
      onSaved={noop}
      onConflict={noop}
    />,
  ],
  [
    '启用推广位',
    u.pids.activateSubmitWaived,
    <ActivateDialog
      row={PID}
      clock={clock}
      stepUp={stepUp}
      onClose={noop}
      onActivated={noop}
      onConflict={noop}
      onRefresh={noop}
    />,
  ],
  [
    '停用推广位',
    u.pids.retireSubmitWaived,
    <RetireDialog row={PID} stepUp={stepUp} onClose={noop} onRetired={noop} onConflict={noop} />,
  ],
  ['重试导出', exportsTexts.reason.submitWaived, <ExportReason onCancel={noop} onConfirm={noop} />],
  [
    '查看手机号',
    usersTexts.reveal.submitWaived,
    <RevealReason initialReason="" onCancel={noop} onConfirm={noop} />,
  ],
  [
    '改上级、调等级',
    usersTexts.relations.submitWaived,
    <DialogFooter busy={false} cancel={<></>} onSubmit={noop} />,
  ],
  [
    '修改经营配置',
    configCenterTexts.confirm.submit,
    <ConfigConfirm
      request={{ kind: 'edit', row: CONFIG, value: 1, reason: '测试' }}
      onCancel={noop}
      onConfirm={noop}
    />,
  ],
  [
    '回滚经营配置',
    configCenterTexts.confirm.rollback,
    <ConfigConfirm
      request={{ kind: 'rollback', row: CONFIG, toVersion: 1, toValue: 100, reason: '测试' }}
      onCancel={noop}
      onConfirm={noop}
    />,
  ],
])('%s：免二次验证时按钮写操作本身，页面不提验证', async (_, submit, dialog) => {
  reads.set(adjustmentUrl('adj_1'), {
    adjustment: ADJUSTMENT,
    balance_preview: { available_before_fen: 100, amount_fen: 100, available_after_fen: 0 },
  });
  await show(dialog);
  expect(screen.getByRole('button', { name: submit })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(PROMISE);
});

it('告警手机号的添加与删除：免二次验证时按钮写操作本身', async () => {
  reads.set(PHONES_URL, {
    items: [{ phone_id: 'p1', phone_masked: '138****5678', note: null }],
    version: 1,
  });
  await show(<AlertPhonesBlock stepUp={stepUp} onPhones={noop} />);
  await click(await screen.findByRole('button', { name: u.phones.add }));
  expect(screen.getByRole('button', { name: u.phones.addSubmitWaived })).toBeTruthy();
  await click(screen.getByRole('button', { name: u.cancel }));
  await click(screen.getByRole('button', { name: u.phones.removeOf('138****5678') }));
  expect(screen.getByRole('button', { name: u.phones.removeSubmitWaived })).toBeTruthy();
});

it('结果未知的【重试】说明：免二次验证的写法不提动态码', () => {
  const w = withdrawalsTexts;
  for (const text of [
    w.manualPaid.unknownDescriptionWaived,
    w.batchPayout.unknownDescriptionWaived,
    w.detailPayout.executeUnknownDescriptionWaived,
    w.detailPayout.manualUnknownDescriptionWaived,
    w.autoPayout.unknownWaived,
  ])
    expect(text).not.toMatch(PROMISE);
});

it('导出完整手机号：免二次验证时按钮写操作本身', async () => {
  const t = usersTexts.export;
  await show(<UsersExportEntries risk="all" riskText="全部" canReveal />);
  await click(screen.getByRole('button', { name: t.action }));
  await click(screen.getByRole('checkbox'));
  expect(screen.getByRole('button', { name: t.submit })).toBeTruthy();
  expect(document.body.textContent).not.toMatch(PROMISE);
});

const user = {
  user_id: 'u-1',
  nickname: '阿狸',
  risk: { state: 'frozen', row_version: 7 },
  union_bindings: [{ platform: 'taobao', status: 'active', row_version: 3 }],
} as unknown as UserDetail;

function Unfreeze(): ReactElement {
  const { buttons, element } = useRiskStateActions({ user, access: all, onUserChange: noop });
  return (
    <>
      {buttons}
      {element}
    </>
  );
}

function ResetBinding(): ReactElement {
  const { render: row, element } = useUnionBindingActions({
    user,
    access: all,
    onUserChange: noop,
  });
  return (
    <>
      {row?.(user.union_bindings[0]!)}
      {element}
    </>
  );
}

it.each([
  {
    name: '解冻用户',
    node: <Unfreeze />,
    entry: usersTexts.riskState.actions.unfreeze,
    title: usersTexts.riskState.operations.unfreeze,
    submit: usersTexts.riskState.submits.unfreeze,
    sent: {
      path: '/admin/v1/users/u-1/risk-state',
      body: { action: 'unfreeze', reason: '核对无误', expected_row_version: 7 },
    },
  },
  {
    name: '重置淘宝授权',
    node: <ResetBinding />,
    entry: usersTexts.unionBindings.actionName(usersTexts.unionBindings.actions.reset, '淘宝'),
    title: usersTexts.unionBindings.title(usersTexts.unionBindings.actions.reset, '淘宝'),
    submit: usersTexts.unionBindings.submits.reset,
    sent: {
      path: '/admin/v1/users/u-1/union-bindings/taobao/reset',
      body: { reason: '核对无误', expected_row_version: 3 },
    },
  },
])(
  '$name：自己的对话框确认过就直接发一次，不再问第二次；取消不发',
  async ({ node, entry, title, submit, sent }) => {
    await show(node);
    const open = async () => {
      await click(screen.getByRole('button', { name: entry }));
      return screen.findByRole('dialog', { name: title });
    };
    await click(within(await open()).getByRole('button', { name: usersTexts.relations.cancel }));
    expect(writes).toEqual([]);
    const box = await open();
    await type(within(box).getByRole('textbox'), '核对无误');
    await click(within(box).getByRole('button', { name: submit }));
    await waitFor(() => expect(writes).toEqual([sent]));
    expect(screen.queryByRole('dialog', { name: stepUpTexts.waived.title })).toBeNull();
    expect(screen.queryByRole('dialog', { name: stepUpTexts.totp.title })).toBeNull();
  },
);
