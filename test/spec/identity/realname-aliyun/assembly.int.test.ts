import { randomBytes, randomUUID } from 'node:crypto';
import { createDb, destroyDb, type DB as Database } from '@couli/db';
import {
  acquireTestRedis,
  createTestDatabase,
  type TestDatabase,
  type TestRedis,
} from '@couli/db/testing';
import { sql, type Kysely } from 'kysely';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { AdminRealnameCorrection } from '../../../../apps/api/src/modules/identity/application/admin-realname-correction.ts';
import { REALNAME_ATTEMPTS_NAMESPACE } from '../../../../apps/api/src/modules/identity/application/realname-attempts.ts';
import type { RealnameService } from '../../../../apps/api/src/modules/identity/application/realname.ts';
import * as Tokens from '../../../../apps/api/src/modules/identity/application/tokens.ts';
import * as Platform from '../../../../apps/api/src/modules/platform/index.ts';
import {
  createWrappedKeyring,
  LocalKeyProvider,
  openFieldCrypto,
} from '../../../../apps/api/src/modules/platform/crypto/index.ts';
import { loadConnectionConfig } from '../../../../apps/api/src/modules/platform/db/index.ts';
import { createRedisHandle } from '../../../../apps/api/src/modules/platform/redis/index.ts';
import {
  ROOT,
  USER_IDS_ENV,
  auditLines,
  expectAudit,
  expectNoLeak,
  memoryLogger,
  residentId,
  userId,
  wrongCheckDigit,
} from '../staging-test-realname/kit.ts';
import {
  CREDENTIALS,
  CREDENTIAL_ENV,
  DEFAULT_TIMEOUT_MS,
  IDENTITY,
  NODES,
  NOW,
  PROVIDER,
  RESPONSE_MARKER,
  controlDeadline,
  vendorBody,
} from './fixtures.ts';

const TEST_PROVIDER = 'staging-test-identity';
const FAKE_PROVIDER = 'fake-two-elements';
const ORIGINAL = { name: '测试旧实名', id_no: residentId('1982-08-10') };
const OCCUPIED = { name: '测试占用', id_no: residentId('1989-09-12') };
const UNDERAGE = residentId('2012-12-05');
const DAY = '2026-12-05';
const CLOCK = new Platform.FixedClock(NOW);
const FETCH = vi.fn<typeof globalThis.fetch>();

let database: TestDatabase | undefined;
let server: TestRedis | undefined;
let db: Kysely<Database>;
let fields: Platform.FieldCrypto;
let redis: Platform.RedisHandle | null = null;

beforeAll(async () => {
  vi.stubGlobal('fetch', FETCH);
  database = await createTestDatabase();
  server = await acquireTestRedis();
  db = createDb({ connectionString: database.urlFor('couli_app') });
  const provider = new LocalKeyProvider(randomBytes(32));
  fields = await openFieldCrypto(await createWrappedKeyring(provider), provider);
  const connection = loadConnectionConfig('api', {
    DATABASE_URL: database.urlFor('couli_app'),
    REDIS_URL: server.url,
  });
  redis = await createRedisHandle(connection, { logger: memoryLogger().logger });
  expect(redis).not.toBeNull();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  try {
    await redis?.close();
    if (db) await destroyDb(db);
  } finally {
    try {
      await server?.stop();
    } finally {
      await database?.drop();
    }
  }
});

type ProviderClass = new (...deps: unknown[]) => unknown;

type Provider = { readonly provide: unknown } & (
  | { readonly inject?: readonly unknown[]; useFactory(...deps: unknown[]): unknown }
  | { readonly useValue: unknown }
  | { readonly useClass: ProviderClass }
  | { readonly useExisting: unknown }
);

interface ModuleAssembly {
  readonly providers?: readonly (Provider | ProviderClass)[];
}

function findProvider(module: ModuleAssembly, token: unknown): Provider | undefined {
  const provider = module.providers?.find((item) =>
    typeof item === 'function' ? item === token : item.provide === token,
  );
  return typeof provider === 'function' ? { provide: token, useClass: provider } : provider;
}

