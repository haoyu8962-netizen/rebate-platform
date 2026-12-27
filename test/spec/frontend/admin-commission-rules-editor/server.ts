import { expect } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  LIST,
  NOW,
  TRACE,
  V4_RULES,
  createServer,
  detailPath,
  v1,
  v2,
  v3,
  v4,
  v5,
  version,
  type Server,
  type Version,
} from '../admin-commission-rules/fixtures.ts';
import { expectNoStepUp } from '../admin-commission-rules/helpers.ts';

export type Detail = Schema<'AdminCommissionRuleVersionDetail'>;
export type Draft = Schema<'AdminCommissionRuleDraftRequest'>;
export type Problem = Schema<'AdminCommissionRuleProblem'>;
export const latest = { ...v3, indirect_enabled: true };
export const D1 = { ...v4, rule_version_id: 'D1' };
export const D2 = { ...D1, rule_version_id: 'D2', version_no: 6 };
export const scheduled = '2026-12-20T00:00:00+08:00';

export function detail(item: Version): Detail {
  // 故意不按请求顺序回传，索引必须按实际发出的行计算。
  return {
    ...item,
    reserves: [
      { platform: 'pdd', reserve_bp: 200 },
      { platform: 'taobao', reserve_bp: 1000 },
      { platform: 'jd', reserve_bp: 0 },
    ],
    rules: V4_RULES.map(({ platform, level, order_type }) => ({
      platform,
      level,
      order_type,
      r_own_bp: 5000,
      r_direct_bp: 1000,
      r_indirect_bp: item.indirect_enabled ? 500 : 0,
    })).reverse(),
  };
}

function ok<T>(data: T) {
  return { code: 0 as const, msg: '', trace_id: TRACE, data };
}

function reply(item: Detail) {
  const body: Schema<'AdminCommissionRuleVersionDetailResponse'> = ok(item);
  return Response.json(body);
}

export function validation(problems: Problem[] = []) {
  const body: Schema<'AdminCommissionRuleValidationResponse'> = ok({
    valid: problems.length === 0,
    problems,
  });
  return Response.json(body);
}

export function validationPath(item = D1) {
  return detailPath(item) + '/validation';
}

export function editorServer(draft?: Detail, base = detail(latest), extra: Version[] = []): Server {
  const items = [detail(v1), detail(v2), base, ...(draft ? [draft] : [])];
  const headers = items.map(({ rules, reserves, ...header }) => {
    void rules;
    void reserves;
    return header;
  });
  // v5 有发布时间，生效时间也晚于 v3，但已经撤销，不能拿来作基准。
  const server = createServer([...headers, v5, ...extra]);
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const response = await server.fetch(req);
    if (req.method !== 'GET' || !response.ok) return response;
    const path = new URL(req.url).pathname;
    const item = items.find((row) => detailPath(row) === path);
    return item ? reply(item) : response;
  };
  return { ...server, fetch };
}

export function payload(server: Server): Draft {
  const writes = server.writes().filter(({ method }) => method === 'POST');
  expect(writes.map(({ path }) => path)).toEqual([LIST]);
  expect(writes[0]!.body).not.toBeNull();
  return JSON.parse(writes[0]!.body!) as Draft;
}

export function expectPlainWrites(server: Server) {
  expect(server.writes().length).toBeGreaterThan(0);
  for (const { headers } of server.writes()) {
    expect(headers.has('Idempotency-Key')).toBe(false);
    expect(headers.has('X-Step-Up-Token')).toBe(false);
  }
  expectNoStepUp();
}

export function acceptSave(
  server: Server,
  target = D1,
  options: { gate?: Promise<void>; problems?: Problem[] } = {},
) {
  server.once('POST', LIST, async () => {
    const request = server.writes().find(({ path }) => path === LIST)!;
    await options.gate;
    const { rules, reserves, note, ...params } = JSON.parse(request.body!) as Draft;
    const saved = { ...target, ...params, created_at: NOW, note: note ?? null };
    server.put(saved);
    const item = { ...saved, rules, reserves };
    server.once('GET', detailPath(saved), () => reply(item));
    return reply(item);
  });
  server.once('GET', validationPath(target), () => validation(options.problems));
}

export function moreDrafts() {
  return Array.from({ length: 20 }, (_, index) => ({
    ...D1,
    version_no: 10 + index,
    rule_version_id: version(10 + index).rule_version_id,
    created_at: '2026-03-15T10:20:' + String(10 + index) + '+08:00',
  }));
}
