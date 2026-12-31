import { expect, it } from 'vitest';
import {
  accepts,
  at,
  body,
  contract,
  data,
  description,
  enumField,
  errorExamples,
  field,
  list,
  object,
  op,
  params,
  propertiesIn,
  required,
  resolve,
  without,
  yaml,
  type Obj,
} from '../admin-order-actions/kit.ts';
import { closed } from '../order-claims/kit.ts';
import { bindings } from '../order-claims/source-kit.ts';

// 独立预期来自任务书第 9 节及台账补丁 1。
const collection = '/admin/v1/commission-rules';
const version = `${collection}/{rule_version_id}`;
const validation = `${version}/validation`;
const trials = `${version}/trials`;
const publish = `${version}/publish`;
const revoke = `${version}/revoke`;
const routes = [
  ['get', collection, 'adminListCommissionRuleVersions', [20001]],
  ['get', version, 'adminGetCommissionRuleVersion', [20001]],
  ['post', collection, 'adminCreateCommissionRuleDraft', [20001, 20902]],
  ['get', validation, 'adminValidateCommissionRuleDraft', [20001, 20902]],
  ['post', trials, 'adminRunCommissionRuleTrial', [20001, 20902, 50001]],
  ['post', publish, 'adminPublishCommissionRuleVersion', [20001, 20902, 50001]],
  ['post', revoke, 'adminRevokeCommissionRuleVersion', [20001, 20902]],
  ['delete', version, 'adminDeleteCommissionRuleDraft', [20001, 20902]],
] as const;
const versionSchema = 'AdminCommissionRuleVersion';
const componentPrefix = '#/components/schemas/';
const versionRef = `${componentPrefix}${versionSchema}`;
const statuses = ['draft', 'published', 'revoked'];
const versionId = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6a01';
const timestamp = '2026-12-08T12:00:00+08:00';
const dateTime = { type: 'string', format: 'date-time' };
const problemCodes = [
  'missing_rule',
  'duplicate_rule',
  'unknown_platform',
  'missing_reserve',
  'duplicate_reserve',
  'ratio_out_of_range',
  'reserve_out_of_range',
  'activity_bonus_out_of_range',
  'total_ratio_exceeded',
  'indirect_disabled',
  'invalid_effective_from',
  'invalid_publish_at',
  'invalid_published_effective_from',
  'effective_before_publish',
  'effective_not_increasing',
];

function wording(value: string): string {
  return value.replaceAll('`', '').replace(/\s+/g, ' ').trim();
}

function keys(schema: Obj, expected: string[]): void {
  expect(Object.keys(at(schema, 'properties')).toSorted()).toEqual(expected.toSorted());
}

function arrayItem(doc: Obj, schema: Obj): Obj {
  expect(schema['type']).toBe('array');
  return resolve(doc, at(schema, 'items'));
}

function ratios(doc: Obj, rules: Obj, reserves: Obj): void {
  const rule = arrayItem(doc, rules);
  const reserve = arrayItem(doc, reserves);
  for (const name of ['r_own_bp', 'r_direct_bp', 'r_indirect_bp']) {
    expect(field(doc, rule, name), name).toMatchObject({
      type: 'integer',
      format: 'int32',
      minimum: 0,
      maximum: 8000,
    });
  }
  expect(field(doc, reserve, 'reserve_bp')).toMatchObject({
    type: 'integer',
    format: 'int32',
    minimum: 0,
    maximum: 10000,
  });
}

function note(doc: Obj, schema: Obj): void {
  accepts(doc, field(doc, schema, 'note'), [null, '分'.repeat(40)], ['分'.repeat(41), 1, false]);
}

function includesVersionHeader(doc: Obj, raw: Obj): boolean {
  if (raw['$ref'] === versionRef) return true;
  const schema = resolve(doc, raw);
  return list(schema['allOf'] ?? []).some((branch) => includesVersionHeader(doc, object(branch)));
}

