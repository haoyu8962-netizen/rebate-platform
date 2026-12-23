import { expect, it, vi } from 'vitest';
import type { RejectedPunishRow } from '../../domain/types.ts';
import {
  mapTaobaoPunish,
  ourPunishRows,
  parseTaobaoPunishBody,
  taobaoPunishArchiveBody,
} from './punishments.ts';

// 单元测试（实现者，B1-04zzp）：违规归档正文的改写——只删推广位可读且非我方的行、数字原文保真、
// 无可删行原样返回、非 JSON 抛错。报文全部合成。

const OURS = new Set(['111111111111', '111111111122']);

function punishPage(rows: readonly string[], extra = ''): string {
  return `{"time":1793600000000,"code":0,"msg":"ok"${extra},"data":{"page_no":1,"page_size":10,"total_count":9,"results":[${rows.join(',')}]}}`;
}

it('[AC-B1-04zzp-UNIT#1] 只删 tk_adzone_id 可读且不是我方的行；我方行与读不出推广位的行原序保留，外层字段与 total_count 原样', () => {
  const rows = [
    '{"tb_trade_id":"2900000000000003001","tk_adzone_id":111111111111}',
    '{"tb_trade_id":"2900000000000003050","tk_adzone_id":999999999999}',
    '{"tb_trade_id":"2900000000000003002","tk_adzone_id":"111111111122"}',
    '{"tb_trade_id":"2900000000000003051","tk_adzone_id":"999999999988"}',
    '{"tb_trade_id":"2900000000000003003"}',
    '{"tb_trade_id":"2900000000000003004","tk_adzone_id":"synthetic"}',
    '"synthetic-row-text"',
    'null',
  ];
  const kept = rows.filter((_row, index) => index !== 1 && index !== 3);
  const stored = taobaoPunishArchiveBody(punishPage(rows, ',"request_id":"r-1"'), OURS);
  expect(JSON.parse(stored)).toEqual(JSON.parse(punishPage(kept, ',"request_id":"r-1"')));
  expect(stored).not.toContain('2900000000000003050');
  expect(stored).not.toContain('2900000000000003051');
  expect(stored).toContain('2900000000000003004');
});

it('[AC-B1-04zzp-UNIT#2] 删行后重写的正文里 JSON 数字原文不失真（长整型、小数、指数写法）', () => {
  const rows = [
    '{"tb_trade_id":2900000000000003123,"rate":0.29999999999999999,"price":7.10,"tiny":1E-7,"tk_adzone_id":111111111111}',
    '{"rate":0.10000000000000001,"tk_adzone_id":222222222222}',
  ];
  const stored = taobaoPunishArchiveBody(punishPage(rows, ',"big":9007199254740993'), OURS);
  for (const literal of [
    '2900000000000003123',
    '0.29999999999999999',
    '7.10',
    '1E-7',
    '9007199254740993',
    '1793600000000',
    '111111111111',
  ]) {
    expect(stored).toContain(literal);
  }
  expect(stored).not.toContain('0.10000000000000001');
  expect(stored).not.toContain('222222222222');
});

it('[AC-B1-04zzp-UNIT#3] 无可删行、results 不是数组、data 或整体不是对象时原样返回；整页别家时 results 为空数组；非 JSON 抛错', () => {
  const unchanged = [
    punishPage(['{"tk_adzone_id":111111111111}', '{"tk_adzone_id":"bad"}']),
    punishPage([]),
    '{"data":{"total_count":0,"results":null}}',
    '{"data":{"total_count":0,"results":{"x":{"tk_adzone_id":999}}}}',
    '{"data":7}',
    '{"code":1}',
    '[{"tk_adzone_id":999}]',
    '  {"data" : {"results" : [ {"tk_adzone_id" : 111111111111} ] } }  ',
  ];
  for (const body of unchanged) expect(taobaoPunishArchiveBody(body, OURS)).toBe(body);
  const allForeign = taobaoPunishArchiveBody(
    punishPage(['{"tk_adzone_id":999999999999}', '{"tk_adzone_id":"999999999988"}']),
    OURS,
  );
  expect(JSON.parse(allForeign)).toEqual(JSON.parse(punishPage([])));
  for (const body of ['synthetic not json', punishPage(['{"tk_adzone_id":2']).slice(0, -5), '']) {
    expect(() => taobaoPunishArchiveBody(body, OURS)).toThrow(SyntaxError);
  }
  // 正文是合法 JSON 才拼进外壳：第二个顶层值不会借外壳混进去。
  expect(() =>
    taobaoPunishArchiveBody('{"data":{"results":[]}},"data":{"results":[]}', OURS),
  ).toThrow(SyntaxError);
});