function classDependencies(type: ProviderClass): unknown[] {
  // Nest loads reflect-metadata. Explicit @Inject tokens override emitted constructor types.
  const metadata = Reflect as typeof Reflect & {
    getMetadata(key: string, target: ProviderClass): unknown;
  };
  const inferred = metadata.getMetadata('design:paramtypes', type) as unknown[] | undefined;
  const overrides = metadata.getMetadata('self:paramtypes', type);
  const explicit = overrides as { index: number; param: unknown }[] | undefined;
  const optional = metadata.getMetadata('optional:paramtypes', type) as number[] | undefined;
  const tokens = [...(inferred ?? [])];
  for (const { index, param } of explicit ?? []) tokens[index] = param;
  return Array.from(tokens, (token, index) =>
    optional?.includes(index) ? { token, optional: true } : token,
  );
}

/** Resolve only the provider graph used by the selected production service. */
async function service<T>(
  module: ModuleAssembly,
  token: unknown,
  values: Map<unknown, unknown>,
): Promise<T> {
  if (values.has(token)) return values.get(token) as T;
  const found = findProvider(module, token);
  expect(found, String(token)).toBeDefined();
  const provider = found!;
  if ('useValue' in provider) return provider.useValue as T;
  if ('useExisting' in provider) return service(module, provider.useExisting, values);

  const inject = 'useClass' in provider ? classDependencies(provider.useClass) : provider.inject;
  const deps = await Promise.all(
    (inject ?? []).map((dep) => {
      if (typeof dep === 'object' && dep !== null && 'token' in dep) {
        const key = dep.token;
        if (
          'optional' in dep &&
          dep.optional === true &&
          !values.has(key) &&
          !findProvider(module, key)
        ) {
          return undefined;
        }
        return service(module, key, values);
      }
      return service(module, dep, values);
    }),
  );
  const instance =
    'useClass' in provider ? new provider.useClass(...deps) : await provider.useFactory(...deps);
  values.set(token, instance);
  return instance as T;
}

function transport() {
  const fetch = FETCH.mockReset().mockRejectedValue(new Error(RESPONSE_MARKER));
  const answer = (bizCode: string, http = 200) => {
    fetch.mockImplementationOnce(() =>
      Promise.resolve(new Response(vendorBody(bizCode), { status: http })),
    );
  };
  async function timeOut<T>(call: () => Promise<T>): Promise<T> {
    const reached = Promise.withResolvers<AbortSignal | null | undefined>();
    fetch.mockImplementationOnce((input, init) => {
      reached.resolve(init?.signal ?? (input instanceof Request ? input.signal : undefined));
      return new Promise<never>(() => undefined);
    });
    const restore = controlDeadline();
    try {
      const result = call();
      const signal = await Promise.race([reached.promise, result.then(() => undefined)]);
      expect(signal).toBeInstanceOf(AbortSignal);
      await vi.advanceTimersByTimeAsync(DEFAULT_TIMEOUT_MS);
      expect(signal?.aborted).toBe(true);
      return await result;
    } finally {
      restore();
    }
  }
  async function expectConfiguredSignature() {
    expect(fetch).toHaveBeenCalled();
    const [input, init] = fetch.mock.calls[0]!;
    const request = new Request(input, init);
    const nonce = request.headers.get('x-acs-signature-nonce');
    expect(nonce).toBeTruthy();
    const sign = Platform.createAliyunAcs3Signer({ clock: CLOCK, nonce: () => nonce! });
    const signed = await sign(
      {
        endpoint: request.url,
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
        action: 'Id2MetaVerify',
        version: '2019-03-07',
      },
      CREDENTIALS,
      new AbortController().signal,
    );
    expect(request.headers.get('authorization')).toBe(signed['authorization']);
  }
  return { fetch, answer, timeOut, expectConfiguredSignature };
}

function values(config: Platform.AppConfig, logger: Platform.RootLogger) {
  return new Map<unknown, unknown>([
    [Platform.APP_CONFIG, config],
    [Platform.CLOCK, CLOCK],
    [Platform.ROOT_LOGGER, logger],
    [Platform.DB, db],
    [Platform.FIELD_CRYPTO, fields],
    [Platform.PRIOR_IDENTITY_FIELD_CRYPTO, fields],
    [Platform.REDIS, redis],
    [Platform.EVENT_BUS, { publish: () => Promise.resolve() }],
  ]);
}