it('[AC-CT-24zzw#1] 八个操作的路由和公共约定', () => {
  const doc = contract();
  const methods = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
  const registered = Object.entries(at(doc, 'paths')).flatMap(([path, raw]) => {
    if (path !== collection && !path.startsWith(`${collection}/`)) return [];
    const pathItem = resolve(doc, raw);
    return methods.filter((method) => Object.hasOwn(pathItem, method)).map((m) => `${m} ${path}`);
  });
  const expected = routes.map(([method, path]) => `${method} ${path}`);
  expect(registered.toSorted()).toEqual(expected.toSorted());

  for (const [method, path, operationId] of routes) {
    const operation = op(doc, path, method);
    expect(operation, operationId).toMatchObject({
      operationId,
      tags: expect.arrayContaining(['admin-commission-rules']),
      'x-auth': 'admin',
      security: [{ adminBearerAuth: [] }],
    });
    expect(operation, operationId).not.toHaveProperty('x-implementation', 'planned');
    expect(operation, operationId).not.toHaveProperty('x-step-up');
    const headers = params(doc, path, method)
      .filter((param) => param['in'] === 'header')
      .map((param) => String(param['name']).toLowerCase());
    expect(headers, operationId).not.toContain('x-step-up-token');
    if (method === 'post' || method === 'delete') {
      expect(headers, operationId).not.toContain('idempotency-key');
    }
    const responses = at(operation, 'responses');
    expect(responses, operationId).toHaveProperty('429');
    for (const [status, raw] of Object.entries(responses)) {
      const header = resolve(doc, at(resolve(doc, raw), 'headers', 'X-Trace-Id'));
      const schema = resolve(doc, at(header, 'schema'));
      expect(schema['type'], `${operationId} ${status}`).toBe('string');
    }
  }
});

it('[AC-CT-24zzw#2] 共用版本头、状态枚举和比例范围', () => {
  const doc = contract();
  const listData = data(doc, collection, 'get');
  expect(at(listData, 'properties', 'items', 'items')['$ref']).toBe(versionRef);

  const detailOperation = op(doc, version, 'get');
  const ok = resolve(doc, at(detailOperation, 'responses', '200'));
  const envelope = resolve(doc, at(ok, 'content', 'application/json', 'schema'));
  expect(includesVersionHeader(doc, at(envelope, 'properties', 'data'))).toBe(true);
  const detail = data(doc, version, 'get');
  const ruleArrays = propertiesIn(doc, detail, 'rules');
  const reserveArrays = propertiesIn(doc, detail, 'reserves');
  expect(ruleArrays).toHaveLength(1);
  expect(reserveArrays).toHaveLength(1);
  ratios(doc, object(ruleArrays[0]), object(reserveArrays[0]));

  const header = resolve(doc, at(doc, 'components', 'schemas', versionSchema));
  required(header, ['version_no']);
  expect(field(doc, header, 'version_no')).toMatchObject({ type: 'integer', minimum: 1 });
  note(doc, header);
  enumField(doc, header, 'status', statuses);
  const status = at(header, 'properties', 'status');
  const statusRef = status['$ref'];
  const binding =
    typeof statusRef === 'string' && statusRef.startsWith(componentPrefix)
      ? statusRef.slice(componentPrefix.length)
      : `${versionSchema}/properties/status`;
  expect(bindings()[binding]).toBe('commission_rule_status');
  const fundEnums = at(yaml('contracts/enums/fund.yaml'), 'enums');
  const statusCatalog = at(fundEnums, 'commission_rule_status', 'values');
  expect(Object.keys(statusCatalog).toSorted()).toEqual(statuses.toSorted());

  expect(field(doc, header, 'rule_version_id')['type']).toBe('string');
  required(header, ['effective_from']);
  accepts(doc, field(doc, header, 'effective_from'), [null, timestamp], [1, false, 'not-a-date']);
  expect(field(doc, header, 'created_at'), 'created_at').toMatchObject(dateTime);
  for (const name of ['indirect_enabled', 'in_effect']) {
    expect(field(doc, header, name), name).toMatchObject({ type: 'boolean' });
  }
  for (const name of ['base_version_id', 'drafter_id', 'publisher_id']) {
    accepts(doc, field(doc, header, name), [null, versionId], [1, false, {}]);
  }
  for (const name of ['published_at', 'revoked_at']) {
    accepts(doc, field(doc, header, name), [null, timestamp], [1, false, 'not-a-date']);
  }
  const drafter = String(field(doc, header, 'drafter_id')['description']);
  expect(drafter).toMatch(/null/i);
  expect(drafter).toMatch(/系统.{0,10}种子|system[- ]seed|seed(?:ed)?\s+version/i);
});

