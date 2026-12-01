// B2-19a · 京东已结算的判定（BR-FUND-02 细则第 1、4 点；BR-CALC-03 京东行）。全部走生产的 JdUnionAdapter.listOrders。
// 每条反例前都有一个必须已结算的对照：什么都不写的实现（现状）在对照处就红。
import { propParams } from '@couli/testing';
import fc from 'fast-check';
import { afterEach, expect, it, vi } from 'vitest';
import { FixedClock } from '../../../../apps/api/src/modules/platform/index.ts';
import { ctx } from '../../union/jd-orders/kit.ts';
import { at } from '../wiring/db-kit.ts';
import {
  FIRST_PAST,
  LAST_NOT_PAST,
  LATER,
  OFF,
  ON,
  PAY_MONTH,
  expectControl,
  expectNotSettled,
  expectSettled,
  finishedRow,
  jdAdapter,
  listed,
  listedOne,
  num,
  windowAt,
  type SettleSwitch,
} from './kit.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// 错实现：不读 payMonth、只认一种形状、settled_at 取当前时间或 UTC 零点、结算佣金取 estimateFee（123）。
it.each([
  ['整数', num(PAY_MONTH)],
  ['字符串', PAY_MONTH],
] as const)(
  '[AC-B2-19a#1] 17 且 payMonth（%s）已过、开关开：settle_commission_fen = actualFee 789 分，settled_at = payMonth 当日 00:00（+08:00），est 与 commission 仍取 actualFee',
  async (_shape, payMonth) => {
    const order = await listedOne(finishedRow({ payMonth }), { now: LATER });
    expectSettled(order);
    expect(order).toMatchObject({ est_commission_fen: 789n, commission_fen: 789n });
    expect(order.received_at).toEqual(at('2026-10-31T04:00:00.000Z'));
  },
);

// 错实现：0 / 空 / 非法当已过（如 0 < 今天的数值比较、Date.parse 滚月、去符号、前缀匹配）；
// 或因 payMonth 不合格拒掉整行（listedOne 断言没有被拒的行，est 照写）。
it.each([
  ['整数 0', num('0')],
  ['字符串 0', '0'],
  ['空串', ''],
  ['缺键', undefined],
  ['JSON null', null],
  ['布尔', true],
  ['不是日期的文本', 'not-a-date'],
  ['带分隔符', '2026-11-20'],
  ['前后空白', ' 20261120 '],
  ['全角数字', '２０２６１１２０'],
  ['七位', num('2026112')],
  ['九位', num('202611200')],
  ['六位年月', num('202611')],
  ['负数', num('-20261120')],
  ['小数', num('20261120.5')],
  ['科学计数法', num('2.026112e7')],
  ['13 月', num('20261301')],
  ['0 月', num('20260001')],
  ['0 日', num('20261100')],
  ['2 月 30 日', num('20260230')],
  ['平年 2 月 29 日', num('20260229')],
  ['11 月 31 日', '20261131'],
])(
  '[AC-B2-19a#2] payMonth 为%s：不算已结算，不写结算佣金，该行照常映射（actualFee 只作预估）',
  async (_name, payMonth) => {
    await expectControl();
    const order = await listedOne(finishedRow({ payMonth }), { now: LATER });
    expectNotSettled(order);
    expect(order).toMatchObject({ raw_status: '17', est_commission_fen: 789n });
  },
);

const BOUNDARIES = [
  // payMonth、北京当日的最后一毫秒（等于当日）、次日第一毫秒（早于当日）、payMonth 当日 00:00（+08:00）
  ['20261120', LAST_NOT_PAST, FIRST_PAST, '2026-11-19T16:00:00.000Z'],
  ['20261231', '2026-12-31T15:59:59.999Z', '2026-12-31T16:00:00.000Z', '2026-12-30T16:00:00.000Z'],
  ['20280229', '2028-02-29T15:59:59.999Z', '2028-02-29T16:00:00.000Z', '2028-02-28T16:00:00.000Z'],
] as const;

// 错实现：按 UTC 日期比（次日第一毫秒仍是同一 UTC 日，不结算）；按时刻比 settled_at < now（当日就结算）；<=。
it.each(BOUNDARIES)(
  '[AC-B2-19a#3] 当日边界按 +08:00 日期：payMonth %s 等于当日（%s）与晚于当日都不算，次日 00:00（%s）起已结算',
  async (payMonth, lastNotPast, firstPast, settledAt) => {
    const input = finishedRow({ payMonth: num(payMonth) });
    expectSettled(await listedOne(input, { now: firstPast }), 789n, at(settledAt));
    expectNotSettled(await listedOne(input, { now: lastNotPast }));
    expectNotSettled(await listedOne(input, { now: settledAt }));
    const before = new FixedClock(settledAt);
    before.advanceMs(-1);
    expectNotSettled(await listedOne(input, { now: before.now().toISOString() }));
    const monthBefore = new FixedClock(settledAt);
    monthBefore.advanceMs(-30 * 86_400_000);
    expectNotSettled(await listedOne(input, { now: monthBefore.now().toISOString() }));
  },
);

