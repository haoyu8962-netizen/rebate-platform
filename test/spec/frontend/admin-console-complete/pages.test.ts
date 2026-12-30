// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  ADMIN_ID,
  FLOW_TIMEOUT,
  SAYS_FAILED,
  STEP_UP,
  actions,
  bodyOf,
  closed,
  createServer,
  dialog,
  dialogs,
  field,
  lost,
  main,
  ok,
  open,
  pageOf,
  press,
  seen,
  settle,
  tab,
  text,
  type,
  type Reply,
} from './helpers.ts';

// ---- 商品池（adminUpdatePoolItem：每一项是目标值，原样重发安全）----
it(
  '[AC-F1-10n-POOL#1] 改商品池里的商品只发改过的项；断线不自动重发、内容锁定，重试发的还是同一份',
  async () => {
    const pool = {
      pool_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7a01',
      name: '首页爆款',
      status: 'active',
      revision: 3,
      created_at: '2026-10-20T10:00:00+08:00',
      updated_at: '2026-10-22T10:00:00+08:00',
    };
    const item: Schema<'AdminPoolItem'> = {
      product_key: 'tb:7Kq9LmN3pQ',
      platform: 'taobao',
      title: '降噪蓝牙耳机',
      image: null,
      price_fen: 123990,
      coupon_fen: 1000,
      final_price_fen: 122990,
      quoted_at: '2026-10-22T10:00:00+08:00',
      status: 'online',
      sort: 10,
      start_at: null,
      end_at: null,
      invalid_reason: null,
      tags: ['新品'],
      created_by: ADMIN_ID,
      created_at: '2026-10-20T10:00:00+08:00',
      updated_at: '2026-10-22T10:00:00+08:00',
    };
    const one = `/admin/v1/product-pools/${pool.pool_id}`;
    const server = createServer(
      { permissions: ['content.pool'] },
      { [`GET ${one}`]: ok(pool), [`GET ${one}/items`]: ok(pageOf(item)) },
    );
    const patch = `PATCH ${one}/items/${item.product_key}`;
    server.queue(patch, lost, ok({ ...item, sort: 0 }));
    await open(server, `/pools/${pool.pool_id}`);
    await seen('¥1,229.90', main());
    await press(`编辑 ${item.title}`, main());
    const modal = await dialog('编辑商品');
    await type(modal, '排序', '0');
    await press('保存', modal);
    await seen('可能已经生效', modal);
    await settle();
    expect(server.sent(patch)).toHaveLength(1);
    expect(text(modal)).not.toMatch(SAYS_FAILED);
    expect(field(modal, '排序', 'input').disabled).toBe(true);
    await press('重试', modal);
    await closed('编辑商品');
    expect(server.writes().map(({ key }) => key)).toEqual([patch, patch]);
    expect(server.sent(patch).map(bodyOf)).toEqual([{ sort: 0 }, { sort: 0 }]);
  },
  FLOW_TIMEOUT,
);

