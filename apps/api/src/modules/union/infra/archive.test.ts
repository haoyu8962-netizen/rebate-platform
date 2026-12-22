import type { DB } from '@couli/db';
import {
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
  type QueryResult,
} from 'kysely';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import { UnionError } from '../domain/types.ts';
import {
  ARCHIVE_BODY_FAILED,
  ARCHIVE_BODY_LOOKUP_FAILED,
  ARCHIVE_WAIT_MS,
  ArchiveBodyLookupError,
  createArchivingTransport,
  isSensitiveParameter,
  requestSummary,
  responseErrorCode,
  withArchivesAfter,
} from './archive.ts';
import type { UnionTransportRequest } from './replay.ts';

/** 取号与插入可分别失败的假库；statements 按发出次序记。 */
function reservingDb(options: { reserve?: unknown; insert?: 'fails' } = {}) {
  const failing = options.reserve === undefined;
  return fakeDb(false, undefined, (query) => {
    if (/nextval/.test(query.sql)) {
      if (failing) throw new RangeError('fake reservation refused');
      return [{ id: options.reserve }];
    }
    if (options.insert === 'fails') throw new EvalError('fake insert refused');
    return [{ id: 99n }];
  });
}

function fakeDb(
  fail = false,
  id?: bigint,
  answer?: (query: CompiledQuery) => unknown[] | Promise<unknown[]>,
) {
  const statements: CompiledQuery[] = [];
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createDriver: () => ({
        init: async () => undefined,
        acquireConnection: async () => ({
          async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
            statements.push(query);
            if (fail) throw new RangeError('fake insert refused');
            if (answer !== undefined) {
              return { rows: (await answer(query)) as R[], numAffectedRows: 1n };
            }
            return { rows: (id === undefined ? [] : [{ id }]) as R[], numAffectedRows: 1n };
          },
          async *streamQuery() {
            throw new Error('not streamed');
          },
        }),
        releaseConnection: async () => undefined,
        destroy: async () => undefined,
        beginTransaction: async () => undefined,
        commitTransaction: async () => undefined,
        rollbackTransaction: async () => undefined,
      }),
    },
  });
  return { db, statements };
}

const base: UnionTransportRequest = {
  platform: 'pdd',
  method: 'POST',
  url: 'https://unit.invalid/api?sign=x1&type=q',
  headers: { 'content-type': 'application/json', authorization: 'hdr-x' },
  body: '{"client_id":"c1","p_id":"p1","nested":{"access_token":"t1","keep":1}}',
  archive: { appId: 'unit-app', kind: 'query' },
};

it('[AC-B1-04p-UNIT#1] 敏感键判定覆盖大小写、下划线、连字符与 secret/token 后缀', () => {
  for (const name of ['appKey', 'CLIENT-ID', 'Session_Key', 'x_secret', 'myToken', 'SIGN']) {
    expect(isSensitiveParameter(name)).toBe(true);
  }
  for (const name of ['type', 'p_id', 'goods_sign', 'custom_parameters', 'order_sn']) {
    expect(isSensitiveParameter(name)).toBe(false);
  }
});

it('[AC-B1-04m-UNIT#1] 大淘客 signRan 各种写法都算敏感键，nonce / timer / version 不算', () => {
  for (const name of ['signRan', 'sign_ran', 'SIGN-RAN']) {
    expect(isSensitiveParameter(name)).toBe(true);
  }
  for (const name of ['nonce', 'timer', 'version']) {
    expect(isSensitiveParameter(name)).toBe(false);
  }
});

it('[AC-B1-04p-UNIT#2] 摘要去掉查询串与敏感键（含嵌套），不含请求头', () => {
  expect(requestSummary(base)).toEqual({
    method: 'POST',
    url: 'https://unit.invalid/api',
    params: { type: 'q', p_id: 'p1', nested: { keep: 1 } },
  });
  expect(requestSummary({ ...base, body: 'not json' })).toEqual({
    method: 'POST',
    url: 'https://unit.invalid/api',
    body_bytes: 8,
  });
});

it('[AC-B1-04p-UNIT#3] 错误码：非 2xx、错误信封、其余为 null', () => {
  const reply = (status: number, body: string) => ({ status, headers: {}, body });
  expect(responseErrorCode(reply(500, ''))).toBe('http_500');
  expect(responseErrorCode(reply(200, '{"error_response":{"error_code":7}}'))).toBe('7');
  expect(responseErrorCode(reply(200, '{"ok":1}'))).toBeNull();
  expect(responseErrorCode(reply(200, 'x'))).toBeNull();
});

it('[AC-B1-04zzzze-UNIT#1] 错误码：大淘客 data 内转发的淘宝 error_response 也记码，顶层优先', () => {
  const reply = (status: number, body: string) => ({ status, headers: {}, body });
  const nested = '{"code":0,"data":{"error_response":{"code":11,"sub_code":"isv.unit"}}}';
  expect(responseErrorCode(reply(200, nested))).toBe('11');
  expect(
    responseErrorCode(reply(200, '{"data":{"error_response":{"error_code":5,"code":8}}}')),
  ).toBe('5');
  expect(
    responseErrorCode(
      reply(200, '{"error_response":{"code":7},"data":{"error_response":{"code":11}}}'),
    ),
  ).toBe('7');
  expect(
    responseErrorCode(reply(200, '{"error_response":null,"data":{"error_response":{"code":12}}}')),
  ).toBe('12');
  expect(responseErrorCode(reply(200, '{"code":0,"data":{"list":[]}}'))).toBeNull();
  expect(
    responseErrorCode(reply(200, '{"code":0,"data":{"error_response":[{"code":11}]}}')),
  ).toBeNull();
  expect(responseErrorCode(reply(502, nested))).toBe('http_502');
});