it('[AC-B1-04zgb-UNIT#2] 重复键：data.results 写两遍且胜出那份里有别家推广位的行——按解析语义重写后照常删掉，被覆盖那份与别家行都不在，数字原文保真；无可删时也按解析语义重写', () => {
  const body =
    '{"time":1793600000000,"data":{"total_count":9,' +
    '"results":[{"tb_trade_id":"2900000000000003060","tk_adzone_id":222222222222}],' +
    '"results":[{"tb_trade_id":"2900000000000003001","tk_adzone_id":111111111111,"rate":0.29999999999999999},' +
    '{"tb_trade_id":"2900000000000003061","tk_adzone_id":999999999999}]}}';
  expect(taobaoPunishArchiveBody(body, OURS)).toBe(
    '{"time":1793600000000,"data":{"total_count":9,"results":[' +
      '{"tb_trade_id":"2900000000000003001","tk_adzone_id":111111111111,"rate":0.29999999999999999}]}}',
  );
  expect(taobaoPunishArchiveBody('{"code":1,"code":0,"data":{"results":[]}}', OURS)).toBe(
    '{"code":0,"data":{"results":[]}}',
  );
  expect(taobaoPunishArchiveBody('[{"tk_adzone_id":9,"tk_adzone_id":8}]', OURS)).toBe(
    '[{"tk_adzone_id":8}]',
  );
});

function rowOf(text: string): unknown {
  return parseTaobaoPunishBody(punishPage([text])).rows[0];
}

type Reject = NonNullable<Parameters<typeof mapTaobaoPunish>[2]>;

const TRADE = '"tb_trade_id":"2900000000000003201"';

it.each([
  [
    '状态是布尔',
    `{${TRADE},"settle_month":"202610","punish_status":true}`,
    'punish_status',
    'true',
  ],
  [
    '状态是对象',
    `{${TRADE},"settle_month":"202610","punish_status":{"v":0.10}}`,
    'punish_status',
    '{"v":0.10}',
  ],
  [
    '状态是数组',
    `{${TRADE},"settle_month":"202610","punish_status":["0"]}`,
    'punish_status',
    '["0"]',
  ],
  [
    '状态含 NUL',
    `{${TRADE},"settle_month":"202610","punish_status":"0\\u0000"}`,
    'punish_status',
    '"0\\u0000"',
  ],
  ['缺结算月', `{${TRADE},"punish_status":0}`, 'settle_month', '0'],
  ['缺结算月、状态是 "--"', `{${TRADE},"punish_status":"--"}`, 'settle_month', undefined],
  ['单号含 NUL', '{"tb_trade_id":"29\\u000001","settle_month":"202610"}', 'tb_trade_id', undefined],
] as const)(
  '[AC-B1-08zzm-UNIT#11] 违规行%s：不交出违规，告警点名字段，坏行带读得出的单号与原始状态',
  (_label, text, field, status) => {
    const warn = vi.fn();
    const left: Omit<RejectedPunishRow, 'raw_payload_id'>[] = [];
    expect(mapTaobaoPunish(rowOf(text), warn, (row) => left.push(row))).toBeNull();
    expect(warn.mock.calls).toEqual([[{ event: 'taobao_punish_row_skipped', field }]]);
    expect(left).toEqual([
      {
        order_id: field === 'tb_trade_id' ? null : '2900000000000003201',
        detail: `taobao_punish_row_skipped field=${field}`,
        row_hash: expect.stringMatching(/^[0-9a-f]{32}$/),
        ...(status === undefined ? {} : { raw_status: status }),
      },
    ]);
  },
);