// 错实现：用进程时区的年月日。
it.each(['UTC', 'America/New_York', 'Asia/Shanghai', 'Pacific/Kiritimati'])(
  '[AC-B2-19a#4] 进程时区 %s 下判定与 settled_at 不变',
  async (zone) => {
    vi.stubEnv('TZ', zone);
    expectSettled(await listedOne(finishedRow(), { now: FIRST_PAST }));
    expectNotSettled(await listedOne(finishedRow(), { now: LAST_NOT_PAST }));
  },
);

// 错实现：new Date() / Date.now()。
it('[AC-B2-19a#5] 只读注入时钟：系统时间在 2020 年、注入时钟已过 → 已结算；系统时间在 2030 年、注入时钟未过 → 不算', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse('2020-01-01T00:00:00.000Z') });
  expectSettled(await listedOne(finishedRow(), { now: FIRST_PAST }));
  vi.setSystemTime(Date.parse('2030-01-01T00:00:00.000Z'));
  expectNotSettled(await listedOne(finishedRow(), { now: LAST_NOT_PAST }));
});

// 错实现：只看 payMonth 不看 validCode。
it.each(['15', '16', '18', '24', '-1', '3', '13', '117', '170'])(
  '[AC-B2-19a#6] validCode %s、payMonth 已过：不算已结算，不写结算佣金',
  async (code) => {
    await expectControl();
    const order = await listedOne(finishedRow({ validCode: num(code) }), { now: LATER });
    expectNotSettled(order);
    expect(order).toMatchObject({ raw_status: code, est_commission_fen: 123n });
  },
);

// 错实现：忽略开关；没有读口当开（冻结的 jd-orders 用例没有读口、恒 null）。
it.each([
  ['关', OFF],
  ['没有读口', null],
] as const)(
  '[AC-B2-19a#7] 开关%s：17 且 payMonth 已过也不写结算佣金，actualFee 只作预估',
  async (_name, settle) => {
    await expectControl();
    const order = await listedOne(finishedRow(), { now: LATER, settle });
    expectNotSettled(order);
    expect(order.est_commission_fen).toBe(789n);
  },
);

// 错实现：构造时读一次、跨 App 共用、缓存上次的值。
it('[AC-B2-19a#8] 开关按 ctx.appId 读，不缓存：改了下一次 listOrders 就变，不同 App 各读各的', async () => {
  const values = new Map([
    ['app-a', true],
    ['app-b', false],
  ]);
  const read = vi.fn<SettleSwitch['read']>(async (appId) => values.get(appId) ?? false);
  const adapter = jdAdapter([finishedRow()], { now: LATER, settle: { read } });
  const first = async (appId: string) => {
    const page = await adapter.listOrders(windowAt(LATER), {}, { ...ctx, appId });
    expect(page.items).toHaveLength(1);
    return page.items[0]!;
  };
  expect(read).not.toHaveBeenCalled();
  expectSettled(await first('app-a'));
  expectNotSettled(await first('app-b'));
  values.set('app-a', false);
  expectNotSettled(await first('app-a'));
  values.set('app-b', true);
  expectSettled(await first('app-b'));
  expect(new Set(read.mock.calls.map(([appId]) => appId))).toEqual(new Set(['app-a', 'app-b']));
});

// 错实现：读失败吞掉当关（漏写结算）或当开（关掉的开关被绕过）。
it('[AC-B2-19a#9] 开关读失败：有候选行的 listOrders 失败（由订单同步重试该窗），不当作开或关', async () => {
  let fail = false;
  const settle: SettleSwitch = {
    read: async () => {
      if (fail) throw new Error('FAKE_CONFIG_STORE_DOWN');
      return true;
    },
  };
  expectSettled(await listedOne(finishedRow(), { now: LATER, settle }));
  fail = true;
  const outcome = await listed([finishedRow()], { now: LATER, settle }).then(
    () => 'resolved',
    () => 'rejected',
  );
  expect(outcome).toBe('rejected');
});

// 错实现：0 当缺失写 null、负值收 0（commission_fen 才收 0）、四舍五入、过 JS number。
it.each([
  ['0.0', 0n, 0n],
  ['0.009', 0n, 0n],
  ['7.899', 789n, 789n],
  ['-3.20', -320n, 0n],
  ['-3.205', -321n, 0n],
  ['90071992547409.93', 9007199254740993n, 9007199254740993n],
] as const)(
  '[AC-B2-19a#10] actualFee %s：结算佣金 %s 分，与 est 同一取法（元转分 BR-CALC-26）；commission_fen 照旧不小于 0（%s）',
  async (text, fen, commission) => {
    const order = await listedOne(finishedRow({ actualFee: num(text) }), { now: LATER });
    expectSettled(order, fen);
    expect(order).toMatchObject({ est_commission_fen: fen, commission_fen: commission });
  },
);