async function member(config: Platform.AppConfig, logger: Platform.RootLogger) {
  const { IdentityModule } = (await import(
    new URL('apps/api/src/modules/identity/identity.module.ts', ROOT).href
  )) as { IdentityModule: { forRoot(options: unknown): ModuleAssembly } };
  const module = IdentityModule.forRoot({
    config: { useFactory: () => ({ configValue: () => Promise.resolve(null) }) },
  });
  return service<RealnameService>(module, Tokens.SUBMIT_REALNAME, values(config, logger));
}

async function admin(config: Platform.AppConfig, logger: Platform.RootLogger) {
  const { IdentityAdminModule } = (await import(
    new URL('apps/api/src/modules/identity/identity-admin.module.ts', ROOT).href
  )) as { IdentityAdminModule: { forAdmin(options: unknown): ModuleAssembly } };
  const { AdminRealnameCorrection: correctionToken } = (await import(
    new URL('apps/api/src/modules/identity/application/admin-realname-correction.ts', ROOT).href
  )) as { AdminRealnameCorrection: unknown };
  const module = IdentityAdminModule.forAdmin({
    priorIdentityCrypto: Platform.PRIOR_IDENTITY_FIELD_CRYPTO,
    withdrawals: () => ({
      hasNonTerminal: () => Promise.resolve(false),
      hasSucceeded: () => Promise.resolve(false),
    }),
    idNoBlocklist: () => ({ listed: () => Promise.resolve(false) }),
    dataCopyCalendar: () => ({ configValue: () => Promise.resolve(null) }),
    auditWriter: () => ({ append: () => Promise.resolve() }),
  });
  return service<AdminRealnameCorrection>(module, correctionToken, values(config, logger));
}

async function subject(appId = `b113o_${randomBytes(8).toString('hex')}`, uid = userId()) {
  const app = db.withSchema('app');
  const now = CLOCK.now();
  await sql`INSERT INTO app.users
      (id, app_id, nickname, avatar, invite_code, attr_code, level, register_method, phone_hmac)
    VALUES (${uid}, ${appId}, 'fixture', 'https://example.test/avatar.png', ${randomUUID()},
      ${randomUUID()}, 'L1', 'wechat', ${randomBytes(32).toString('hex')})`.execute(db);
  await sql`INSERT INTO app.consent_records
      (app_id, subject_type, user_id, device_id, type, version, channel, accepted, client_at, server_at, created_at)
    VALUES (${appId}, 'user', ${uid}, ${null}, 'id_verification', 1, 'realname_sheet',
      true, ${now}, ${now}, ${now})`.execute(db);
  const deviceId = userId();
  const submit = (entry: RealnameService, idNo = IDENTITY.id_no) =>
    entry.submit({
      appId,
      userId: uid,
      deviceId,
      idempotencyKey: randomUUID(),
      name: IDENTITY.name,
      idNo,
    });
  const adminId = userId();
  const correct = (entry: AdminRealnameCorrection, idNo = IDENTITY.id_no) =>
    entry.correct({
      appId,
      userId: uid,
      adminId,
      ip: null,
      reason: '已人工核对测试身份',
      name: IDENTITY.name,
      idNo,
    });
  const row = () =>
    app
      .selectFrom('realname')
      .selectAll()
      .where('app_id', '=', appId)
      .where('user_id', '=', uid)
      .executeTakeFirst();
  const count = async () => {
    const namespace = redis!.namespace(REALNAME_ATTEMPTS_NAMESPACE);
    const stored = await namespace.get(`${appId}:${DAY}:${uid}`);
    return Number(stored ?? 0);
  };
  async function seedVerified(identity = ORIGINAL, birth = '1982-08-10') {
    const encrypt = (value: string, context: string) => Buffer.from(fields.encrypt(value, context));
    await sql`INSERT INTO app.realname
        (id, app_id, user_id, status, name_cipher, id_no_cipher, id_no_hmac, birth_date_cipher, provider, verified_at)
      VALUES (${randomUUID()}, ${appId}, ${uid}, 'verified', ${encrypt(identity.name, 'realname.name')},
        ${encrypt(identity.id_no, 'realname.id_no')}, ${fields.blindIndex(identity.id_no, 'realname.id_no')},
        ${encrypt(birth, 'realname.birth_date')}, 'fixture-prior-verifier', ${now})`.execute(db);
  }
  return { appId, uid, submit, correct, row, count, seedVerified };
}

