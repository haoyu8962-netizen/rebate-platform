import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';

type Obj = Record<string, unknown>;
const root = new URL('../../../../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');

function obj(value: unknown): Obj {
  return value !== null && typeof value === 'object' ? (value as Obj) : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const api = obj(parseYamlLite(read('contracts/openapi.yaml')));
const schemas = obj(obj(api.components).schemas);
const enums = obj(obj(parseYamlLite(read('contracts/enums/ops.yaml'))).enums);
const codes = list(obj(parseYamlLite(read('contracts/error-codes.yaml'))).codes).map(obj);
const texts = obj(obj(JSON.parse(read('contracts/texts.default.json'))).texts);

const campaigns = '/v1/campaigns';
const reminders = '/v1/me/campaign-reminders';
const admin = '/admin/v1/campaigns';
const routes = {
  getCampaignCalendar: ['get', campaigns + '/calendar', 'none'],
  listCampaigns: ['get', campaigns, 'none'],
  openCampaign: ['post', campaigns + '/{campaign_id}/open', 'login'],
  listCampaignReminders: ['get', reminders, 'login'],
  setCampaignReminder: ['put', reminders + '/{campaign_id}', 'login'],
  removeCampaignReminder: ['delete', reminders + '/{campaign_id}', 'login'],
  adminListCampaigns: ['get', admin, 'admin'],
  adminCreateCampaign: ['post', admin, 'admin'],
  adminUpdateCampaign: ['patch', admin + '/{campaign_id}', 'admin'],
} as const;

function operation(id: keyof typeof routes) {
  const [method, path] = routes[id];
  const item = obj(obj(api.paths)[path]);
  expect(item, path).toHaveProperty(method);
  return obj(item[method]);
}

function schema(name: string) {
  expect(schemas).toHaveProperty(name);
  return obj(schemas[name]);
}

function resolve(value: unknown): Obj {
  const node = obj(value);
  const prefix = '#/components/schemas/';
  return typeof node.$ref === 'string' && node.$ref.startsWith(prefix)
    ? schema(node.$ref.slice(prefix.length))
    : node;
}

function request(id: keyof typeof routes) {
  const media = obj(obj(operation(id).requestBody).content);
  return resolve(obj(media['application/json']).schema);
}

function success(id: keyof typeof routes) {
  const response = obj(obj(operation(id).responses)['200']);
  const media = obj(obj(response.content)['application/json']);
  const envelope = resolve(media.schema);
  expect(envelope.properties).toHaveProperty('data');
  return resolve(obj(envelope.properties).data);
}

function error(code: number) {
  const entry = codes.find((item) => item.code === code);
  expect(entry, String(code)).toBeDefined();
  return obj(entry);
}

// 错实现：漏操作、方法或鉴权错配、生成的客户端仍缺少活动操作。
it('[AC-B1-38a#1] 九个活动操作的方法、路径、标识和鉴权一致', () => {
  const generated = read('packages/contracts-ts/src/openapi.gen.ts');
  for (const [id, [method, path, auth]] of Object.entries(routes)) {
    const item = obj(obj(api.paths)[path]);
    expect(item, path).toHaveProperty(method);
    expect(item[method]).toMatchObject({ operationId: id, 'x-auth': auth });
    expect(generated).toContain(`operations["${id}"]`);
  }
});

// 错实现：公开查询要求登录、提醒误开签名或幂等、进会场漏签名头。
it('[AC-B1-38a#2] 公开查询免认证，只有进会场同时要求签名与幂等', () => {
  for (const id of Object.keys(routes) as (keyof typeof routes)[]) {
    const op = operation(id);
    for (const key of ['x-signed', 'x-idempotent']) {
      if (routes[id][2] === 'admin') {
        expect([undefined, false], id).toContain(op[key]);
      } else {
        expect(op[key], id).toBe(id === 'openCampaign');
      }
    }
    if (routes[id][2] === 'none') expect(op.security).toEqual([]);
  }
  const refs = list(operation('openCampaign').parameters).map((value) => obj(value).$ref);
  for (const key of ['DeviceId', 'Timestamp', 'Nonce', 'Sign', 'IdempotencyKey']) {
    expect(refs).toContain('#/components/parameters/' + key);
  }
});

// 错实现：取消提醒绕过版本门槛，进会场漏授权失败，后台漏冲突或资源不存在。
it('[AC-B1-38a#3] 用户写操作有版本门槛，各操作声明相应错误码', () => {
  for (const id of ['openCampaign', 'setCampaignReminder', 'removeCampaignReminder'] as const) {
    const op = operation(id);
    expect(op['x-min-version-gate']).toBe(true);
    expect(Array.isArray(op['x-error-codes'])).toBe(true);
    expect(op['x-error-codes']).toContain(10405);
  }
  expect(operation('openCampaign')['x-error-codes']).toEqual(
    expect.arrayContaining([10001, 30101, 30102, 30111, 30149, 30153, 30701, 50301, 50303]),
  );
  expect(operation('setCampaignReminder')['x-error-codes']).toEqual(
    expect.arrayContaining([30149, 30701]),
  );
  expect(operation('adminCreateCampaign')['x-error-codes']).toEqual(
    expect.arrayContaining([20001, 20902]),
  );
  expect(operation('adminUpdateCampaign')['x-error-codes']).toEqual(
    expect.arrayContaining([20001, 30701]),
  );
});

// 错实现：接受客户端指定身份或地址、强制传 installed、成功结果夹带额外字段。
it('[AC-B1-38a#4] 进会场只收可选 installed，结果只有必填 jump', () => {
  const body = schema('CampaignOpenRequest');
  expect(request('openCampaign')).toEqual(body);
  expect(body.additionalProperties).toBe(false);
  expect(Object.keys(obj(body.properties))).toEqual(['installed']);
  expect(body.required ?? []).toEqual([]);
  const result = schema('CampaignOpenResult');
  expect(Object.keys(obj(result.properties))).toEqual(['jump']);
  expect(success('openCampaign')).toEqual(result);
  expect(result.additionalProperties).toBe(false);
  expect(result.required).toEqual(['jump']);
  expect(obj(result.properties).jump).toMatchObject({ $ref: '#/components/schemas/JumpPlan' });
});

// 错实现：后台详情、列表嵌套对象或提醒数组暴露上游地址、来源标识或佣金。
it('[AC-B1-38a#5] 活动结构在跳转方案之外不泄露上游标识、地址和返利金额', () => {
  for (const name of ['Campaign', 'CampaignList', 'CampaignReminderItem', 'AdminCampaign']) {
    schema(name);
  }
  const seen = new Set<Obj>();
  function inspect(value: unknown) {
    if (obj(value).$ref === '#/components/schemas/JumpPlan') return;
    const node = resolve(value);
    if (seen.has(node)) return;
    seen.add(node);
    for (const [key, child] of Object.entries(obj(node.properties))) {
      if (key !== 'cover_url') {
        expect(key).not.toMatch(/rebate|commission|_fen|(?:^|_)(?:url|uri|ref)$|^venue_id$/i);
      }
      inspect(child);
    }
    for (const key of ['items', 'additionalProperties']) {
      if (typeof node[key] === 'object' && node[key] !== null) inspect(node[key]);
    }
    for (const key of ['allOf', 'oneOf', 'anyOf']) list(node[key]).forEach(inspect);
  }
  for (const [name, node] of Object.entries(schemas)) {
    if (/^(Admin)?Campaign/.test(name)) inspect(node);
  }
});

// 错实现：漏公开展示字段、后台创建允许缺少主标识、修改请求缺少显隐开关或允许写入上游地址。
it('[AC-B1-38a#6] 活动与后台写入结构封闭且关键字段必填', () => {
  const campaign = schema('Campaign');
  const create = request('adminCreateCampaign');
  const update = request('adminUpdateCampaign');
  const common = ['campaign_id', 'platform', 'title', 'start_at', 'end_at'];
  const display = ['summary', 'rules', 'cover_url', 'phase', 'openable'];
  for (const node of [campaign, create, update]) {
    expect(node.additionalProperties).toBe(false);
  }
  for (const node of [campaign, create]) {
    const fields = node === campaign ? [...common, ...display] : common;
    expect(node.required).toEqual(expect.arrayContaining(fields));
    expect(Object.keys(obj(node.properties))).toEqual(expect.arrayContaining(fields));
  }
  const properties = obj(update.properties);
  expect(properties).toHaveProperty('hidden');
  expect(resolve(properties.hidden).type).toBe('boolean');
  for (const key of ['target_ref', 'venue_url', 'source_ref', 'url']) {
    expect(create.properties).not.toHaveProperty(key);
    expect(properties).not.toHaveProperty(key);
  }
});

// BR-WATCH-22 规定提醒上限为 100 条；42 天是接口约定的工程默认值（六周月历），不是业务规则。
it('[AC-B1-38a#7] 提醒列表上限为一百条，日历上限为四十二天', () => {
  const reminderList = success('listCampaignReminders');
  const calendar = success('getCampaignCalendar');
  expect(resolve(obj(reminderList.properties).items).maxItems).toBe(100);
  expect(resolve(obj(calendar.properties).days).maxItems).toBe(42);
});

// 错实现：枚举两处漂移、隐藏原因多出未批准值、漏站内信模板。
it('[AC-B1-38a#8] 活动枚举与接口一致并登记开场通知模板', () => {
  const expected = {
    campaign_phase: ['upcoming', 'ongoing', 'ended'],
    campaign_source: ['api', 'manual'],
    campaign_hidden_reason: ['text_blocked', 'admin'],
  };
  for (const [key, values] of Object.entries(expected)) {
    expect(enums).toHaveProperty(key);
    const name = key.replace(/(?:^|_)[a-z]/g, (part) => part.slice(-1).toUpperCase());
    expect(Object.keys(obj(obj(enums[key]).values)).sort()).toEqual(values.sort());
    expect([...list(schema(name).enum)].sort()).toEqual(values);
  }
  expect(obj(enums.notify_template_code).values).toHaveProperty('CAMPAIGN_STARTING');
});

// 错实现：业务拒绝可重试、混入其他原因或引导无返利购买。
it('[AC-B1-38a#9] 活动拒绝码为不可重试的 422 且只含七种原因', () => {
  const entry = error(30149);
  expect(entry).toMatchObject({ http: 422, retry_kind: 'never' });
  expect([...list(obj(entry.data).reason)].sort()).toEqual([
    'already_started',
    'ended',
    'not_convertible',
    'not_started',
    'open_disabled',
    'remind_disabled',
    'reminder_limit',
  ]);
  expect(typeof entry.action).toBe('string');
  const action = String(entry.action);
  expect(action).toMatch(/只提示|仅提示/);
  expect(action).toContain('不外跳');
  const remaining = action.replace(
    /不(?:给|提供|展示|显示)[^\p{P}\r\n但而]*?「?(?:无返利购买|仍去购买(?:（无返利）)?|继续购买)」?/gu,
    '',
  );
  expect(remaining).not.toMatch(/无返利购买|仍去购买|继续购买/);
});

// 错实现：创建活动发生冲突时只能使用其他业务资源名。
it('[AC-B1-38a#10] 状态冲突码允许活动资源', () => {
  const resource = obj(error(20902).data).resource;
  expect(Array.isArray(resource)).toBe(true);
  expect(resource).toContain('campaign');
});

// 错实现：只为进店定义例外，活动转链失败仍给购买兜底。
it('[AC-B1-38a#11] 活动转链失败只提示、不外跳且不给无返利购买入口', () => {
  const action = String(error(50303).action);
  const path = 'POST ' + routes.openCampaign[1];
  expect(action).toContain(path);
  const exception = action.slice(action.indexOf(path) + path.length);
  expect(exception).toMatch(/只提示|仅提示/);
  expect(exception).toContain('不外跳');
  expect(exception).toMatch(/不(?:给|提供|展示|显示)[^。；]*无返利/);
});

// 错实现：仅登记通用错误、分文案为空或通知承诺固定金额和返利。
it('[AC-B1-38a#12] 活动错误与开场站内信文案齐全且不承诺收益', () => {
  for (const key of [
    'error.30149',
    'error.30149.not_started',
    'error.30149.ended',
    'error.30149.remind_disabled',
    'error.30149.reminder_limit',
    'error.30149.already_started',
    'inbox.title.CAMPAIGN_STARTING',
  ]) {
    expect(Object.keys(texts)).toContain(key);
    expect(typeof texts[key], key).toBe('string');
    expect(texts[key], key).toMatch(/\S/);
    expect(texts[key], key).not.toMatch(/[¥￥]|\d+(?:\.\d+)?\s*[元角分%％]|金额|_fen/);
    expect(texts[key], key).not.toMatch(/必返|保证返|返利到账|可得返利|一定返|下单即返|必得返利/);
  }
});