// 错实现：算不出按 0 写结算佣金，或退回 estimateFee。现行口径（冻结）：17 的 actualFee 不合格该行 invalid_dto。
it.each([
  ['缺键', undefined],
  ['JSON null', null],
  ['字符串', '7.89'],
  ['文本', 'not-an-amount'],
])(
  '[AC-B2-19a#11] actualFee %s：该行进 rejected，不产出结算佣金 0 的单；同页的好行照常已结算',
  async (_name, actualFee) => {
    const good = finishedRow({ id: '2026103012345678902' });
    const bad = finishedRow({ id: '2026103012345678903', actualFee });
    const page = await listed([bad, good], { now: LATER });
    expect(page.items).toHaveLength(1);
    expect(page.items[0]!.sub_order_id).toBe('2026103012345678902');
    expectSettled(page.items[0]!);
    expect(page.rejected).toMatchObject([{ sub_order_id: '2026103012345678903' }]);
  },
);

// 错实现：一页共用一个判定（按首行）。
it('[AC-B2-19a#12] 同一页各行各判：已过、未过、0、非 17 互不影响', async () => {
  const rows = [
    finishedRow({ id: '1', payMonth: num('20261127') }),
    finishedRow({ id: '2', payMonth: num('20261128') }),
    finishedRow({ id: '3', payMonth: num('0') }),
    finishedRow({ id: '4', validCode: num('16') }),
    finishedRow({ id: '5', payMonth: '20261120', actualFee: num('8.01') }),
  ];
  const page = await listed(rows, { now: LATER, settle: ON });
  expect(page.items.map((order) => [order.sub_order_id, order.settle_commission_fen])).toEqual([
    ['1', 789n],
    ['2', null],
    ['3', null],
    ['4', null],
    ['5', 801n],
  ]);
  expect(page.items.map((order) => order.settled_at?.toISOString() ?? null)).toEqual([
    '2026-11-26T16:00:00.000Z',
    null,
    null,
    null,
    '2026-11-19T16:00:00.000Z',
  ]);
});

/** 2026-01-01 起第 n 天的 yyyyMMdd 与当日 00:00（+08:00）的毫秒（测试内独立算，与实现无关）。 */
const DAY_MS = 86_400_000;
const EPOCH = Date.parse('2026-01-01T00:00:00.000Z');
function dayOf(index: number): { readonly text: string; readonly startMs: number } {
  const ms = EPOCH + index * DAY_MS;
  return {
    text: new Date(ms).toISOString().slice(0, 10).replaceAll('-', ''),
    startMs: ms - 8 * 3_600_000,
  };
}

/** 2^31 + 1 与 2^53 + 1：int4 与 JS number 都装不下的分。 */
const OVER_INT4 = 2_147_483_649n;
const OVER_NUMBER = 9_007_199_254_740_993n;

it('[AC-B2-19a#13] 属性：任意 payMonth 日、任意时刻、任意正负 actualFee：当且仅当时刻不早于次日 00:00（+08:00）时结算佣金 = est，settled_at 恒为 payMonth 当日 00:00', async () => {
  const cents = fc.oneof(
    fc.bigInt({ min: -999_999n, max: 999_999n }),
    fc.constantFrom(0n, 1n, -1n, 7n, -333n, OVER_INT4, -OVER_INT4, OVER_NUMBER),
    fc.bigInt({ min: OVER_INT4, max: OVER_NUMBER }),
  );
  await fc.assert(
    fc.asyncProperty(
      fc.integer({ min: 0, max: 1500 }),
      fc.integer({ min: -3 * DAY_MS, max: 3 * DAY_MS }),
      cents,
      fc.boolean(),
      async (index, offsetMs, fee, asText) => {
        const day = dayOf(index);
        const now = day.startMs + DAY_MS + offsetMs;
        const abs = fee < 0n ? -fee : fee;
        const sign = fee < 0n ? '-' : '';
        const yuan = `${sign}${String(abs / 100n)}.${String(abs % 100n).padStart(2, '0')}`;
        const order = await listedOne(
          finishedRow({
            payMonth: asText ? day.text : num(day.text),
            actualFee: num(yuan),
          }),
          { now: new Date(now).toISOString() },
        );
        if (offsetMs >= 0) expectSettled(order, fee, new Date(day.startMs));
        else expectNotSettled(order);
        expect(order.est_commission_fen).toBe(fee);
        return true;
      },
    ),
    {
      ...propParams(),
      // 0、±1、奇数与大于 2^31 的金额、当日边界两侧：任何种子下都先跑这几例。
      examples: [
        [0, 0, 0n, false],
        [0, 0, 1n, true],
        [1, -1, 1n, false],
        [58, 1, -1n, true],
        [364, DAY_MS, -333n, false],
        [789, -DAY_MS, 7n, true],
        [1500, 0, OVER_INT4, false],
        [1500, 1, -OVER_INT4, true],
        [323, 0, OVER_NUMBER, false],
      ],
    },
  );
}, 900_000);
