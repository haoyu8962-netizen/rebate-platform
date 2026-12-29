import { expect, it } from 'vitest';
import { UnionError } from '../../../../apps/api/src/modules/union/index.ts';
import {
  active,
  attr,
  cleanArchive,
  collecting,
  ctx,
  detail,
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
  retired,
  slots,
  sn,
  success,
  win,
  wire,
} from './kit.ts';

for (const [i, { method, opt }] of modes.entries()) {
  // 抓误删可计数外单、坏外单拖垮整页、归档时修剪空格或折叠大小写。
  it(`[AC-B1-38c#${1 + i}] ${method} 正常外单照常返回，坏外单不进 rejected，归档逐字筛选`, async () => {
    const a = own('SYN-a');
    const b = own('SYN-b', retired);
    const rows = [
      foreign(),
      a,
      { ...foreign(1), order_amount: 'bad' },
      own('SYN-space', ` ${active} `),
      own('SYN-case', active.toLowerCase()),
      b,
    ];
    for (const call of [collecting, ctx]) {
      const w = wire(list(rows));
      const page = await success(() => w.adapter.listOrders(win, opt, call));
      expect(page.items.map((x) => [x.order_id, x.pid])).toEqual([
        [`${sn}-0`, outside],
        ['SYN-a', active],
        ['SYN-space', ` ${active} `],
        ['SYN-case', active.toLowerCase()],
        ['SYN-b', retired],
      ]);
      expect(page.rejected ?? []).toEqual([]);
      expect(w.warnings).toEqual([
        expect.objectContaining({ event: 'pdd_order_foreign_slot', count: 1 }),
      ]);
      expect(w.calls.map((x) => x.type)).toEqual([method]);
      cleanArchive(w);
      expectArchivedAs(w.inserted[0]!, list([a, b]));
    }
    const raw = '  ' + list([foreign(), a]) + '\n';
    const legacy = wire(raw, null);
    const page = await success(() => legacy.adapter.listOrders(win, opt, ctx));
    expect(page.items.map((x) => x.pid)).toEqual([outside, active]);
    expect(payloadText(legacy.inserted[0]!)).toBe(raw);
    expect(legacy.warnings).toEqual([]);
  });

  // 抓把不可读位当外单丢弃、把缺失位当正常单、重编码时舍入大整数。
  it(`[AC-B1-38c#${3 + i}] ${method} 坏行保留原文和顺序`, async () => {
    const keep = [
      { ...own('SYN-missing'), p_id: undefined },
      own('SYN-number', 42),
      own('SYN-blank', ' \t '),
      null,
      { ...own('SYN-big'), goods_id: 'LARGE' },
    ];
    const raw = (rows: unknown[]) => list(rows).replace('"LARGE"', '9007199254740993');
    const w = wire(raw([keep[0], foreign(), ...keep.slice(1)]));
    const page = await success(() => w.adapter.listOrders(win, opt, collecting));
    expect(page.items.map((x) => x.order_id)).toEqual([`${sn}-0`]);
    expect(w.warnings).toEqual([]);
    expect(page.rejected?.map((x) => x.sub_order_id)).toEqual([
      'SYN-missing',
      'SYN-number',
      'SYN-blank',
      null,
      'SYN-big',
    ]);
    cleanArchive(w);
    expectArchivedAs(w.inserted[0]!, raw(keep));
    for (const bad of keep.slice(0, 4)) {
      const strict = wire(list([bad]));
      const result = await outcome(() => strict.adapter.listOrders(win, opt, ctx));
      expect(result.refused).toBeInstanceOf(UnionError);
      expect(result.refused).toMatchObject({ code: 'invalid_dto' });
    }
  });

  // 抓按行告警、计入正常外单、泄露原值或清洁页仍告警。
  it(`[AC-B1-38c#${5 + i}] ${method} 仅汇总映射失败的外单`, async () => {
    const a = own('SYN-a');
    const bad = (index: number) => ({ ...foreign(index), order_amount: 'bad' });
    const w = wire(list([foreign(), a, bad(1), bad(2)]));
    await success(() => w.adapter.listOrders(win, opt, ctx));
    expect(w.warnings).toEqual([
      expect.objectContaining({
        event: 'pdd_order_foreign_slot',
        error_code: 'pdd_order_foreign_slot',
        platform: 'pdd',
        type: method,
        count: 2,
      }),
    ]);
    privateFree(w.warnings);
    const valid = wire(list([foreign(), a]));
    await success(() => valid.adapter.listOrders(win, opt, ctx));
    expect(valid.warnings).toEqual([]);
    const raw = '\n  ' + list([a, own('SYN-b', retired)]) + '  ';
    const clean = wire(raw);
    await success(() => clean.adapter.listOrders(win, opt, ctx));
    expect(clean.warnings).toEqual([]);
    expect(payloadText(clean.inserted[0]!)).toBe(raw);
  });
}

