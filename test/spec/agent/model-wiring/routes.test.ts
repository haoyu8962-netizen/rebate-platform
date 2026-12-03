import { expect, it } from 'vitest';

import {
  checkConsent,
  consentVendors,
  modelRouteTable,
  parseConsentFile,
  parseRouteFile,
  routeEntryUsable,
  routeSelectionOf,
  vendorEndpoints,
} from '../../../../apps/api/src/modules/agent/model-gateway/index.ts';
import { entry } from '../model-routing/kit.ts';
import { ENDPOINT, readYaml } from './kit.ts';

const HIDDEN = 'synthetic-route-value-do-not-log';

function routeDoc() {
  return {
    cross_vendor: [],
    endpoints: { qwen: ENDPOINT },
    entries: [entry('flash'), entry('plus')],
  };
}

function withEntry(fields: Record<string, unknown>) {
  return { ...routeDoc(), entries: [{ ...entry('flash'), ...fields }] };
}

function withEndpoint(qwen: unknown) {
  return { ...routeDoc(), endpoints: { qwen } };
}

it('[AC-B3-03t#1][BR-AI-14][BR-AI-21] 仓库路由通过同意检查并与运行时镜像逐项一致', () => {
  const doc = readYaml('specs/agent-model-routes.yaml');
  const parsed = parseRouteFile(doc);
  const consent = parseConsentFile(readYaml('specs/agent-consent-vendors.yaml'));
  expect(parsed.problems).toEqual([]);
  expect(consent.problems).toEqual([]);
  expect(checkConsent(parsed.table, consent.vendors)).toEqual([]);
  expect(doc).toEqual({
    cross_vendor: parsed.table.crossVendor,
    endpoints: parsed.endpoints,
    entries: parsed.table.entries,
  });
  expect(modelRouteTable()).toEqual(parsed.table);
  expect(vendorEndpoints()).toEqual(parsed.endpoints);
});

it('[AC-B3-03t#1][BR-AI-21] 已签、待签与未评测的锁定快照均可写入路由文件', () => {
  const entries = [
    entry('flash'),
    entry('plus', { evaluation: { report: 'reports/synthetic-plus.md', signed: false } }),
    entry('future', { evaluation: null }),
  ];
  const doc = { ...routeDoc(), entries };
  expect(parseRouteFile(doc)).toEqual({
    table: { entries, crossVendor: [] },
    endpoints: doc.endpoints,
    problems: [],
  });
});

