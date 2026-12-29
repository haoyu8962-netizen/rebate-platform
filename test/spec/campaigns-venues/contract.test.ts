import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parseYamlLite } from '../../../tools/lib/yaml-lite.ts';

type Obj = Record<string, unknown>;
function obj(value: unknown): Obj {
  return value !== null && typeof value === 'object' ? (value as Obj) : {};
}
const file = new URL('../../../contracts/openapi.yaml', import.meta.url);
const api = obj(parseYamlLite(readFileSync(file, 'utf8')));
const schemas = obj(obj(api.components).schemas);
const get = obj(obj(obj(api.paths)['/v1/campaigns/venues']).get);

function resolve(value: unknown) {
  const node = obj(value);
  return typeof node.$ref === 'string'
    ? obj(schemas[node.$ref.replace('#/components/schemas/', '')])
    : node;
}

// 路径、鉴权或签名配置错误，或接口仍标记为待实现。
it('[AC-B1-38b#16] 长期会场契约允许匿名读取且无需签名或幂等键', () => {
  expect(get).toMatchObject({
    operationId: 'listCampaignVenues',
    'x-auth': 'none',
    'x-signed': false,
    'x-idempotent': false,
    security: [],
  });
  expect(get).not.toHaveProperty('x-implementation');
});

// 响应复用普通活动类型，或在字段和说明中泄漏频道编号。
it('[AC-B1-38b#17] 成功响应为会场数组，每项封闭且恰有三个必填字段', () => {
  const venue = obj(schemas.CampaignVenue);
  expect(venue).toMatchObject({ type: 'object', additionalProperties: false });
  const fields = ['campaign_id', 'platform', 'title'];
  expect(Object.keys(obj(venue.properties)).sort()).toEqual(fields);
  expect(Array.isArray(venue.required) && [...venue.required].sort()).toEqual(fields);
  const media = obj(obj(obj(get.responses)['200']).content);
  const envelope = resolve(obj(media['application/json']).schema);
  const data = resolve(obj(envelope.properties).data);
  expect(Object.keys(obj(data.properties))).toEqual(['items']);
  expect(data.required).toContain('items');
  expect(obj(data.properties).items).toMatchObject({
    type: 'array',
    items: { $ref: '#/components/schemas/CampaignVenue' },
  });
  const internal = /rp:|channel_type|频道号|(?<![\w-])(16|39|42|46|56|58|59)\b/;
  for (const node of [get, data, venue, ...Object.values(obj(venue.properties)).map(obj)])
    expect(String(node.description)).not.toMatch(internal);
});