it('[AC-B1-04p-UNIT#4] 成功调用插入一行后返回原响应，延迟取 Clock 差', async () => {
  const { db, statements } = fakeDb();
  const clock = new FixedClock('2026-10-15T00:00:00.000Z');
  const logger = { warn: vi.fn(), error: vi.fn() };
  const reply = { status: 200, headers: {}, body: 'raw' };
  const wrapped = createArchivingTransport(
    async () => {
      clock.advanceMs(5);
      return reply;
    },
    { db, clock, logger },
  );
  expect(await wrapped(base)).toBe(reply);
  expect(statements).toHaveLength(1);
  expect(statements[0]!.sql).toMatch(/^insert into "app"\."union_raw_payloads"/);
  const parameters = statements[0]!.parameters;
  expect(parameters).toContain('unit-app');
  expect(parameters).toContain(5);
  const payload = parameters.find((value) => Buffer.isBuffer(value)) as Buffer;
  expect(gunzipSync(payload).toString()).toBe('raw');
  expect(JSON.stringify(parameters)).not.toMatch(/hdr-x|"c1"|t1|x1/);
  expect(logger.warn).not.toHaveBeenCalled();
  expect(logger.error).not.toHaveBeenCalled();
});

it('[AC-B1-04p-UNIT#5] 插入失败时原错误照抛并记 error；无上下文只 warn 不插入', async () => {
  const { db, statements } = fakeDb(true);
  const clock = new FixedClock('2026-10-15T00:00:00.000Z');
  const logger = { warn: vi.fn(), error: vi.fn() };
  const failure = new UnionError('upstream_unavailable', 'unit failure', 'pdd');
  const wrapped = createArchivingTransport(
    async () => {
      throw failure;
    },
    { db, clock, logger },
  );
  await expect(wrapped(base)).rejects.toBe(failure);
  expect(logger.error).toHaveBeenCalledWith(
    {
      event: 'union.raw_payload.archive_failed',
      platform: 'pdd',
      kind: 'query',
      error_name: 'RangeError',
    },
    expect.any(String),
  );
  const { archive: omitted, ...plain } = base;
  void omitted;
  await expect(wrapped(plain)).rejects.toBe(failure);
  expect(statements).toHaveLength(1);
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(logger.warn.mock.calls[0]?.[0]).toMatchObject({ event: 'union.raw_payload.no_context' });
});

it('[AC-B1-08e-UNIT#1] 插入成功时以不可枚举属性回传行 id，响应引用与可枚举内容不变', async () => {
  const { db, statements } = fakeDb(false, 9007199254740993n);
  const clock = new FixedClock('2026-10-15T00:00:00.000Z');
  const logger = { warn: vi.fn(), error: vi.fn() };
  const reply = { status: 200, headers: {}, body: 'raw' };
  const wrapped = createArchivingTransport(async () => reply, { db, clock, logger });
  const result = await wrapped(base);
  expect(result).toBe(reply);
  expect(result.raw_payload_id).toBe('9007199254740993');
  expect(Object.keys(result)).toEqual(['status', 'headers', 'body']);
  expect(result).toEqual({ status: 200, headers: {}, body: 'raw' });
  expect(statements[0]!.sql).toMatch(/returning "id"$/);
});

it('[AC-B1-08e-UNIT#2] 插入失败或无上下文时不挂 raw_payload_id', async () => {
  const clock = new FixedClock('2026-10-15T00:00:00.000Z');
  const logger = { warn: vi.fn(), error: vi.fn() };
  const failing = createArchivingTransport(
    async () => ({ status: 200, headers: {}, body: 'raw' }),
    { db: fakeDb(true).db, clock, logger },
  );
  expect(await failing(base)).not.toHaveProperty('raw_payload_id');
  const { archive: omitted, ...plain } = base;
  void omitted;
  const wrapped = createArchivingTransport(
    async () => ({ status: 200, headers: {}, body: 'raw' }),
    { db: fakeDb(false, 7n).db, clock, logger },
  );
  expect(await wrapped(plain)).not.toHaveProperty('raw_payload_id');
});

