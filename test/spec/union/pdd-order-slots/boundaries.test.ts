import { expect, it, vi } from 'vitest';
import {
  cleanArchive,
  collecting,
  ctx,
  detailBody,
  expectArchivedAs,
  foreign,
  list,
  modes,
  outcome,
  outside,
  own,
  payloadText,
  privateFree,
  sn,
  success,
  win,
  wire,
} from './kit.ts';

// 抓经配额入口绕过过滤，或重映射时丢失归档 ID、费率、逐单告警。
it('[AC-B1-38c#17] 两个列表经过 gateUpstream 后保留自家原文和页元数据', async () => {
  for (const { opt } of modes) {
    const good = {
      ...own('SYN-fee'),
      duo_id_service_fee: undefined,
      promotion_amount: 1001,
      order_status: 4,
    };
    const bad = { ...own('SYN-bad'), order_amount: 'bad' };
    const w = wire(list([good, foreign(), bad]), undefined, async () => ({
      '*': { bp: 600, source: 'SYN-fee', verified: true },
    }));
    const gate = vi.fn();
    const signal = new AbortController().signal;
    const page = await success(() =>
      w.adapter.listOrders(win, opt, {
        ...collecting,
        gateUpstream: (send) => {
          gate();
          return send(signal);
        },
      }),
    );
    expect(gate).toHaveBeenCalledTimes(1);
    cleanArchive(w);
    const entry = w.inserted[0]!;
    expectArchivedAs(entry, list([good, bad]));
    expect(page.items[0]).toMatchObject({
      order_id: 'SYN-fee',
      raw_payload_id: entry.id,
      est_commission_fen: 940n,
    });
    expect(page.rejected).toMatchObject([{ sub_order_id: 'SYN-bad', raw_payload_id: entry.id }]);
    expect(
      w.warnings.filter(
        (warning) => (warning as { event?: string }).event === 'order_reason_sub_unmapped',
      ),
    ).toHaveLength(1);
  }
});

// 抓解析失败时回退到原始响应，导致截断的外单入库。
it('[AC-B1-38c#18] 截断的列表和详情均拒绝且不归档外单内容', async () => {
  for (const { opt } of modes) {
    const w = wire(list([foreign()]).slice(0, -1));
    expect(await outcome(() => w.adapter.listOrders(win, opt, ctx))).toHaveProperty('refused');
    cleanArchive(w);
  }
  const w = wire(detailBody(outside).slice(0, -1));
  expect(await outcome(() => w.adapter.getPddOrderDetail(sn, ctx))).toHaveProperty('refused');
  expect(w.inserted).toHaveLength(1);
  privateFree(payloadText(w.inserted[0]!));
});

// 抓可映射外单通过失效原因或正佣金告警泄漏到日志。
it('[AC-B1-38c#19] 状态 4 和 10 的外单照常映射，列表和详情均无逐单告警', async () => {
  for (const order_status of [4, 10]) {
    const fields = { order_status, fail_reason: 'SYN-hidden-reason', promotion_amount: 123 };
    for (const { opt } of modes) {
      const w = wire(list([{ ...foreign(), ...fields }]));
      const page = await success(() => w.adapter.listOrders(win, opt, collecting));
      expect(page.items).toMatchObject([{ order_id: `${sn}-0`, order_status }]);
      expect(w.warnings).toEqual([]);
    }
    const w = wire(detailBody(outside, fields));
    const dto = await success(() => w.adapter.getPddOrderDetail(sn, ctx));
    expect(dto).toMatchObject({ order_id: sn, order_status });
    expect(w.warnings).toEqual([]);
  }
});

// 抓按 JS Date 或 UTC 上限放过毫秒值和北京时间跨万年的秒值。
it('[AC-B1-38c#20] +08:00 年末最后一秒有效，越界按推广位区分坏行和告警', async () => {
  const max = 253402271999;
  const times = [max, max + 1, 1735689600000];
  const ours = times.map((order_pay_time, i) => ({ ...own(`SYN-time-${i}`), order_pay_time }));
  const others = times.map((order_pay_time, i) => ({ ...foreign(i), order_pay_time }));
  for (const { opt } of modes) {
    const w = wire(list([...ours, ...others]));
    const page = await success(() => w.adapter.listOrders(win, opt, collecting));
    expect(page.items.map((x) => x.order_id)).toEqual(['SYN-time-0', `${sn}-0`]);
    expect(page.rejected?.map((x) => x.sub_order_id)).toEqual(['SYN-time-1', 'SYN-time-2']);
    expect(w.warnings).toEqual([
      expect.objectContaining({ event: 'pdd_order_foreign_slot', count: 2 }),
    ]);
    cleanArchive(w);
    expectArchivedAs(w.inserted[0]!, list(ours));
  }
});