it.each(['staging', 'prod'] as const)(
  '[AC-B1-13o#7] %s 自助实名使用凭据，错装配会继续报 50301 或把上游失败当成一次核验',
  async (env) => {
    const { fetch, answer, timeOut, expectConfiguredSignature } = transport();
    const { logger, lines } = memoryLogger();
    const user = await subject();
    const absent = await member(Platform.loadConfig(NODES[env], 'api'), logger);
    expect(lines.join('')).toContain('realname_verifier_unconfigured');
    expect(await user.submit(absent)).toEqual({ code: 50301 });
    expect(await user.count()).toBe(0);
    expect(await user.row()).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    const live = await member(
      Platform.loadConfig({ ...NODES[env], ...CREDENTIAL_ENV }, 'api'),
      logger,
    );

    answer('2');
    expect(await user.submit(live)).toEqual({ code: 30406 });
    await expectConfiguredSignature();
    expect(await user.count()).toBe(1);
    const failed = await user.row();
    expect(failed).toMatchObject({ status: 'failed', name_cipher: null, id_no_cipher: null });
    answer('1', 503);
    expect(await user.submit(live)).toEqual({ code: 50301 });
    expect(await user.count()).toBe(1);
    expect(await user.row()).toEqual(failed);
    const timedOut = await timeOut(() => user.submit(live));
    // BR-ID-25 and submitRealname's OpenAPI description disagree on the upstream timeout code.
    expect([50301, 50401]).toContain(timedOut.code);
    expect(await user.count()).toBe(1);
    expect(await user.row()).toEqual(failed);
    answer('1');
    const matched = await user.submit(live);
    expect(matched).toMatchObject({ code: 0, data: { realname_status: 'verified' } });
    expect(await user.row()).toMatchObject({ provider: PROVIDER, status: 'verified' });
    expect(await user.count()).toBe(2);
    expect(fetch).toHaveBeenCalledTimes(4);
    expectNoLeak(JSON.stringify(matched) + lines.join(''), [
      IDENTITY.name,
      IDENTITY.id_no,
      CREDENTIALS.accessKeySecret,
      RESPONSE_MARKER,
    ]);
  },
);

it.each(['staging', 'prod'] as const)(
  '[AC-B1-13o#8] %s 后台更正也使用凭据，错装配会继续报 50301 或让名单绕过核验',
  async (env) => {
    const { fetch, answer, timeOut, expectConfiguredSignature } = transport();
    const { logger, lines } = memoryLogger();
    const user = await subject();
    await user.seedVerified();
    const original = await user.row();
    const absent = await admin(Platform.loadConfig(NODES[env], 'admin'), logger);
    expect(lines.join('')).toContain('admin_realname_verifier_unconfigured');
    expect(await user.correct(absent)).toEqual({ code: 50301 });
    expect(await user.row()).toEqual(original);
    expect(fetch).not.toHaveBeenCalled();
    const node = env === 'staging' ? { ...NODES[env], [USER_IDS_ENV]: user.uid } : NODES[env];
    const live = await admin(Platform.loadConfig({ ...node, ...CREDENTIAL_ENV }, 'admin'), logger);

    const occupant = await subject(user.appId);
    await occupant.seedVerified(OCCUPIED, '1989-09-12');
    expect(await user.correct(live, wrongCheckDigit(UNDERAGE))).toMatchObject({ code: 20001 });
    expect(await user.correct(live, UNDERAGE)).toEqual({ code: 30407 });
    expect(await user.correct(live, OCCUPIED.id_no)).toEqual({ code: 30405 });
    expect(await user.row()).toEqual(original);
    expect(fetch).not.toHaveBeenCalled();
    answer('2');
    expect(await user.correct(live)).toEqual({ code: 30406 });
    await expectConfiguredSignature();
    expect(await user.row()).toEqual(original);
    answer('1', 503);
    expect(await user.correct(live)).toEqual({ code: 50301 });
    expect(await user.row()).toEqual(original);
    expect(await timeOut(() => user.correct(live))).toEqual({ code: 50401 });
    expect(await user.row()).toEqual(original);
    answer('1');
    expect(await user.correct(live)).toMatchObject({
      code: 0,
      data: { realname_status: 'verified' },
    });
    expect(await user.row()).toMatchObject({
      provider: PROVIDER,
      id_no_hmac: fields.blindIndex(IDENTITY.id_no, 'realname.id_no'),
    });
    expect(await user.count()).toBe(0);
    expect(fetch).toHaveBeenCalledTimes(4);
    expect(auditLines(lines)).toHaveLength(0);
    expectNoLeak(lines.join(''), [
      IDENTITY.name,
      IDENTITY.id_no,
      CREDENTIALS.accessKeySecret,
      RESPONSE_MARKER,
    ]);
  },
);