/** Column → bound value of the single-row insert. */
function inserted(statement: CompiledQuery): Record<string, unknown> {
  const match = /\(([^)]*)\) values \(([^)]*)\)/.exec(statement.sql);
  expect(match).not.toBeNull();
  const names = match![1]!.split(',').map((name) => name.trim().replace(/"/g, ''));
  const slots = match![2]!.split(',').map((slot) => Number(slot.trim().slice(1)) - 1);
  return Object.fromEntries(names.map((name, i) => [name, statement.parameters[slots[i]!]]));
}

function sha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

it('[AC-B1-04zzc-UNIT#1] 带 archiveBody：存改写后的正文（content_hash 是存下的 gzip 的 sha256），error_code 不加标记，调用方拿到原响应', async () => {
  const { db, statements } = fakeDb(false, 11n);
  const clock = new FixedClock('2026-10-15T00:00:00.000Z');
  const logger = { warn: vi.fn(), error: vi.fn() };
  const reply = { status: 200, headers: {}, body: 'raw-with-foreign' };
  const rewrite = vi.fn((body: string) => body.replace('-with-foreign', ''));
  const wrapped = createArchivingTransport(async () => reply, { db, clock, logger });
  const result = await wrapped({ ...base, archiveBody: rewrite });
  expect(result).toBe(reply);
  expect(result.body).toBe('raw-with-foreign');
  expect(result.raw_payload_id).toBe('11');
  expect(rewrite).toHaveBeenCalledExactlyOnceWith('raw-with-foreign');
  const row = inserted(statements[0]!);
  const payload = row['payload'] as Buffer;
  expect(gunzipSync(payload).toString()).toBe('raw');
  expect(row['content_hash']).toBe(sha256(payload));
  expect(row['error_code']).toBeNull();
  expect(logger.error).not.toHaveBeenCalled();
});

it('[AC-B1-04zzc-UNIT#2] 改写抛错：照样插入一行，payload 是空串的 gzip、error_code 有值（非 2xx 保留 http_<status>），error 日志不带正文，调用结果不变', async () => {
  const clock = new FixedClock('2026-10-15T00:00:00.000Z');
  for (const [status, code] of [
    [200, ARCHIVE_BODY_FAILED],
    [502, 'http_502'],
  ] as const) {
    const { db, statements } = fakeDb(false, 12n);
    const logger = { warn: vi.fn(), error: vi.fn() };
    const reply = { status, headers: {}, body: 'secret-order-2900000000000001050' };
    const wrapped = createArchivingTransport(async () => reply, { db, clock, logger });
    const result = await wrapped({
      ...base,
      archiveBody: () => {
        throw new SyntaxError('synthetic rewrite failure 2900000000000001050');
      },
    });
    expect(result).toBe(reply);
    expect(result.raw_payload_id).toBe('12');
    expect(statements).toHaveLength(1);
    const row = inserted(statements[0]!);
    const payload = row['payload'] as Buffer;
    expect(gunzipSync(payload).toString()).toBe('');
    expect(row['content_hash']).toBe(sha256(payload));
    expect(row['error_code']).toBe(code);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      {
        event: 'union.raw_payload.archive_body_failed',
        platform: 'pdd',
        kind: 'query',
        error_name: 'SyntaxError',
      },
      expect.any(String),
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('2900000000000001050');
  }
});

it('[AC-B1-04zzc-UNIT#3] 不带 archiveBody：存收到的原文，行为与之前相同；inner 抛错时不调用改写', async () => {
  const { db, statements } = fakeDb();
  const clock = new FixedClock('2026-10-15T00:00:00.000Z');
  const logger = { warn: vi.fn(), error: vi.fn() };
  const wrapped = createArchivingTransport(
    async () => ({ status: 200, headers: {}, body: 'raw-as-received' }),
    { db, clock, logger },
  );
  await wrapped(base);
  const row = inserted(statements[0]!);
  expect(gunzipSync(row['payload'] as Buffer).toString()).toBe('raw-as-received');
  expect(row['error_code']).toBeNull();

  const failure = new UnionError('upstream_unavailable', 'unit failure', 'pdd');
  const rewrite = vi.fn((body: string) => body);
  const failing = createArchivingTransport(
    async () => {
      throw failure;
    },
    { db, clock, logger },
  );
  await expect(failing({ ...base, archiveBody: rewrite })).rejects.toBe(failure);
  expect(rewrite).not.toHaveBeenCalled();
  const second = inserted(statements[1]!);
  expect(gunzipSync(second['payload'] as Buffer).toString()).toBe('');
  expect(second['error_code']).toBe('upstream_unavailable');
  expect(logger.error).not.toHaveBeenCalled();
});

it('[AC-B1-04zzu-UNIT#1] archiveBody 返回 Promise：存它给出的正文；以 ArchiveBodyLookupError 失败时照样插入、存收到的原文、error_code 是 archive_body_lookup_failed（非 2xx 保留 http_<status>），日志只带错误名', async () => {
  const clock = new FixedClock('2026-11-07T00:00:00.000Z');
  const resolved = fakeDb(false, 21n);
  const quiet = { warn: vi.fn(), error: vi.fn() };
  const ok = createArchivingTransport(
    async () => ({ status: 200, headers: {}, body: 'raw-with-foreign' }),
    { db: resolved.db, clock, logger: quiet },
  );
  await ok({ ...base, archiveBody: async (body) => body.replace('-with-foreign', '') });
  const kept = inserted(resolved.statements[0]!);
  expect(gunzipSync(kept['payload'] as Buffer).toString()).toBe('raw');
  expect(kept['error_code']).toBeNull();
  expect(quiet.error).not.toHaveBeenCalled();

  expect(ARCHIVE_BODY_LOOKUP_FAILED).not.toBe(ARCHIVE_BODY_FAILED);
  for (const [status, code] of [
    [200, ARCHIVE_BODY_LOOKUP_FAILED],
    [502, 'http_502'],
  ] as const) {
    const { db, statements } = fakeDb(false, 22n);
    const logger = { warn: vi.fn(), error: vi.fn() };
    const reply = { status, headers: {}, body: 'body-with-order-2900000000000001077' };
    const wrapped = createArchivingTransport(async () => reply, { db, clock, logger });
    const result = await wrapped({
      ...base,
      archiveBody: async () => {
        throw new ArchiveBodyLookupError(new RangeError('lookup down 2900000000000001077'));
      },
    });
    expect(result).toBe(reply);
    expect(result.raw_payload_id).toBe('22');
    const row = inserted(statements[0]!);
    const payload = row['payload'] as Buffer;
    expect(gunzipSync(payload).toString()).toBe(reply.body);
    expect(row['content_hash']).toBe(sha256(payload));
    expect(row['error_code']).toBe(code);
    expect(logger.error).toHaveBeenCalledExactlyOnceWith(
      {
        event: 'union.raw_payload.archive_body_lookup_failed',
        platform: 'pdd',
        kind: 'query',
        error_name: 'RangeError',
      },
      expect.any(String),
    );
    expect(JSON.stringify(logger.error.mock.calls)).not.toContain('2900000000000001077');
  }
});

it('[AC-B1-04zzzzo-UNIT#1] archiveOmitParams：点名参数不进摘要（查询串与表单体），另记 omitted_params；缺省或空数组时摘要逐字节不变', () => {
  const get: UnionTransportRequest = {
    platform: 'taobao',
    method: 'GET',
    url: 'https://unit.invalid/parse?appKey=k1&content=%EF%BF%A5Unit01%EF%BF%A5&version=v1',
    headers: {},
    archive: { appId: 'unit-app', kind: 'query' },
  };
  const omitted = requestSummary({ ...get, archiveOmitParams: ['content'] });
  expect(omitted).toEqual({
    method: 'GET',
    url: 'https://unit.invalid/parse',
    omitted_params: ['content'],
    params: { version: 'v1' },
  });
  expect(JSON.stringify(omitted)).not.toMatch(/Unit01|"content"\s*:/u);

  const form: UnionTransportRequest = {
    ...get,
    method: 'POST',
    url: 'https://unit.invalid/parse?q=1',
    headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: 'content=%EF%BF%A5Unit02%EF%BF%A5&page=2',
  };
  expect(requestSummary({ ...form, archiveOmitParams: ['content', 'q', 'content'] })).toEqual({
    method: 'POST',
    url: 'https://unit.invalid/parse',
    omitted_params: ['content', 'q'],
    params: { page: '2' },
  });

  for (const request of [get, form, base, { ...base, body: 'not json' }]) {
    const before = JSON.stringify(requestSummary(request));
    expect(JSON.stringify(requestSummary({ ...request, archiveOmitParams: [] }))).toBe(before);
    expect(JSON.stringify(requestSummary({ ...request, archiveOmitParams: ['absent'] }))).toBe(
      before,
    );
  }
  expect(JSON.stringify(requestSummary(get))).toBe(
    '{"method":"GET","url":"https://unit.invalid/parse","params":{"content":"￥Unit01￥","version":"v1"}}',
  );
});

it('[AC-B1-04zzzzo-UNIT#2] archiveOmitParams 只影响存下的摘要：inner 收到的请求原样（URL 与体不变）', async () => {
  const { db, statements } = fakeDb();
  const clock = new FixedClock('2026-10-15T00:00:00.000Z');
  const inner = vi.fn(async () => ({ status: 200, headers: {}, body: '{}' }));
  const wrapped = createArchivingTransport(inner, {
    db,
    clock,
    logger: { warn: vi.fn(), error: vi.fn() },
  });
  const request: UnionTransportRequest = {
    platform: 'taobao',
    method: 'GET',
    url: 'https://unit.invalid/parse?content=Unit03&version=v1',
    headers: {},
    archive: { appId: 'unit-app', kind: 'query' },
    archiveOmitParams: ['content'],
  };
  await wrapped(request);
  expect(inner).toHaveBeenCalledWith(request);
  expect(statements).toHaveLength(1);
  expect(JSON.stringify(statements[0]!.parameters)).not.toContain('Unit03');
});

const reserving: UnionTransportRequest = { ...base, archiveReserveId: true };

function reservingSetup(
  database: ReturnType<typeof fakeDb>,
  inner?: (
    request: UnionTransportRequest,
  ) => Promise<{ status: number; headers: Record<string, string>; body: string }>,
) {
  const logger = { warn: vi.fn(), error: vi.fn() };
  const reply = { status: 200, headers: {}, body: 'raw' };
  const send = createArchivingTransport(inner ?? (async () => reply), {
    db: database.db,
    clock: new FixedClock('2026-12-01T00:00:00.000Z'),
    logger,
  });
  return { logger, reply, send, statements: database.statements };
}

// 错实现：插入仍用身份列默认值（另取第二个号，语句里没有 OVERRIDING）、成功也挂 receive_seq、两步包进事务（多出语句）。
it('[AC-B2-19c-UNIT#1] 带取号标志：先取号，再以该号插入；成功只挂 raw_payload_id', async () => {
  const { logger, reply, send, statements } = reservingSetup(reservingDb({ reserve: '99' }));
  const result = await send(reserving);
  expect(result).toBe(reply);
  expect(statements).toHaveLength(2);
  expect(statements[0]!.sql).toMatch(/nextval\('app\.union_raw_payloads_id_seq'\)/);
  expect(statements[0]!.parameters).toEqual([]);
  expect(statements[1]!.sql).toMatch(
    /INSERT INTO app\.union_raw_payloads[\s\S]*OVERRIDING SYSTEM VALUE[\s\S]*RETURNING id/,
  );
  expect(statements[1]!.parameters.slice(0, 4)).toEqual(['99', 'unit-app', 'pdd', 'query']);
  expect(statements[1]!.parameters).toHaveLength(10);
  expect(gunzipSync(statements[1]!.parameters[4] as Buffer).toString()).toBe('raw');
  expect(result.raw_payload_id).toBe('99');
  expect(result).not.toHaveProperty('receive_seq');
  expect(Object.keys(result)).toEqual(['status', 'headers', 'body']);
  expect(logger.warn).not.toHaveBeenCalled();
  expect(logger.error).not.toHaveBeenCalled();
});

// 错实现：插入失败丢号；失败后才取号；receive_seq 可枚举（响应的可枚举内容变了）；error 日志带号或多记一条。
it('[AC-B2-19c-UNIT#2] 取号成、插入失败：挂不可枚举的 receive_seq，没有 raw_payload_id，error 恰一条且字段照旧', async () => {
  const { logger, reply, send, statements } = reservingSetup(
    reservingDb({ reserve: '9007199254740993', insert: 'fails' }),
  );
  const result = await send(reserving);
  expect(result).toBe(reply);
  expect(statements).toHaveLength(2);
  expect(statements[0]!.sql).toContain('nextval');
  expect(result).not.toHaveProperty('raw_payload_id');
  expect(Object.getOwnPropertyDescriptor(result, 'receive_seq')).toEqual({
    value: '9007199254740993',
    enumerable: false,
    writable: false,
    configurable: false,
  });
  expect(result).toEqual({ status: 200, headers: {}, body: 'raw' });
  expect(logger.warn).not.toHaveBeenCalled();
  expect(logger.error).toHaveBeenCalledExactlyOnceWith(
    {
      event: 'union.raw_payload.archive_failed',
      platform: 'pdd',
      kind: 'query',
      error_name: 'EvalError',
    },
    'union raw payload archive failed',
  );
});

// 错实现：取号失败就不归档；把非十进制的号当号用（再以它插入或挂上响应）；取号失败记 error。
it.each([
  ['抛错', undefined],
  ['不是十进制串', '-1'],
  ['不是字符串', 99],
] as const)(
  '[AC-B2-19c-UNIT#3] 取号%s：照旧用身份列默认值插入，不挂 receive_seq，只记一条不带正文的 warn',
  async (_label, reserve) => {
    const { logger, send, statements } = reservingSetup(reservingDb({ reserve }));
    const result = await send(reserving);
    expect(statements).toHaveLength(2);
    expect(statements[1]!.sql).toMatch(/^insert into "app"\."union_raw_payloads"/);
    expect(statements[1]!.sql).not.toMatch(/overriding|"id",/i);
    expect(result.raw_payload_id).toBe('99');
    expect(result).not.toHaveProperty('receive_seq');
    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
      {
        event: 'union.raw_payload.reserve_id_failed',
        platform: 'pdd',
        kind: 'query',
        error_name: reserve === undefined ? 'RangeError' : 'TypeError',
      },
      expect.any(String),
    );
  },
);