it('[AC-CT-24zzw#3] 起草的必填字段和六类保存异常', () => {
  const doc = contract();
  const schema = body(doc, collection);
  required(schema, ['effective_from', 'base_version_id', 'indirect_enabled', 'rules', 'reserves']);
  expect(list(schema['required'])).not.toContain('note');
  accepts(doc, field(doc, schema, 'effective_from'), [null, timestamp], [1, false, 'not-a-date']);
  ratios(doc, field(doc, schema, 'rules'), field(doc, schema, 'reserves'));
  note(doc, schema);
  // 缺整行规则和预留是校验问题，仍可保存草稿。
  const incomplete = {
    effective_from: timestamp,
    base_version_id: null,
    indirect_enabled: false,
    rules: [],
    reserves: [],
  };
  accepts(doc, schema, [incomplete, { ...incomplete, note: null }], []);
  const rule = {
    platform: 'taobao',
    level: 'L1',
    order_type: 'self',
    r_own_bp: 500,
    r_direct_bp: 200,
    r_indirect_bp: 0,
  };
  const reserve = { platform: 'taobao', reserve_bp: 100 };
  const draft = { ...incomplete, rules: [rule], reserves: [reserve] };
  accepts(
    doc,
    schema,
    [draft, { ...draft, effective_from: null }],
    [
      without(draft, 'effective_from'),
      { ...draft, rules: [{ ...rule, order_type: 'shared' }] },
      { ...draft, rules: [{ ...rule, level: 4 }] },
      { ...draft, rules: [without(rule, 'platform')] },
      { ...draft, reserves: [without(reserve, 'platform')] },
    ],
  );

  const desc = wording(description(doc, collection));
  expect(desc).toMatch(/20001/i);
  expect(desc).toContain('commission_rule_invalid');
  expect(desc).toMatch(/\bonly\b|仅|只/i);
  for (const diagnosis of [
    /unknown[ _-]+platform|未知平台/i,
    /duplicate[ _-]+rules?|重复规则|规则重复/i,
    /duplicate[ _-]+reserves?|重复预留|预留重复/i,
    /ratio[ _-]+out[ _-]+of[ _-]+range|(?:分佣)?比例越界|比例超[出过]|out-of-range (?:rule )?ratios?/i,
    /reserve[ _-]+out[ _-]+of[ _-]+range|预留(?:比例)?越界|预留(?:比例)?超[出过]|out-of-range reserves?/i,
    /invalid[ _-]+effective[ _-]+from|非法生效时间|生效时间非法|invalid effective (?:time|timestamp|date)/i,
  ]) {
    expect(desc).toMatch(diagnosis);
  }
  const saved = /(?:other|remaining).{0,80}(?:sav|stor|persist)|其余.{0,20}(保存|照存|落库)/i;
  expect(desc).toMatch(saved);
  expect(desc).toMatch(/validat|校验/i);
  const trialAndPublish =
    /(?:trial|试算).{0,100}(?:publish|发布)|(?:publish|发布).{0,100}(?:trial|试算)/i;
  expect(desc).toMatch(trialAndPublish);
  expect(desc).toMatch(/reject|block|拒|拦/i);
  expect(desc).not.toMatch(/不合规不落库/);
});

it('[AC-CT-24zzw#4] 校验用 200 返回是否有效和十五种结构化诊断码', () => {
  const doc = contract();
  const result = data(doc, validation, 'get');
  keys(result, ['valid', 'problems']);
  required(result, ['valid', 'problems']);
  expect(field(doc, result, 'valid')['type']).toBe('boolean');
  const problem = arrayItem(doc, field(doc, result, 'problems'));
  keys(problem, ['code', 'platform', 'level', 'order_type']);
  expect(list(problem['required'])).toEqual(['code']);
  enumField(doc, problem, 'code', problemCodes);
  for (const name of ['platform', 'level', 'order_type']) {
    expect(field(doc, problem, name)['type'], name).toBe('string');
  }
});