it('[AC-B1-13o#9] staging 名单优先且保留审计，名单外走阿里云，错实现会覆盖测试身份或拦下名单外用户', async () => {
  const { fetch, answer } = transport();
  const { logger, lines } = memoryLogger();
  const listed = await subject();
  const unlisted = await subject();
  const env = { ...NODES.staging, ...CREDENTIAL_ENV, [USER_IDS_ENV]: listed.uid };
  const entry = await member(Platform.loadConfig(env, 'api'), logger);

  expect(await listed.submit(entry, UNDERAGE)).toEqual({ code: 30407 });
  expect(await listed.count()).toBe(0);
  expect(await listed.submit(entry)).toMatchObject({ code: 0 });
  expect(await listed.row()).toMatchObject({ provider: TEST_PROVIDER });
  expect(fetch).not.toHaveBeenCalled();
  expectAudit(auditLines(lines)[0], listed.appId, listed.uid);

  answer('1');
  expect(await unlisted.submit(entry)).toMatchObject({ code: 0 });
  expect(await unlisted.row()).toMatchObject({ provider: PROVIDER });
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(auditLines(lines)).toHaveLength(1);
});

it('[AC-B1-13o#10] 前置校验按格式、年龄、次数、占用执行，错实现会提前调用供应商或错误计次', async () => {
  const { fetch, answer } = transport();
  const { logger } = memoryLogger();
  const entry = await member(
    Platform.loadConfig({ ...NODES.prod, ...CREDENTIAL_ENV }, 'api'),
    logger,
  );
  const user = await subject();
  const occupant = await subject(user.appId);
  await occupant.seedVerified(ORIGINAL);
  expect(await user.submit(entry, wrongCheckDigit(UNDERAGE))).toMatchObject({ code: 20001 });
  expect(await user.submit(entry, UNDERAGE)).toEqual({ code: 30407 });
  expect(await user.count()).toBe(0);
  expect(await user.submit(entry, ORIGINAL.id_no)).toEqual({ code: 30405 });
  expect(await user.count()).toBe(1);
  expect(fetch).not.toHaveBeenCalled();
  for (const count of [2, 3]) {
    answer('2');
    expect(await user.submit(entry)).toEqual({ code: 30406 });
    expect(await user.count()).toBe(count);
  }
  expect(await user.submit(entry, ORIGINAL.id_no)).toEqual({ code: 30410 });
  expect(await user.count()).toBe(3);
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each(['local', 'test'] as const)(
  '[AC-B1-13o#11] %s 保留假实现且和已配置的 staging 隔离，错实现会误用同一个核验器',
  async (env) => {
    const { fetch, answer } = transport();
    const { logger } = memoryLogger();
    const localEntry = await member(Platform.loadConfig({ APP_ENV: env }, 'api'), logger);
    const liveEntry = await member(
      Platform.loadConfig({ ...NODES.staging, ...CREDENTIAL_ENV }, 'api'),
      logger,
    );
    const local = await subject();
    expect(await local.submit(localEntry)).toMatchObject({ code: 0 });
    expect(await local.row()).toMatchObject({ provider: FAKE_PROVIDER });
    const localAdmin = await admin(Platform.loadConfig({ APP_ENV: env }, 'admin'), logger);
    const corrected = await subject();
    await corrected.seedVerified();
    expect(await corrected.correct(localAdmin)).toMatchObject({ code: 0 });
    expect(await corrected.row()).toMatchObject({ provider: FAKE_PROVIDER });
    expect(fetch).not.toHaveBeenCalled();
    answer('1');
    const live = await subject();
    expect(await live.submit(liveEntry)).toMatchObject({ code: 0 });
    expect(await live.row()).toMatchObject({ provider: PROVIDER });
    expect(fetch).toHaveBeenCalledTimes(1);
  },
);