// 错实现：取号失败与插入失败各记一条 error，或任一失败改变调用结果。
it('[AC-B2-19c-UNIT#4] 取号与插入都失败：调用结果不变，两个号都没有，error 合计一条', async () => {
  const { logger, reply, send, statements } = reservingSetup(reservingDb({ insert: 'fails' }));
  const result = await send(reserving);
  expect(result).toBe(reply);
  expect(statements).toHaveLength(2);
  expect(result).not.toHaveProperty('raw_payload_id');
  expect(result).not.toHaveProperty('receive_seq');
  expect(logger.error).toHaveBeenCalledTimes(1);
  expect(logger.error.mock.calls[0]?.[0]).toMatchObject({
    event: 'union.raw_payload.archive_failed',
    error_name: 'EvalError',
  });
});

// 错实现：发请求前取号（inner 抛错也取了号）；inner 抛错时不归档或换了错误。
it('[AC-B2-19c-UNIT#5] inner 抛错不取号，照旧归档并原样抛出', async () => {
  const failure = new UnionError('upstream_unavailable', 'unit failure', 'pdd');
  const { logger, send, statements } = reservingSetup(reservingDb({ reserve: '99' }), async () => {
    throw failure;
  });
  await expect(send(reserving)).rejects.toBe(failure);
  expect(statements).toHaveLength(1);
  expect(inserted(statements[0]!)).toMatchObject({ error_code: 'upstream_unavailable' });
  expect(statements[0]!.sql).not.toMatch(/nextval|overriding/i);
  expect(logger.error).not.toHaveBeenCalled();
});