it('[AC-B3-03t#1][BR-AI-14][BR-AI-21] 路由拒绝坏形状且问题只定位键或条目', () => {
  const { id, vendor, tier, model } = entry('flash');
  const duplicate = [entry('flash'), entry('flash')];
  const extraEvaluation = { report: 'r.md', signed: true, extra: HIDDEN };
  const cases: readonly (readonly [string, unknown, RegExp])[] = [
    ['非对象', null, /root|top|route|cross_vendor|endpoints|entries/],
    ['数组顶层', [], /root|top|route|cross_vendor|endpoints|entries/],
    ['缺顶层键', { cross_vendor: [], entries: [] }, /endpoints/],
    ['多顶层键', { ...routeDoc(), extra: HIDDEN }, /extra/],
    ['跨厂商槽位非数组', { ...routeDoc(), cross_vendor: HIDDEN }, /cross_vendor/],
    ['跨厂商槽位元素非字符串', { ...routeDoc(), cross_vendor: [17] }, /cross_vendor/],
    ['跨厂商槽位已开启', { ...routeDoc(), cross_vendor: [HIDDEN] }, /cross_vendor/],
    ['接入点非对象', { ...routeDoc(), endpoints: [] }, /endpoints/],
    ['厂商未登记', { ...routeDoc(), endpoints: { alien: ENDPOINT } }, /endpoints|alien/],
    ['接入点非字符串', withEndpoint(17), /endpoints|qwen/],
    ['接入点非 URL', withEndpoint(HIDDEN), /endpoints|qwen/],
    ['接入点非 HTTPS', withEndpoint('http://example.invalid'), /endpoints|qwen/],
    ['含用户信息', withEndpoint('https://' + HIDDEN + '@example.invalid'), /endpoints|qwen/],
    ['含查询串', withEndpoint(ENDPOINT + '?q=' + HIDDEN), /endpoints|qwen/],
    ['含片段', withEndpoint(ENDPOINT + '#' + HIDDEN), /endpoints|qwen/],
    ['条目表非数组', { ...routeDoc(), entries: HIDDEN }, /entries/],
    ['条目非对象', { ...routeDoc(), entries: [HIDDEN] }, /entries/],
    ['条目缺键', { ...routeDoc(), entries: [{ id, vendor, tier, model }] }, /evaluation|flash/],
    ['条目多键', withEntry({ extra: HIDDEN }), /extra|flash/],
    ['条目 id 为空', withEntry({ id: '' }), /id/],
    ['条目 id 非字符串', withEntry({ id: 17 }), /id/],
    ['条目 id 重复', { ...routeDoc(), entries: duplicate }, /id|flash/],
    ['条目厂商未登记', withEntry({ vendor: HIDDEN }), /vendor|flash/],
    ['条目档位非法', withEntry({ tier: HIDDEN }), /tier|flash/],
    ['快照未锁定', withEntry({ model: 'qwen-flash' }), /model|flash/],
    ['日期快照含 latest', withEntry({ model: 'qwen-flash-latest-2025-07-28' }), /model|flash/],
    ['快照非字符串', withEntry({ model: 17 }), /model|flash/],
    ['评测非对象', withEntry({ evaluation: HIDDEN }), /evaluation|flash/],
    ['评测缺签名', withEntry({ evaluation: { report: 'r.md' } }), /signed|evaluation|flash/],
    ['评测多键', withEntry({ evaluation: extraEvaluation }), /extra|evaluation|flash/],
    ['空报告', withEntry({ evaluation: { report: '', signed: true } }), /report|evaluation|flash/],
    ['报告非字符串', withEntry({ evaluation: { report: 17, signed: true } }), /report|flash/],
    ['签名非布尔', withEntry({ evaluation: { report: 'r.md', signed: HIDDEN } }), /signed|flash/],
    ['厂商没有接入点', { ...routeDoc(), endpoints: {} }, /endpoints|flash|plus/],
  ];
  for (const [label, doc, key] of cases) {
    const { problems } = parseRouteFile(doc);
    expect(problems.length, label).toBeGreaterThan(0);
    const identifiesField = problems.some((problem) => key.test(problem));
    expect(identifiesField, label).toBe(true);
    for (const problem of problems) expect(problem, label).not.toContain(HIDDEN);
  }
});

it('[AC-B3-03t#2][BR-AI-14] 仓库同意清单与运行时镜像一致', () => {
  const doc = readYaml('specs/agent-consent-vendors.yaml');
  const parsed = parseConsentFile(doc);
  expect(parsed.problems).toEqual([]);
  expect(doc).toEqual({ vendors: parsed.vendors });
  expect(consentVendors()).toEqual(parsed.vendors);
});

it('[AC-B3-03t#2][BR-AI-14] 同意清单只接收非空且去重的已登记厂商数组', () => {
  expect(parseConsentFile({ vendors: ['qwen', 'glm'] })).toEqual({
    vendors: ['qwen', 'glm'],
    problems: [],
  });
  for (const doc of [
    null,
    { vendors: 'qwen' },
    { vendors: [17] },
    { vendors: ['alien'] },
    { vendors: ['qwen', 'qwen'] },
    { vendors: [] },
    { vendors: ['qwen'], extra: true },
  ]) {
    expect(parseConsentFile(doc).problems.length, JSON.stringify(doc)).toBeGreaterThan(0);
  }
});