it('[AC-CT-24zzw#5] 试算报告按平台对比，零样本可发布', () => {
  const doc = contract();
  expect(op(doc, trials)).not.toHaveProperty('requestBody');
  const result = data(doc, trials);
  const resultKeys = [
    'trial_id',
    'sample_from',
    'sample_to',
    'sample_count',
    'expires_at',
    'report',
  ];
  keys(result, resultKeys);
  required(result, resultKeys);
  expect(field(doc, result, 'trial_id')['type']).toBe('string');
  const sampleCount = field(doc, result, 'sample_count');
  expect(sampleCount).toMatchObject({ type: 'integer', minimum: 0 });
  accepts(doc, sampleCount, [0, 1], [-1, 0.5, '0', null]);
  for (const name of ['sample_from', 'sample_to', 'expires_at']) {
    expect(field(doc, result, name), name).toMatchObject(dateTime);
  }

  const report = field(doc, result, 'report');
  keys(report, ['platforms']);
  required(report, ['platforms']);
  const platform = arrayItem(doc, field(doc, report, 'platforms'));
  keys(platform, ['platform', 'current', 'draft']);
  required(platform, ['platform', 'current', 'draft']);
  expect(field(doc, platform, 'platform')['type']).toBe('string');
  const zeroTotals = {
    reserve_bp: 0,
    reserve_fen: 0,
    own_fen: 0,
    direct_fen: 0,
    indirect_fen: 0,
    platform_retain_fen: 0,
  };
  const draft = field(doc, platform, 'draft');
  const current = field(doc, platform, 'current');
  const totalsKeys = Object.keys(zeroTotals);
  keys(draft, totalsKeys);
  required(draft, totalsKeys);
  for (const name of totalsKeys) {
    const amount = {
      type: 'integer',
      format: name.endsWith('_fen') ? 'int64' : 'int32',
    };
    expect(field(doc, draft, name), name).toMatchObject(amount);
    expect(propertiesIn(doc, current, name), name).toEqual([expect.objectContaining(amount)]);
  }
  const incompleteTotals = totalsKeys.map((name) => without(zeroTotals, name));
  const perPlatformCount = { ...zeroTotals, sample_count: 1 };
  accepts(doc, current, [null, zeroTotals], [...incompleteTotals, perPlatformCount]);
  accepts(doc, draft, [zeroTotals], [null, { ...zeroTotals, sample_hash: 'internal' }]);

  const desc = wording(description(doc, trials));
  const zeroSamples =
    /sample_count\s*(?:=|is|of|can be|可为|为)\s*0|(?:zero|no) samples?|零样本|无样本/i;
  expect(desc).toMatch(zeroSamples);
  expect(desc).toMatch(/report|报告/i);
  expect(desc).toMatch(
    /\b(?:can|may) (?:still )?(?:be )?publish|publish(?:ing)? (?:is )?(?:allowed|possible)|(?:仍可|也可|可据此|允许)发布/i,
  );
});

it('[AC-CT-24zzw#6] 发布只收 trial_id，撤销无请求体', () => {
  const doc = contract();
  const schema = body(doc, publish);
  keys(schema, ['trial_id']);
  expect(list(schema['required'])).toEqual(['trial_id']);
  expect(field(doc, schema, 'trial_id')['type']).toBe('string');
  const request = { trial_id: versionId };
  accepts(doc, schema, [request], [{}, { ...request, effective_from: timestamp }]);
  expect(op(doc, revoke)).not.toHaveProperty('requestBody');
  expect(params(doc, revoke).map((param) => param['name'])).not.toContain('reason');
});