// 抓只检查最后一个数组却保存被遮蔽的外单，或按首个 p_id 判归属。
it('[AC-B1-38c#7] 重名成员以后者为准，原文中也不能藏外单', async () => {
  const good = own('SYN-visible');
  const hidden = JSON.stringify(foreign());
  const last = hidden.replace('{', `{"p_id":"${active}",`);
  const kept = JSON.stringify(good);
  const expected = JSON.stringify({ order_list_get_response: { order_list: [good] } });
  for (const [i, body] of [
    `{"order_list_get_response":{"order_list":[${hidden}],"order_list":[${kept}]}}`,
    `{"order_list_get_response":{"order_list":[${last},${kept}]}}`,
    `{"order_list_get_response":{"order_list":[${hidden}]},"order_list_get_response":{"order_list":[${kept}]}}`,
  ].entries()) {
    const w = wire(body);
    const page = await success(() => w.adapter.listOrders(win, {}, collecting));
    expect(page.items.map((x) => x.order_id)).toEqual(
      i === 1 ? [`${sn}-0`, 'SYN-visible'] : ['SYN-visible'],
    );
    cleanArchive(w);
    expectArchivedAs(w.inserted[0]!, expected);
  }
});

function expectHiddenDetail(w: ReturnType<typeof wire>) {
  expect(w.inserted).toHaveLength(1);
  const body = payloadText(w.inserted[0]!);
  expect(() => JSON.parse(body)).not.toThrow();
  privateFree(body);
  expect(body).not.toMatch(/goods_sign|order_amount|goods_id/);
}

// 抓详情直接拒绝外单、跳过整条归档、仅抹掉 pid 或误删自家详情。
it('[AC-B1-38c#8] 外单详情仍映射，空清单同样只留归档记录', async () => {
  for (const allowed of [slots, []]) {
    const w = wire(detailBody(outside), async () => allowed);
    const dto = await success(() => w.adapter.getPddOrderDetail(sn, ctx));
    expect(dto).toMatchObject({ order_id: sn, pid: outside, custom_parameters: attr });
    expect(w.calls.map((x) => x.type)).toEqual([detail]);
    expectHiddenDetail(w);
  }
  const hidden = detailBody(outside);
  const raw = detailBody(retired, {
    order_sn: 'SYN-visible',
    custom_parameters: 'SYN-own-attr',
    goods_name: 'SYN-own-product',
  });
  const duplicate = wire(`${hidden.slice(0, -1)},${raw.slice(1)}`);
  const order = await success(() => duplicate.adapter.getPddOrderDetail('SYN-visible', ctx));
  expect(order.pid).toBe(retired);
  expect(duplicate.inserted).toHaveLength(1);
  privateFree(expectArchivedAs(duplicate.inserted[0]!, raw));
  for (const pid of [undefined, '   ']) {
    const unreadable = detailBody(active, { pid });
    const unknown = wire(unreadable);
    const dto = await success(() => unknown.adapter.getPddOrderDetail(sn, collecting));
    expect(dto.order_id).toBe(sn);
    expect(unknown.inserted).toHaveLength(1);
    expect(payloadText(unknown.inserted[0]!)).toBe(unreadable);
  }
  const w = wire(raw);
  await success(() => w.adapter.getPddOrderDetail('SYN-visible', ctx));
  expect(payloadText(w.inserted[0]!)).toBe(raw);
});

// 抓外单详情映射失败仍进入坏行流程，或连自家坏行也一起抹掉。
it('[AC-B1-38c#16] 详情映射失败均报 invalid_dto，仅明确外单移除 rejectedRow', async () => {
  for (const pid of [outside, retired, undefined, '   ']) {
    const raw = detailBody(active, { pid, order_amount: 'bad' });
    const w = wire(raw);
    const { refused } = await outcome(() => w.adapter.getPddOrderDetail(sn, collecting));
    expect(refused).toBeInstanceOf(UnionError);
    expect(refused).toMatchObject({ code: 'invalid_dto' });
    if (pid === outside) {
      expect(refused).toMatchObject({ rejectedRow: null });
      expectHiddenDetail(w);
    } else {
      expect(refused).toMatchObject({ rejectedRow: { sub_order_id: sn } });
      expect(w.inserted).toHaveLength(1);
      expect(payloadText(w.inserted[0]!)).toBe(raw);
    }
  }
});
