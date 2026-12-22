import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { capture } from '../attribution/kit.ts';
import { detail, details } from './detail-kit.ts';
import { fieldAlert } from './worker-kit.ts';

const h = useHarness();
const timeout = 60_000;

it.each([
  { index: 0, problem: '查不到', code: null },
  { index: 1, problem: '查不到', code: null },
  { index: 2, problem: '查不到', code: null },
  { index: 0, problem: '参数有误', code: 10000 },
  { index: 1, problem: '参数有误', code: 21001 },
  { index: 2, problem: '参数有误', code: 10000 },
  { index: 0, problem: '缺金额', code: 'order_amount' },
  { index: 1, problem: '非数字', code: 'promotion_amount' },
  { index: 2, problem: '缺佣金', code: 'promotion_amount' },
  { index: 1, problem: '非数字', code: 'order_amount' },
])(
  '[AC-B1-08zzm#12] 拼多多下标 $index 的单号$problem（$code）应只略过该单、失败不重试，查到的坏单计入拉取数并留待处理',
  async ({ index, problem, code }) => {
    const s = await details(h);
    const bad = s.numbers[index]!;
    s.answer((no) => {
      if (no !== bad) return detail(no);
      if (code === null) return { order_detail_response: {} };
      if (typeof code === 'number') return { error_response: { error_code: code } };
      return detail(no, { [code]: problem === '非数字' ? 'invalid' : undefined });
    });
    expect(await capture(() => s.run(1))).toMatchObject({ ok: true });
    expect([...s.asked].sort()).toEqual(s.numbers);
    expect(await s.stored()).toEqual(s.numbers.filter((no) => no !== bad));
    const rows = await s.requests();
    expect(rows).toMatchObject([
      {
        status: 'failed',
        fetched_count: typeof code === 'string' ? 3 : 2,
        stored_count: 2,
        finished_at: s.w.clock.now(),
      },
    ]);
    if (typeof code === 'string') {
      expect(await s.pending()).toMatchObject([
        { platform: 'pdd', sub_order_id: bad, status: 'open' },
      ]);
      fieldAlert(s.w, new RegExp(code), [...s.numbers, '8765432', '7654321']);
    } else {
      expect(await s.pending()).toEqual([]);
    }
    await s.run(2);
    expect(s.asked).toHaveLength(3);
    expect(await s.requests()).toEqual(rows);
  },
  timeout,
);

it(
  '[AC-B1-08zzm#20] 拼多多部分单号查不到时，拉到但未入库的单只计入拉取数',
  async () => {
    const s = await details(h);
    const [first, missing, last] = s.numbers;
    s.answer((no) => {
      if (no === first) return detail(no, { pid: 'other-promotion-slot' });
      if (no === missing) return { order_detail_response: {} };
      return detail(no);
    });
    expect(await capture(() => s.run(1))).toMatchObject({ ok: true });
    expect([...s.asked].sort()).toEqual(s.numbers);
    expect(await s.stored()).toEqual([last]);
    expect(await s.requests()).toMatchObject([
      { status: 'failed', fetched_count: 2, stored_count: 1 },
    ]);
  },
  timeout,
);
