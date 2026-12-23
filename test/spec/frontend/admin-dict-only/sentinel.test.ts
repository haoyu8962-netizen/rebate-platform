// @vitest-environment jsdom
import { within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import {
  ADJUSTMENT_ORDER,
  COLUMN,
  DOC,
  LABEL,
  createWriteServer,
  reasonName,
} from '../admin-adjustment-create/fixtures.ts';
import * as adjustments from '../admin-adjustment-create/helpers.ts';
import * as claims from '../admin-claims/claims-helpers.ts';
import * as dashboard from '../admin-dashboard/dashboard-helpers.ts';
import { TARGET } from '../admin-kill-switches/fixtures.ts';
import * as switches from '../admin-kill-switches/helpers.ts';
import { ROUTE, createServer } from '../admin-orders/orders-fixtures.ts';
import * as orders from '../admin-orders/orders-helpers.ts';
import { PID, TAOBAO_NAME } from '../admin-union-pids/fixtures.ts';
import * as pids from '../admin-union-pids/helpers.ts';
import * as accounts from '../admin-unions/helpers.ts';
import * as users from '../admin-users/helpers.ts';
import * as withdrawals from '../admin-withdrawal-review/helpers.ts';
import {
  ALIPAY,
  SALES_JD,
  WECHAT,
  cellText,
  reviewScenes,
  showSwitches,
  switchName,
} from './helpers.ts';

vi.mock('../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const texts = { ...actual.default.texts };
  const groups = [
    'platform',
    'scene',
    'claim_status',
    'claim_reject_reason',
    'beneficiary_role',
    'pay_channel',
    'withdraw_reject_reason',
  ];
  // 两组驳回原因都有 OTHER，哨兵名保留组名以区分。
  for (const key of Object.keys(texts)) {
    if (groups.some((group) => key.startsWith(`admin_dict.${group}.`))) {
      texts[key] = `哨兵·${key.slice('admin_dict.'.length)}`;
    }
  }
  return { default: { ...actual.default, texts } };
});

function renamed(text: string | null | undefined, name: string, original: string): void {
  expect(text ?? '').toContain(name);
  expect(text).not.toContain(original);
}

it(
  '[AC-F1-08czg#1] 找回审核的状态、驳回原因、来源和平台跟着字典走',
  async () => {
    const scenes = await reviewScenes();
    const title = within(claims.mainElement()).queryByText('用户提交的信息');
    const info = title?.closest<HTMLElement>('.ant-card');
    expect(info).toBeTruthy();
    const fields = within(info!);
    const value = (label: string) => fields.queryByText(label)?.nextElementSibling?.textContent;
    renamed(value('状态'), '哨兵·claim_status.manual_review', '人工审核中');
    renamed(value('平台'), '哨兵·platform.pdd', '拼多多');
    renamed(scenes[0], '哨兵·scene.search', '搜索');
    renamed(scenes[1], '哨兵·scene.detail', '详情');
    renamed(scenes[2], '哨兵·scene.clipboard', '剪贴板');
    renamed(scenes[3], '哨兵·scene.watch_alert', '降价提醒');
    renamed(scenes[4], '哨兵·scene.wechat_bot', '微信机器人');

    const form = await claims.rejectForm(1);
    const reasons = await claims.openSelect(/驳回原因/, form);
    const labels = reasons.map((option) => option.textContent?.trim());
    for (const name of [
      '哨兵·claim_reject_reason.NO_EVIDENCE',
      '哨兵·claim_reject_reason.EXPIRED_CLICK',
      '哨兵·claim_reject_reason.NOT_TRACKED',
      '哨兵·claim_reject_reason.OTHER_TLJ',
      '哨兵·claim_reject_reason.FRAUD',
      '哨兵·claim_reject_reason.OTHER',
    ]) {
      expect(labels).toContain(name);
    }
    expect(labels.join(' ')).not.toMatch(/缺少证据|点击已过期|未跟单|他人淘礼金|欺诈|其他/);
  },
  claims.FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czg#1] 首页待办的待审找回细分跟着字典走',
  async () => {
    await dashboard.mount();
    await dashboard.loaded();
    const card = dashboard.card('待审找回').textContent;
    expect(card).toMatch(/哨兵·claim_status\.auto_matched\s*12/);
    expect(card).toMatch(/哨兵·claim_status\.manual_review\s*23/);
    expect(card).not.toMatch(/自动匹配待确认|人工审核中/);
  },
  dashboard.FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czg#1] 订单详情的分佣明细受益角色和订单平台跟着字典走',
  async () => {
    await orders.mount(createServer(), ROUTE);
    await orders.loaded();
    const split = orders.section('分佣明细').textContent;
    renamed(split, '哨兵·beneficiary_role.self', '本人自购');
    renamed(split, '哨兵·beneficiary_role.direct', '直推上级');
    const heading = within(orders.mainElement()).queryByRole('heading', {
      name: '订单详情',
      level: 4,
    });
    const platform = heading?.parentElement?.querySelector('.ant-tag')?.textContent;
    expect(platform).toBe('哨兵·platform.pdd');
    expect(platform).not.toContain('拼多多');
  },
  orders.FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czg#1] 紧急开关的平台和收款渠道开关名及影响说明跟着字典走',
  async () => {
    await showSwitches();
    for (const [key, name, original] of [
      [TARGET, '哨兵·platform.taobao', '淘宝'],
      [SALES_JD, '哨兵·platform.jd', '京东'],
      [ALIPAY, '哨兵·pay_channel.alipay', '支付宝'],
      [WECHAT, '哨兵·pay_channel.wechat_pay', '微信支付'],
    ] as const) {
      const title = switchName(key);
      expect(title).toContain(name);
      expect(title).not.toContain(original);
      renamed(cellText(switches.row(key), '暂停或开启后的影响'), name, original);
    }
  },
  switches.FLOW_TIMEOUT,
);