// 错实现：不看标志一律取号（语句多一条）；标志为 false 也取号；标志进请求摘要。
it('[AC-B2-19c-UNIT#6] 不带标志：恰一条插入，语句、参数与带默认身份列时相同，插入失败也不挂号', async () => {
  const plain = reservingSetup(reservingDb({ reserve: '99' }));
  await plain.send(base);
  const off = reservingSetup(reservingDb({ reserve: '99' }));
  await off.send({ ...base, archiveReserveId: false });
  for (const { statements } of [plain, off]) {
    expect(statements).toHaveLength(1);
    expect(statements[0]!.sql).toMatch(/^insert into "app"\."union_raw_payloads"/);
  }
  expect(off.statements[0]!.sql).toBe(plain.statements[0]!.sql);
  expect(off.statements[0]!.parameters).toEqual(plain.statements[0]!.parameters);
  expect(requestSummary(reserving)).toEqual(requestSummary(base));

  const failing = reservingSetup(reservingDb({ reserve: '99', insert: 'fails' }));
  expect(await failing.send(base)).not.toHaveProperty('receive_seq');
  expect(failing.statements).toHaveLength(1);
  expect(failing.logger.error).toHaveBeenCalledTimes(1);
});

// 错实现：改写正文之后才取号，改写等得久的页会拿到比后到的页更大的号。
it('[AC-B2-19c-UNIT#7] 取号在改写正文之前', async () => {
  const { send, statements } = reservingSetup(reservingDb({ reserve: '99' }));
  const seen: number[] = [];
  await send({
    ...reserving,
    archiveBody: async (body) => {
      seen.push(statements.length);
      return body;
    },
  });
  expect(seen).toEqual([1]);
  expect(statements).toHaveLength(2);
});