it.each([
  ['64 个数字', '"' + '2'.repeat(64) + '"', '2'.repeat(64)],
  ['64 个非 BMP 字符', '"' + '\u{20000}'.repeat(64) + '"', '\u{20000}'.repeat(64)],
  ['65 个数字', '"' + '2'.repeat(65) + '"', null],
  ['65 位 JSON 数字', '2'.repeat(65), null],
  ['9000 个字符', '"' + 'x'.repeat(9000) + '"', null],
] as const)(
  '[AC-B1-08zzm-UNIT#24] 违规坏行的单号（%s）：不超过契约 sub_order_id 的 64 个字符才带上，超过的按单号读不出，告警照样点名字段',
  (_label, id, expected) => {
    const read = (row: string, visit: (value: unknown, reject: Reject) => unknown) => {
      const left: Omit<RejectedPunishRow, 'raw_payload_id'>[] = [];
      visit(rowOf(row), (bad) => left.push(bad));
      return left.map((bad) => [bad.order_id, bad.detail]);
    };
    const warn = vi.fn();
    expect(
      read(`{"tb_trade_id":${id},"punish_status":0}`, (row, reject) =>
        mapTaobaoPunish(row, warn, reject),
      ),
    ).toEqual([[expected, 'taobao_punish_row_skipped field=settle_month']]);
    expect(
      read(`{"tb_trade_id":${id}}`, (row, reject) => ourPunishRows([row], OURS, warn, reject)),
    ).toEqual([[expected, 'taobao_punish_row_skipped field=tk_adzone_id']]);
    expect(warn.mock.calls).toEqual([
      [{ event: 'taobao_punish_row_skipped', field: 'settle_month' }],
      [{ event: 'taobao_punish_row_skipped', field: 'tk_adzone_id' }],
    ]);
  },
);

it('[AC-B1-08zzm-UNIT#25] 对照：字段齐全的违规行不受单号长度上限影响，照原样交出', () => {
  const reject = vi.fn();
  const id = '2'.repeat(65);
  const row = rowOf(`{"tb_trade_id":"${id}","settle_month":"202610","punish_status":0}`);
  expect(mapTaobaoPunish(row, undefined, reject)).toMatchObject({
    order_id: id,
    punish_status: '0',
  });
  expect(reject).not.toHaveBeenCalled();
});

it('[AC-B1-08zzm-UNIT#29] 状态是对象、只是成员次序不同的同一行：内容指纹与原始状态都相同，数字保原文', () => {
  const left: Omit<RejectedPunishRow, 'raw_payload_id'>[] = [];
  for (const status of ['{"b":{"y":1.0,"x":[0]},"a":"2"}', '{"a":"2","b":{"x":[0],"y":1.0}}']) {
    const row = `{${TRADE},"settle_month":"202610","punish_status":${status}}`;
    expect(mapTaobaoPunish(rowOf(row), vi.fn(), (one) => left.push(one))).toBeNull();
  }
  expect(left).toHaveLength(2);
  expect(left[1]).toEqual(left[0]);
  expect(left[0]!.raw_status).toBe('{"a":"2","b":{"x":[0],"y":1.0}}');
});

it('[AC-B1-08zzm-UNIT#12] 对照：状态缺失、null、"--"、空串交出 null，文本与数字原样交出，都不算坏行', () => {
  const reject = vi.fn();
  const read = (status: string) =>
    mapTaobaoPunish(rowOf(`{${TRADE},"settle_month":"202610"${status}}`), undefined, reject)
      ?.punish_status;
  for (const status of [
    '',
    ',"punish_status":null',
    ',"punish_status":"--"',
    ',"punish_status":""',
  ]) {
    expect(read(status)).toBeNull();
  }
  expect([',"punish_status":0', ',"punish_status":"1"', ',"punish_status":2'].map(read)).toEqual([
    '0',
    '1',
    '2',
  ]);
  expect(reject).not.toHaveBeenCalled();
});

it('[AC-B1-08zzm-UNIT#13] 推广位：我方的留下，别家的只计数，读不出的按坏行交出并告警', () => {
  const rows = parseTaobaoPunishBody(
    punishPage([
      `{${TRADE},"tk_adzone_id":111111111111}`,
      '{"tb_trade_id":"2900000000000003202","tk_adzone_id":999999999999}',
      '{"tb_trade_id":"2900000000000003203"}',
    ]),
  ).rows;
  const warn = vi.fn();
  const left: Omit<RejectedPunishRow, 'raw_payload_id'>[] = [];
  expect(ourPunishRows(rows, OURS, warn, (row) => left.push(row))).toEqual({
    kept: [rows[0]],
    foreign: 1,
  });
  expect(warn.mock.calls).toEqual([
    [{ event: 'taobao_punish_row_skipped', field: 'tk_adzone_id' }],
  ]);
  expect(left.map((row) => row.order_id)).toEqual(['2900000000000003203']);
});