it('[AC-B3-03t#2][BR-AI-14] 同意范围逐条约束路由，同意也不能启用仅限离线的厂商', () => {
  const glm = entry('offline-only', { vendor: 'glm' });
  const table = { crossVendor: [], entries: [entry('flash'), glm] };
  const missing = checkConsent(table, ['qwen']);
  expect(missing).toHaveLength(1);
  expect(missing[0]).toContain(glm.id);
  const offline = checkConsent(table, ['qwen', 'glm']);
  expect(offline).toHaveLength(1);
  expect(offline[0]).toContain('glm');
  const both = checkConsent(table, ['glm']);
  expect(both).toHaveLength(2);
  expect(both).toEqual(
    expect.arrayContaining([expect.stringContaining('flash'), expect.stringContaining('glm')]),
  );
});

it('[AC-B3-03t#2][BR-AI-14] 同意清单里只能离线的厂商单独报问题', () => {
  const problems = checkConsent({ crossVendor: [], entries: [entry('flash')] }, ['qwen', 'glm']);
  expect(problems).toHaveLength(1);
  expect(problems[0]).toContain('glm');
});

it('[AC-B3-03t#3][BR-AI-14][BR-AI-21] 可用性按条目自身档位及同意、快照、签字和报告判断', () => {
  const qwen = { consentVendors: ['qwen'] };
  expect(routeEntryUsable(entry('flash'), qwen)).toBe(true);
  expect(routeEntryUsable(entry('plus'), qwen)).toBe(true);
  const rejected = [
    entry('unreviewed', { evaluation: null }),
    entry('unsigned', { evaluation: { report: 'reports/synthetic.md', signed: false } }),
    entry('missing-report', { evaluation: { report: '  ', signed: true } }),
    entry('moving-model', { model: 'qwen-flash' }),
  ];
  for (const candidate of rejected) {
    expect(routeEntryUsable(candidate, qwen), candidate.id).toBe(false);
  }
  expect(routeEntryUsable(entry('flash'), { consentVendors: [] })).toBe(false);
  const offline = entry('offline', { vendor: 'glm' });
  expect(routeEntryUsable(offline, { consentVendors: ['qwen', 'glm'] })).toBe(false);
});

it('[AC-B3-03t#4][BR-AI-14] 无配置按无模型处理，有效选择返回独立对象', () => {
  const noModel = { mode: 'no_model' };
  for (const input of [null, undefined, noModel]) {
    const result = routeSelectionOf(input);
    expect(result).toEqual({ selection: { mode: 'no_model' }, valid: true });
    expect(result.selection).not.toBe(input);
  }
  for (const backup of ['plus', null]) {
    const input = { mode: 'models', primary: 'flash', backup };
    const result = routeSelectionOf(input);
    expect(result).toEqual({ selection: input, valid: true });
    expect(result.selection).not.toBe(input);
    input.primary = 'later';
    expect(result.selection).toEqual({ mode: 'models', primary: 'flash', backup });
    Reflect.set(result.selection, 'primary', 'different');
    expect(input.primary).toBe('later');
  }
});

it('[AC-B3-03t#4][BR-AI-14] 无效选择全部关回无模型', () => {
  for (const input of [
    {},
    17,
    'models',
    [],
    { mode: 'unknown' },
    { mode: 'no_model', extra: true },
    { mode: 'models' },
    { mode: 'models', primary: 'flash' },
    { mode: 'models', backup: null },
    { mode: 'models', primary: '', backup: null },
    { mode: 'models', primary: 17, backup: null },
    { mode: 'models', primary: 'flash', backup: '' },
    { mode: 'models', primary: 'flash', backup: 17 },
    { mode: 'models', primary: 'flash', backup: undefined },
    { mode: 'models', primary: 'flash', backup: 'plus', extra: true },
  ]) {
    expect(routeSelectionOf(input), JSON.stringify(input)).toEqual({
      selection: { mode: 'no_model' },
      valid: false,
    });
  }
});