/**
 * 受控假库：取号语句按发出次序各等一道闸（draws），放行时才给号（号按执行次序递增，同 nextval）；
 * 以取到的号插入时按号等闸（holdInsert 点名的才等），各自计数。
 */
function heldDb() {
  const draws: Array<ReturnType<typeof Promise.withResolvers<void>>> = [];
  const inserts: string[] = [];
  const heldInserts = new Map<string, Promise<void>>();
  let next = 100;
  const database = fakeDb(false, undefined, async (query) => {
    if (/nextval/.test(query.sql)) {
      const gate = Promise.withResolvers<void>();
      draws.push(gate);
      await gate.promise;
      return [{ id: String(next++) }];
    }
    const id = /OVERRIDING/.test(query.sql) ? String(query.parameters[0]) : 'identity';
    inserts.push(id);
    await heldInserts.get(id);
    return [{ id: id === 'identity' ? 7n : BigInt(id) }];
  });
  return {
    ...database,
    draws,
    inserts,
    holdInsert(id: string) {
      const gate = Promise.withResolvers<void>();
      heldInserts.set(id, gate.promise);
      return gate;
    },
  };
}

/** 让已能推进的调用都推进到等闸为止：假库与传输全在微任务里走，不用定时器。 */
async function drainMicrotasks(): Promise<void> {
  for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
}

// 错实现：不排队（B 的取号在 A 完成前就发出，两个号可以颠倒）。
it('[AC-B2-19c-UNIT#11] 先到的取号被挡住时，后到的取号不发出；放行后先到的号较小', async () => {
  const database = heldDb();
  const { send, logger } = reservingSetup(database, async () => ({
    status: 200,
    headers: {},
    body: 'raw',
  }));
  const first = send(reserving);
  await drainMicrotasks();
  const second = send(reserving);
  await drainMicrotasks();
  expect(database.draws).toHaveLength(1);
  expect(database.inserts).toEqual([]);

  database.draws[0]!.resolve();
  const a = await first;
  await drainMicrotasks();
  expect(database.draws).toHaveLength(2);
  database.draws[1]!.resolve();
  const b = await second;
  expect(a.raw_payload_id).toBe('100');
  expect(b.raw_payload_id).toBe('101');
  expect(logger.warn).not.toHaveBeenCalled();
  expect(logger.error).not.toHaveBeenCalled();
});

// 错实现：前一个失败让队列断掉（后面的跟着拒绝、不再取号），或失败后后面的不再等；失败的不回退到默认值。
it('[AC-B2-19c-UNIT#12] 前一个取号失败：自己回退到身份列默认值，后面的照常依次取号', async () => {
  const database = heldDb();
  const { send, logger } = reservingSetup(database, async () => ({
    status: 200,
    headers: {},
    body: 'raw',
  }));
  const first = send(reserving);
  const second = send(reserving);
  const third = send(reserving);
  await drainMicrotasks();
  expect(database.draws).toHaveLength(1);

  database.draws[0]!.reject(new RangeError('fake reservation refused'));
  const a = await first;
  await drainMicrotasks();
  expect(a.raw_payload_id).toBe('7');
  expect(a).not.toHaveProperty('receive_seq');
  expect(database.draws).toHaveLength(2);
  database.draws[1]!.resolve();
  expect((await second).raw_payload_id).toBe('100');
  await drainMicrotasks();
  expect(database.draws).toHaveLength(3);
  database.draws[2]!.resolve();
  expect((await third).raw_payload_id).toBe('101');
  expect(logger.warn).toHaveBeenCalledTimes(1);
  expect(logger.error).not.toHaveBeenCalled();
});

// 错实现：队列挂在传输实例上（同句柄的另一个实例不等）；队列全进程一条（别的句柄也被挡住）。
it('[AC-B2-19c-UNIT#13] 同一句柄的两个传输实例同队，别的句柄不受影响', async () => {
  const database = heldDb();
  const other = heldDb();
  const inner = async () => ({ status: 200, headers: {}, body: 'raw' });
  const first = reservingSetup(database, inner).send(reserving);
  await drainMicrotasks();
  const second = reservingSetup(database, inner).send(reserving);
  const elsewhere = reservingSetup(other, inner).send(reserving);
  await drainMicrotasks();
  expect(database.draws).toHaveLength(1);
  expect(other.draws).toHaveLength(1);

  other.draws[0]!.resolve();
  expect((await elsewhere).raw_payload_id).toBe('100');
  database.draws[0]!.resolve();
  expect((await first).raw_payload_id).toBe('100');
  await drainMicrotasks();
  expect(database.draws).toHaveLength(2);
  database.draws[1]!.resolve();
  expect((await second).raw_payload_id).toBe('101');
});