const REVIEW_TIMEOUT = 60_000;
const CREATE_TIMEOUT = 90_000;

it(
  '[AC-F1-08czg#1] 提现审核的驳回原因选项跟着字典走',
  async () => {
    await withdrawals.mount(withdrawals.serverFor());
    const modal = await withdrawals.open('reject');
    for (const [code, original] of [
      ['RISK_SUSPECT', '风险嫌疑'],
      ['ORDER_ABNORMAL', '订单异常'],
      ['PAYEE_INFO_INVALID', '收款信息无效'],
      ['USER_REQUEST', '用户申请撤销'],
      ['OTHER', '其他'],
    ] as const) {
      const radio = modal.querySelector(`input[type="radio"][value="${code}"]`);
      const label = radio?.closest('label')?.textContent ?? '';
      expect(label).toContain(`哨兵·withdraw_reject_reason.${code}`);
      expect(label).not.toContain(original);
    }
  },
  REVIEW_TIMEOUT,
);

it(
  '[AC-F1-08czg#1] 调账新建的联盟应收平台选项跟着字典走',
  async () => {
    const server = createWriteServer();
    await adjustments.mount(server);
    await adjustments.waitColumn(COLUMN.id, ADJUSTMENT_ORDER);
    await adjustments.settled(server);
    const drawer = await adjustments.openCreate();
    await adjustments.choose(drawer, LABEL.reason, reasonName('RECON_FIX'));
    await adjustments.addRef(drawer, 'recon_diff', DOC.reconDiff);
    await adjustments.choose(drawer, LABEL.subject, '联盟应收');
    const options = await claims.openSelect(/^平台$/, drawer);
    const labels = options.map((option) => option.textContent?.trim());
    for (const name of [
      '哨兵·platform.taobao',
      '哨兵·platform.jd',
      '哨兵·platform.pdd',
      '哨兵·platform.meituan',
      '哨兵·platform.vip',
      '哨兵·platform.douyin',
      '哨兵·platform.eleme',
      '哨兵·platform.kuaishou',
      '哨兵·platform.suning',
    ]) {
      expect(labels).toContain(name);
    }
    const oldNames = /淘宝|京东|拼多多|美团|唯品会|抖音|饿了么|快手|苏宁/;
    expect(labels.join(' ')).not.toMatch(oldNames);
  },
  CREATE_TIMEOUT,
);

it(
  '[AC-F1-08czg#1] 用户详情的绑定平台跟着字典走',
  async () => {
    await users.mount();
    await users.openDetail();
    await users.detailLoaded();
    const boundAt = within(users.mainElement()).queryByText('2026-10-13 01:10');
    const binding = boundAt?.closest('tr');
    expect(binding).toBeTruthy();
    renamed(cellText(binding!, '平台'), '哨兵·platform.taobao', '淘宝');
  },
  users.FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czg#1] 联盟账号列表与推广位的平台跟着字典走',
  async () => {
    await pids.mount();
    await accounts.loaded();
    const account = cellText(accounts.row(TAOBAO_NAME), '平台');
    expect(account).toBe('哨兵·platform.taobao');
    expect(account).not.toContain('淘宝');
    await pids.openPids();
    renamed(cellText(pids.row(PID.pendingJd), '平台'), '哨兵·platform.jd', '京东');
  },
  pids.FLOW_TIMEOUT,
);