it('[AC-CT-24zzw#7] 删除草稿的结果、留痕和冲突处理', () => {
  const doc = contract();
  expect(op(doc, version, 'delete')).not.toHaveProperty('requestBody');
  const result = data(doc, version, 'delete');
  keys(result, ['rule_version_id', 'deleted_at']);
  required(result, ['rule_version_id', 'deleted_at']);
  expect(field(doc, result, 'rule_version_id')['type']).toBe('string');
  expect(field(doc, result, 'deleted_at')).toMatchObject(dateTime);

  const desc = wording(description(doc, version, 'delete'));
  expect(desc).toMatch(/only.{0,45}draft|draft.{0,20}only|只.{0,12}草稿|仅.{0,12}草稿/i);
  expect(desc).toMatch(
    /soft[- ]delet|tombstone|retain.{0,35}(?:row|record)|留痕|软删|逻辑删|保留.{0,8}记录/i,
  );
  expect(desc).toMatch(/audit|审计/i);
  expect(desc).toMatch(
    /no longer|exclud|omit|hidden|filter|disappear|not returned|absent|不再|隐藏|剔除|过滤/i,
  );
  expect(desc).toMatch(/list|列表/i);
  expect(desc).toMatch(/detail|详情/i);
  expect(desc).toMatch(/published|已发布/i);
  expect(desc).toMatch(/revoked|已撤销/i);
  expect(desc).toMatch(/(?:not found|unknown|missing|non[- ]?existent|does not exist|不存在)/i);
  expect(desc).toMatch(/already deleted|previously deleted|已删/i);

  const examples = errorExamples(doc, version, 'delete');
  const conflict = examples.some((entry) => {
    if (entry['code'] !== 20902) return false;
    return object(entry['data'] ?? {})['resource'] === 'commission_rule_version';
  });
  const invalid = examples.some((entry) => {
    if (entry['code'] !== 20001) return false;
    const fields = object(entry['data'] ?? {})['fields'];
    return Array.isArray(fields) && fields.length === 1 && fields[0] === 'rule_version_id';
  });
  const conflictText = /20902.{0,100}resource\s*[:=]\s*commission_rule_version/i;
  const invalidText = /20001.{0,100}fields\s*[:=]\s*\[\s*["']?rule_version_id["']?\s*\]/i;
  expect(conflict || conflictText.test(desc), '20902 commission_rule_version').toBe(true);
  expect(invalid || invalidText.test(desc), '20001 fields=[rule_version_id]').toBe(true);
});

it('[AC-CT-24zzw#8] 列表详情与草稿管理的权限说明', () => {
  const doc = contract();
  for (const [method, path, operationId] of routes) {
    const desc = wording(description(doc, path, method));
    expect(desc, operationId).toContain('config.business');
    if (method === 'get' && path !== validation) {
      expect(desc, operationId).toContain('fund.view');
      expect(desc, operationId).toMatch(
        /config\.business.{0,50}(?:\bor\b|或|任一).{0,50}fund\.view|fund\.view.{0,50}(?:\bor\b|或|任一).{0,50}config\.business|(?:any of|either|任一).{0,50}config\.business.{0,50}fund\.view/i,
      );
      expect(desc, operationId).toMatch(/read[- ]only|只读/i);
      expect(desc, operationId).toMatch(
        /(?:see|view|includ|visible|read).{0,35}draft|draft.{0,35}(?:visible|readable|included)|可见草稿|可读草稿|含草稿/i,
      );
    } else {
      expect(desc, operationId).not.toContain('fund.view');
    }
  }
  // 任务分支基线的权限点数量。
  const permissions = at(yaml('contracts/enums/admin.yaml'), 'enums', 'admin_permission', 'values');
  expect(Object.keys(permissions)).toHaveLength(59);
  expect(permissions).toHaveProperty(['config.business']);
  expect(permissions).toHaveProperty(['fund.view']);
});

it('[AC-CT-24zzw#9] 错误码沿用现有码值并登记新取值', () => {
  const doc = contract();
  const catalog = list(yaml('contracts/error-codes.yaml')['codes']).map(object);
  const existingCodes = new Set(catalog.map((entry) => entry['code']));
  // 基线 111 个错误码，加上 B1-38 新增的 30149。
  expect(existingCodes.size).toBe(112);
  expect(catalog).toHaveLength(existingCodes.size);
  const validationError = catalog.find((entry) => entry['code'] === 20001);
  const badInput = at(validationError, 'data');
  expect(list(badInput['reason'])).toContain('commission_rule_invalid');
  const conflictError = catalog.find((entry) => entry['code'] === 20902);
  const conflict = at(conflictError, 'data');
  expect(list(conflict['resource'])).toEqual(
    expect.arrayContaining(['commission_rule_version', 'commission_rule_trial']),
  );
  expect(list(conflict['reason'])).toEqual(
    expect.arrayContaining([
      'base_version_changed',
      'already_effective',
      'trial_expired',
      'trial_sample_changed',
    ]),
  );

  const ruleErrorCodes: readonly unknown[] = [20001, 20902, 50001];
  for (const [method, path, id, specificCodes] of routes) {
    const declared = list(op(doc, path, method)['x-error-codes']);
    expect(declared, id).toEqual(expect.arrayContaining([10403, ...specificCodes]));
    const declaredRuleCodes = declared.filter((code) => ruleErrorCodes.includes(code));
    expect(declaredRuleCodes.toSorted(), id).toEqual([...specificCodes].toSorted());
    for (const code of declared) {
      expect(existingCodes.has(code), `${id} ${String(code)}`).toBe(true);
    }
  }
});

it('[AC-CT-24zzw#10] 列表分页、状态筛选和创建时间倒序', () => {
  const doc = contract();
  const operation = op(doc, collection, 'get');
  const declared = [
    ...list(at(doc, 'paths', collection)['parameters'] ?? []),
    ...list(operation['parameters'] ?? []),
  ];
  for (const name of ['AdminPage', 'AdminPageSize']) {
    expect(declared).toContainEqual({ $ref: `#/components/parameters/${name}` });
  }
  const query = params(doc, collection, 'get').filter((param) => param['in'] === 'query');
  expect(query.map((param) => param['name']).toSorted()).toEqual(['page', 'page_size', 'status']);
  const status = object(query.find((param) => param['name'] === 'status'));
  expect([undefined, false]).toContain(status['required']);
  const statusSchema = resolve(doc, at(status, 'schema'));
  expect(list(statusSchema['enum']).toSorted()).toEqual(statuses.toSorted());
  const pageSize = query.find((param) => param['name'] === 'page_size');
  expect(resolve(doc, at(pageSize, 'schema'))).toMatchObject({ type: 'integer', maximum: 200 });
  const result = data(doc, collection, 'get');
  keys(result, ['items', 'page', 'page_size', 'total']);
  required(result, ['items', 'page', 'page_size', 'total']);
  arrayItem(doc, field(doc, result, 'items'));
  for (const name of ['page', 'page_size', 'total']) {
    expect(field(doc, result, name), name).toMatchObject({ type: 'integer' });
  }
  expect(wording(description(doc, collection, 'get'))).toMatch(
    /created_at.{0,25}(?:desc|倒序|降序)|(?:descending|倒序|降序).{0,25}created_at/i,
  );
});

it('[AC-CT-24zzw#11] 规则行与预留行的必填维度和详情响应', () => {
  const doc = contract();
  const rule = resolve(doc, at(doc, 'components', 'schemas', 'AdminCommissionRule'));
  const reserve = resolve(doc, at(doc, 'components', 'schemas', 'AdminCommissionRuleReserve'));
  const detail = data(doc, version, 'get');
  const ruleArrays = propertiesIn(doc, detail, 'rules');
  const reserveArrays = propertiesIn(doc, detail, 'reserves');
  expect(ruleArrays).toHaveLength(1);
  expect(reserveArrays).toHaveLength(1);

  const platformRef = `${componentPrefix}PlatformCode`;
  for (const row of [rule, arrayItem(doc, object(ruleArrays[0]))]) {
    closed(row, ['platform', 'level', 'order_type', 'r_own_bp', 'r_direct_bp', 'r_indirect_bp']);
    expect(at(row, 'properties', 'platform')['$ref']).toBe(platformRef);
    enumField(doc, row, 'level', ['L1', 'L2', 'L3']);
    enumField(doc, row, 'order_type', ['self', 'share']);
  }
  for (const row of [reserve, arrayItem(doc, object(reserveArrays[0]))]) {
    closed(row, ['platform', 'reserve_bp']);
    expect(at(row, 'properties', 'platform')['$ref']).toBe(platformRef);
  }
});