// 错实现：连改写、插入也排队（A 卡在改写或插入上，B 取不到号）；不带标志的请求也进队。
it('[AC-B2-19c-UNIT#14] 只有取号排队：先到的卡在改写或插入上、不带标志的请求，都不互相挡', async () => {
  const database = heldDb();
  const { send } = reservingSetup(database, async () => ({
    status: 200,
    headers: {},
    body: 'raw',
  }));
  const insertGate = database.holdInsert('100');
  const rewriteGate = Promise.withResolvers<string>();
  const inserting = send(reserving);
  await drainMicrotasks();

  // 不带标志的请求在取号被挡住时照样插入完成。
  const plain = await send(base);
  expect(plain.raw_payload_id).toBe('7');
  expect(database.inserts).toEqual(['identity']);

  database.draws[0]!.resolve();
  await drainMicrotasks();
  expect(database.inserts).toEqual(['identity', '100']);
  const rewriting = send({ ...reserving, archiveBody: () => rewriteGate.promise });
  await drainMicrotasks();
  expect(database.draws).toHaveLength(2);
  database.draws[1]!.resolve();
  await drainMicrotasks();

  const last = send(reserving);
  await drainMicrotasks();
  expect(database.draws).toHaveLength(3);
  database.draws[2]!.resolve();
  expect((await last).raw_payload_id).toBe('102');
  expect(database.inserts).toEqual(['identity', '100', '102']);

  rewriteGate.resolve('rewritten');
  expect((await rewriting).raw_payload_id).toBe('101');
  insertGate.resolve();
  expect((await inserting).raw_payload_id).toBe('100');
});

/**
 * 只有一条连接的假库：第二个要连接的排队等归还。log 记事务的开始、提交、回滚和每条归档插入，
 * 插入等闸（hold）放行才写完；fail 时写不进。
 */
function oneConnectionDb(options: { hold?: Promise<void>; fail?: boolean } = {}) {
  const log: string[] = [];
  const waiting: Array<() => void> = [];
  let taken = false;
  const connection = {
    async executeQuery<R>(query: CompiledQuery): Promise<QueryResult<R>> {
      if (!/^insert into "app"\."union_raw_payloads"/.test(query.sql)) throw new Error(query.sql);
      log.push('insert');
      await options.hold;
      if (options.fail === true) throw new RangeError('fake insert refused');
      log.push('written');
      return { rows: [{ id: 5n }] as R[], numAffectedRows: 1n };
    },
    async *streamQuery() {
      throw new Error('not streamed');
    },
  };
  const db = new Kysely<DB>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler(),
      createDriver: () => ({
        init: async () => undefined,
        acquireConnection: async () => {
          if (taken) await new Promise<void>((resolve) => waiting.push(resolve));
          taken = true;
          return connection;
        },
        releaseConnection: async () => {
          const next = waiting.shift();
          if (next === undefined) taken = false;
          else next();
        },
        destroy: async () => undefined,
        beginTransaction: async () => void log.push('begin'),
        commitTransaction: async () => void log.push('commit'),
        rollbackTransaction: async () => void log.push('rollback'),
      }),
    },
  });
  const logger = { warn: vi.fn(), error: vi.fn() };
  const reply = { status: 200, headers: {}, body: 'raw' };
  const deps = { db, clock: new FixedClock('2026-12-23T00:00:00.000Z'), logger };
  const send = createArchivingTransport(async () => reply, deps);
  return { db, deps, log, logger, reply, send };
}

/** 记下 promise 是否已有结果，不改变它。 */
function watch(promise: Promise<unknown>): { settled: boolean } {
  const state = { settled: false };
  const done = () => void (state.settled = true);
  promise.then(done, done);
  return state;
}

// 错实现：事务里等归档（唯一的连接被事务占着，永远等不到）；提交后不等归档写完就应答。
it('[AC-B1-06zq-UNIT#1] 事务里调联盟：不等归档就拿到响应，提交并归还连接后归档才写，写完才应答', async () => {
  const hold = Promise.withResolvers<void>();
  const { db, log, logger, reply, send } = oneConnectionDb({ hold: hold.promise });
  const seen: string[][] = [];
  const answer = withArchivesAfter(() =>
    db.transaction().execute(async () => {
      const response = await send(base);
      seen.push([...log]);
      return response;
    }),
  );
  const answered = watch(answer);
  await drainMicrotasks();
  expect(seen).toEqual([['begin']]);
  expect(log).toEqual(['begin', 'commit', 'insert']);
  expect(answered.settled).toBe(false);

  hold.resolve();
  const response = await answer;
  expect(log).toEqual(['begin', 'commit', 'insert', 'written']);
  expect(response).toBe(reply);
  expect(response).not.toHaveProperty('raw_payload_id');
  expect(response).not.toHaveProperty('receive_seq');
  expect(logger.error).not.toHaveBeenCalled();
});

