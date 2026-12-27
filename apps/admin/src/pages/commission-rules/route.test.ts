import { expect, it } from 'vitest';
import { FROM_LIST } from '../../layout/list-memory.tsx';
import {
  FROM_DRAFT_ROW,
  cameFromDraftRow,
  commissionRuleRouteOf,
  trialPath,
  versionPath,
} from './route.ts';

it('[AC-F1-08cj-UNIT#17] 地址解析：new 不是版本号，编号按 URL 解码，解码失败按原样', () => {
  expect(commissionRuleRouteOf('commission-rules/new')).toEqual({ kind: 'new' });
  expect(commissionRuleRouteOf('commission-rules/0199a3b4-5c6d')).toEqual({
    kind: 'version',
    versionId: '0199a3b4-5c6d',
  });
  expect(commissionRuleRouteOf('commission-rules/a%20b')).toEqual({
    kind: 'version',
    versionId: 'a b',
  });
  expect(commissionRuleRouteOf('commission-rules/%E0%A4%A')).toEqual({
    kind: 'version',
    versionId: '%E0%A4%A',
  });
  for (const other of ['commission-rules', 'commission-rules/', 'commission-rules/a/b', 'config/a'])
    expect(commissionRuleRouteOf(other)).toBeUndefined();
});

it('[AC-F1-08cj-UNIT#18] 生成的地址能解析回同一个编号，试算入口只多一个 focus 参数', () => {
  expect(commissionRuleRouteOf(versionPath('a/b c').slice(1))).toEqual({
    kind: 'version',
    versionId: 'a/b c',
  });
  expect(trialPath('id')).toBe('/commission-rules/id?focus=trial');
});

it('[AC-F1-08cj-UNIT#19] 只有草稿行的【编辑】【试算】带「从草稿行进来」的标记', () => {
  expect(cameFromDraftRow(FROM_DRAFT_ROW)).toBe(true);
  expect(FROM_DRAFT_ROW.fromList).toBe(true);
  for (const state of [FROM_LIST, null, undefined, 'fromDraftRow', { fromDraftRow: 'yes' }])
    expect(cameFromDraftRow(state)).toBe(false);
});
