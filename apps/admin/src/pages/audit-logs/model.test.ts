// Unit tests of the audit log helpers (F1-10j): Beijing-time input, filters and difference rows.
import { expect, it } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import {
  ABSENT,
  EMPTY_DRAFT,
  actionName,
  addressOf,
  beijingInput,
  changedFirst,
  diffRows,
  filtersOf,
  listStart,
  outcomeUnknown,
  valueText,
} from './model.ts';

it('[AC-F1-10j-UNIT#1] 北京时间输入转为带 +08:00 的 ISO，非法日期拒绝', () => {
  expect(beijingInput('2026-10-19 00:00:00')).toBe('2026-10-19T00:00:00+08:00');
  expect(beijingInput('2026-10-19')).toBe('2026-10-19T00:00:00+08:00');
  expect(beijingInput('2026-02-30 00:00')).toBeUndefined();
  expect(beijingInput('昨天')).toBeUndefined();
});

it('[AC-F1-10j-UNIT#2] 空白筛选不发，起止颠倒报 range', () => {
  expect(filtersOf({ ...EMPTY_DRAFT, actor: '  ' })).toEqual({ ok: true, filters: {} });
  expect(
    filtersOf({ ...EMPTY_DRAFT, from: '2026-10-20 00:00:00', to: '2026-10-19 00:00:00' }),
  ).toEqual({ ok: false, field: 'from', kind: 'range' });
});

it('[AC-F1-10j-UNIT#3] 差异行按字段并集，缺失一侧为 ABSENT，标量整体一行', () => {
  const rows = diffRows({ a: 1, b: [1] }, { b: [1], c: false });
  expect(rows.map((row) => [row.field, row.changed])).toEqual([
    ['a', true],
    ['b', false],
    ['c', true],
  ]);
  expect(rows[0]!.after).toBe(ABSENT);
  expect(diffRows(null, null)).toEqual([]);
  const whole = diffRows('x', ['y', 0]);
  expect(whole).toHaveLength(1);
  expect(whole[0]!.field).toBeUndefined();
  expect(valueText(whole[0]!.after, '—')).toBe('["y",0]');
  expect(valueText(ABSENT, '—')).toBe('—');
});

it('[AC-ADMUI-SY4-UNIT#1] 对象类型在框里显示中文名，查询和地址用编码；没登记的编码原样来回', () => {
  const start = listStart({ target_type: 'config_item', from: '2026-10-19T08:00' }, []);
  expect(start.draft.targetType).toBe('配置项');
  expect(start.draft.from).toBe('2026-10-19 08:00');
  expect(start.filters).toEqual({
    target_type: 'config_item',
    from: '2026-10-19T08:00:00+08:00',
  });
  expect(addressOf(start.draft, 1).target_type).toBe('config_item');
  const custom = listStart({ target_type: 'custom_entity' }, []);
  expect(custom.draft.targetType).toBe('custom_entity');
  expect(custom.filters).toEqual({ target_type: 'custom_entity' });
  expect(filtersOf({ ...EMPTY_DRAFT, targetType: 'config_item' })).toEqual({
    ok: true,
    filters: { target_type: 'config_item' },
  });
  expect(actionName('toString')).toBeUndefined();
});

it('[AC-ADMUI-SY4-UNIT#2] 变更的字段排在前面，两部分各自保持原来的先后', () => {
  const rows = changedFirst(diffRows({ a: 1, b: 1, c: 1, d: 1 }, { a: 1, b: 2, c: 1, d: 3 }));
  expect(rows.map((row) => row.field)).toEqual(['b', 'd', 'a', 'c']);
});

it('[AC-ADMUI-SY4-UNIT#3] 创建导出断网或服务端 5xx 算结果未知，明确拒绝不算', () => {
  const api = (code: number, httpStatus: number) =>
    new AdminApiError({ kind: 'api', code, msg: '', data: null, httpStatus });
  expect(outcomeUnknown(new TypeError('offline'))).toBe(true);
  expect(outcomeUnknown(api(50000, 500))).toBe(true);
  expect(outcomeUnknown(api(20001, 200))).toBe(false);
  expect(outcomeUnknown(api(10403, 200))).toBe(false);
});