// 错实现：只在成功时等归档；用归档的结果盖掉原来的错误；归档写在事务里，跟着回滚。
it('[AC-B1-06zq-UNIT#2] 事务回滚：归档照样写完，写完后才以原来的错误结束', async () => {
  const hold = Promise.withResolvers<void>();
  const { db, log, send } = oneConnectionDb({ hold: hold.promise });
  const refused = new Error('synthetic: refused after the union call');
  const answer = withArchivesAfter(() =>
    db.transaction().execute(async () => {
      await send(base);
      throw refused;
    }),
  );
  const answered = watch(answer);
  await drainMicrotasks();
  expect(log).toEqual(['begin', 'rollback', 'insert']);
  expect(answered.settled).toBe(false);

  hold.resolve();
  await expect(answer).rejects.toBe(refused);
  expect(log).toEqual(['begin', 'rollback', 'insert', 'written']);
});

// 错实现：归档失败从等待处抛出，成功变失败、失败换了原因。
it('[AC-B1-06zq-UNIT#3] 归档写不进：成功的仍成功、失败的仍是原来的错误，各记一条 error', async () => {
  const { db, log, logger, reply, send } = oneConnectionDb({ fail: true });
  const run = () => db.transaction().execute(() => send(base));
  await expect(withArchivesAfter(run)).resolves.toBe(reply);
  expect(logger.error).toHaveBeenCalledTimes(1);

  const refused = new Error('synthetic: refused after the union call');
  await expect(
    withArchivesAfter(async () => {
      await run();
      throw refused;
    }),
  ).rejects.toBe(refused);
  expect(log.filter((entry) => entry === 'insert')).toHaveLength(2);
  expect(logger.error).toHaveBeenCalledTimes(2);
  expect(logger.error.mock.calls[1]?.[0]).toMatchObject({
    event: 'union.raw_payload.archive_failed',
    error_name: 'RangeError',
  });
});

// 错实现：上游失败时在事务里等归档，或不归档这次失败。
it('[AC-B1-06zq-UNIT#4] 上游失败：事务里立即拿到原错误，失败的那次也在事务后归档，写完才结束', async () => {
  const hold = Promise.withResolvers<void>();
  const { db, deps, log } = oneConnectionDb({ hold: hold.promise });
  const failure = new UnionError('upstream_unavailable', 'unit failure', 'pdd');
  const send = createArchivingTransport(() => Promise.reject(failure), deps);
  const caught: unknown[] = [];
  const answer = withArchivesAfter(() =>
    db.transaction().execute(async () => {
      await send(base).catch((error: unknown) => caught.push(error, [...log]));
    }),
  );
  const answered = watch(answer);
  await drainMicrotasks();
  expect(caught).toEqual([failure, ['begin']]);
  expect(caught[0]).toBe(failure);
  expect(log).toEqual(['begin', 'commit', 'insert']);
  expect(answered.settled).toBe(false);

  hold.resolve();
  await answer;
  expect(log).toEqual(['begin', 'commit', 'insert', 'written']);
});

// 错实现：归档记在进程共用的一份名单上（一个请求等到别人的归档）；段外的调用也不等归档。
it('[AC-B1-06zq-UNIT#5] 每一段只等自己发起的归档；段外的调用照旧等归档并挂 raw_payload_id', async () => {
  const hold = Promise.withResolvers<void>();
  const slow = oneConnectionDb({ hold: hold.promise });
  const quick = oneConnectionDb();
  const held = withArchivesAfter(() => slow.send(base));
  const heldState = watch(held);
  await drainMicrotasks();

  expect(await withArchivesAfter(() => quick.send(base))).toBe(quick.reply);
  expect(quick.log).toEqual(['insert', 'written']);
  expect(heldState.settled).toBe(false);
  expect((await quick.send(base)).raw_payload_id).toBe('5');

  hold.resolve();
  expect(await held).toBe(slow.reply);
});

// 错实现：一直等归档；到点就放弃那条归档；到点把错误换成超时；告警带报文；写完不清定时器。
it.each(['成功', '失败'] as const)(
  '[AC-B1-06zq-UNIT#24] 归档迟迟写不完、业务%s：满 10 秒才交出原来的结果，记一条不带报文的 warn，那条归档随后照样写完',
  async (ending) => {
    vi.useFakeTimers();
    try {
      const hold = Promise.withResolvers<void>();
      const { db, log, logger, reply, send } = oneConnectionDb({ hold: hold.promise });
      const refused = new Error('synthetic: refused after the union call');
      const answer = withArchivesAfter(() =>
        db.transaction().execute(async () => {
          const response = await send(base);
          if (ending === '失败') throw refused;
          return response;
        }),
      );
      const answered = watch(answer);
      const outcome = answer.catch((error: unknown) => error);
      expect(ARCHIVE_WAIT_MS).toBe(10_000);
      await vi.advanceTimersByTimeAsync(9_999);
      expect(answered.settled).toBe(false);
      expect(logger.warn).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toBe(ending === '失败' ? refused : reply);
      expect(log.at(-1)).toBe('insert');
      expect(logger.warn.mock.calls).toEqual([
        [
          { event: 'union.raw_payload.archive_wait_expired', started: 1, waited_ms: 10_000 },
          expect.any(String),
        ],
      ]);
      expect(vi.getTimerCount()).toBe(0);

      hold.resolve();
      await drainMicrotasks();
      expect(log.at(-1)).toBe('written');
      expect(logger.error).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it('[AC-B1-06zq-UNIT#25] 归档写完就交出结果，不等满 10 秒，也不留定时器、不告警', async () => {
  vi.useFakeTimers();
  try {
    const { logger, reply, send } = oneConnectionDb();
    expect(await withArchivesAfter(() => send(base))).toBe(reply);
    expect(vi.getTimerCount()).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