// ---- 商品反馈（adminListProductFeedbacks：from 含、to 不含）----
it(
  '[AC-F1-10n-FEEDBACK#1] 只有 feedback.view：AI 助手记录里只有商品反馈、不读会话与举报；结束时间那一秒内的反馈也查得到',
  async () => {
    const url = '/admin/v1/product-feedbacks';
    const row: Schema<'AdminProductFeedbackListItem'> = {
      id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7a02',
      platform: 'taobao',
      product_key: 'tb:6543210',
      item_ref: null,
      link_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7b02',
      shown_final_price_fen: 1990,
      shown_rebate_fen: 120,
      quoted_at: '2026-11-05T10:20:00+08:00',
      reason: 'rebate',
      note: '返利和页面上写的不一样',
      user_id: null,
      created_at: '2026-11-05T10:21:00.400+08:00',
    };
    const at = Date.parse(row.created_at);
    // The half-open window of the contract.
    const reply: Reply = (request) => {
      const { from, to } = request.query;
      const inside =
        (from === undefined || Date.parse(from) <= at) && (to === undefined || at < Date.parse(to));
      return ok(pageOf(...(inside ? [row] : [])))(request);
    };
    const server = createServer({ permissions: ['feedback.view'] }, { [`GET ${url}`]: reply });
    const range = new URLSearchParams({
      fb_from: '2026-11-05 10:20:59',
      fb_to: '2026-11-05 10:21:00',
    });
    await open(server, `/agent-traces?${range.toString()}`);
    await seen('返利和页面上写的不一样', main());
    expect(
      within(main())
        .queryAllByRole('tab')
        .map((node) => text(node)),
    ).toEqual(['商品反馈']);
    await settle();
    const { from, to } = server.sent(`GET ${url}`)[0]!.query;
    expect(Date.parse(from!)).toBe(Date.parse('2026-11-05T10:20:59+08:00'));
    expect(Date.parse(to!)).toBe(Date.parse('2026-11-05T10:21:01+08:00'));
    expect([...new Set(server.log.map(({ path }) => path))].toSorted()).toEqual([
      '/admin/v1/me/permissions',
      url,
    ]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-FEEDBACK#2] 当时显示的到手价与返利：分按元显示两位小数，0 就是 ¥0.00，没有返利数时那个位置是「—」而不是 0',
  async () => {
    const url = '/admin/v1/product-feedbacks';
    const row = (
      serial: number,
      price: number,
      rebate: number | null,
    ): Schema<'AdminProductFeedbackListItem'> => ({
      id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7a1${serial}`,
      platform: 'taobao',
      product_key: `tb:654321${serial}`,
      item_ref: null,
      link_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7b1${serial}`,
      shown_final_price_fen: price,
      shown_rebate_fen: rebate,
      quoted_at: '2026-11-05T10:20:00+08:00',
      reason: 'rebate',
      note: `第 ${serial} 条说明`,
      user_id: null,
      created_at: '2026-11-05T10:21:00+08:00',
    });
    const server = createServer(
      { permissions: ['feedback.view'] },
      { [`GET ${url}`]: ok(pageOf(row(1, 1990, 120), row(2, 0, 0), row(3, 2990, null))) },
    );
    const range = new URLSearchParams({
      fb_from: '2026-11-05 10:20:00',
      fb_to: '2026-11-05 10:22:00',
    });
    await open(server, `/agent-traces?${range.toString()}`);
    await seen('第 3 条说明', main());
    const line = (serial: number): string => {
      const found = [...main().querySelectorAll('tbody tr')].filter((node) =>
        text(node).includes(`第 ${serial} 条说明`),
      );
      expect(found, `row ${serial}`).toHaveLength(1);
      return text(found[0]!).replace(/\s/g, '');
    };
    expect(line(1)).toMatch(/到手价[：:]?¥19\.90/);
    expect(line(1)).toMatch(/返利[：:]?¥1\.20/);
    expect(line(2)).toMatch(/到手价[：:]?¥0\.00/);
    expect(line(2)).toMatch(/返利[：:]?¥0\.00/);
    expect(line(3)).toMatch(/到手价[：:]?¥29\.90/);
    // A missing amount is the one character U+2014 in its place (BR-TEXT-10 「金额缺失」).
    expect(line(3)).toMatch(/返利[：:]?\u2014/);
    expect(line(3)).not.toContain('未显示返利');
    expect(line(3)).not.toContain('¥0.00');
  },
  FLOW_TIMEOUT,
);

// ---- 退款单（BR-PAY-06；adminListPayRefunds、adminGetPayRefund）----
it(
  '[AC-F1-10n-REFUND#1] 退款单只读：有退款权限的账号在列表和详情里也没有写入口，不发写请求；详情重新读取这一单',
  async () => {
    const refund: Schema<'AdminPayRefund'> = {
      pay_refund_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7c02',
      target_type: 'pay_anomaly',
      target_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7d01',
      out_refund_no: 'R20261021090000000002',
      amount_fen: 123929,
      reason_code: 'ANOMALY_RECEIPT',
      note: null,
      status: 'FAILED',
      channel_refund_no: null,
      operator: ADMIN_ID,
      created_at: '2026-10-21T09:00:00+08:00',
      succeeded_at: null,
    };
    const one = `GET /admin/v1/pay-refunds/${refund.pay_refund_id}`;
    const server = createServer(
      { permissions: ['pay.view', 'pay.refund', 'pay.resolve'] },
      {
        'GET /admin/v1/pay-orders': ok(pageOf()),
        'GET /admin/v1/pay-refunds': ok(pageOf(refund)),
        [one]: ok({ ...refund, status: 'SUCCESS', succeeded_at: '2026-10-21T09:05:00+08:00' }),
      },
    );
    await open(server, '/pay-orders');
    // First red: `tab` expects one tab of that name.
    await tab('退款单');
    await seen('¥1,239.29', main());
    const writing = /退款$|重试|重新发起|撤销|处理|提交|确认|删除/;
    expect(actions(writing, main())).toEqual([]);
    await press(new RegExp(`^详情 .*${refund.out_refund_no}$`), main());
    await waitFor(() => expect(server.sent(one)).toHaveLength(1));
    const title = `退款单 ${refund.out_refund_no}`;
    const drawer = await dialog(title);
    await seen('2026-10-21 09:05', drawer);
    expect(text(drawer)).toContain('¥1,239.29');
    expect(actions(writing, drawer)).toEqual([]);
    expect(dialogs(title)).toHaveLength(1);
    await settle();
    expect(server.writes()).toEqual([]);
    expect(server.sent(STEP_UP)).toEqual([]);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-10n-REFUND#2] 退款金额：分按元显示两位小数，最小的 1 分在列表和详情里都是 ¥0.01',
  async () => {
    const row = (serial: number, amount: number): Schema<'AdminPayRefund'> => ({
      pay_refund_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7c1${serial}`,
      target_type: 'pay_order',
      target_id: `0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7d1${serial}`,
      out_refund_no: `R2026102109000000001${serial}`,
      amount_fen: amount,
      reason_code: 'USER_REQUEST',
      note: null,
      status: 'SUCCESS',
      channel_refund_no: null,
      operator: ADMIN_ID,
      created_at: '2026-10-21T09:00:00+08:00',
      succeeded_at: '2026-10-21T09:05:00+08:00',
    });
    const paid = row(1, 1205);
    // A refund is a positive number of fen (BR-PAY-06 ①): one fen is the least there is.
    const least = row(2, 1);
    const server = createServer(
      { permissions: ['pay.view'] },
      {
        'GET /admin/v1/pay-orders': ok(pageOf()),
        'GET /admin/v1/pay-refunds': ok(pageOf(paid, least)),
        [`GET /admin/v1/pay-refunds/${least.pay_refund_id}`]: ok(least),
      },
    );
    await open(server, '/pay-orders');
    await tab('退款单');
    await seen('¥12.05', main());
    const line = ({ out_refund_no: number }: Schema<'AdminPayRefund'>): string => {
      const found = [...main().querySelectorAll('tbody tr')].filter((node) =>
        text(node).includes(number),
      );
      expect(found, `row ${number}`).toHaveLength(1);
      return text(found[0]!);
    };
    expect(line(paid)).toContain('¥12.05');
    expect(line(least)).toContain('¥0.01');
    await press(new RegExp(`^详情 .*${least.out_refund_no}$`), main());
    const drawer = await dialog(`退款单 ${least.out_refund_no}`);
    await seen('¥0.01', drawer);
    expect(text(drawer)).not.toContain('¥12.05');
  },
  FLOW_TIMEOUT,
);
