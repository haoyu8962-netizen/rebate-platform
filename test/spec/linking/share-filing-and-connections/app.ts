import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { destroyDb } from '@couli/db';
import { vi } from 'vitest';
import type { TokenService } from '../../../../apps/api/src/modules/identity/application/access-tokens.ts';
import { createSession } from '../../../../apps/api/src/modules/identity/application/sessions.ts';
import { TOKEN_SERVICE } from '../../../../apps/api/src/modules/identity/application/tokens.ts';
import { installSecretContext } from '../../../../apps/api/src/modules/identity/domain/device.ts';
import {
  FIELD_CRYPTO,
  createRootLogger,
  loadConfig,
  loadConnectionConfig,
  type ConnectionConfig,
  type DbHandles,
  type FieldCrypto,
  type FixedClock,
} from '../../../../apps/api/src/modules/platform/index.ts';
import {
  LocalKeyProvider,
  createWrappedKeyring,
} from '../../../../apps/api/src/modules/platform/crypto/index.ts';
import {
  DemoUnionAdapter,
  type UnionTransport,
} from '../../../../apps/api/src/modules/union/index.ts';
import { removeDirectory, temporaryDirectory } from '../../union/jd-live-wiring/kit.ts';
import {
  sharesHarness,
  type InjectResponse,
  type Provisioning,
  type Sharer,
  type SharesHarness,
} from '../shares/kit.ts';
import { requestPool, type Route } from './pool.ts';
import { configureRegistry } from './upstream.ts';

interface Server {
  init(): Promise<unknown>;
  close(): Promise<unknown>;
  get<T>(token: symbol): T;
  inject(request: {
    method: 'POST' | 'GET';
    url: string;
    headers: Record<string, string>;
    remoteAddress: string;
    payload?: string;
  }): Promise<InjectResponse>;
}

const logger = createRootLogger({ level: 'silent', entry: 'api', appEnv: 'test' });
const bootstrap = new URL('../../../../apps/api/src/bootstrap.ts', import.meta.url);
interface Bootstrap {
  createHttpApp(
    entry: 'api',
    options: {
      config: ReturnType<typeof loadConfig>;
      clock: FixedClock;
      logger: typeof logger;
      dbHandles: DbHandles;
      redisUrl: ConnectionConfig['redisUrl'];
    },
  ): Promise<Server>;
}

async function client(h: SharesHarness, server: Server, appId: string, user: Sharer) {
  const { uid, attrCode } = user;
  const deviceId = randomUUID();
  const secret = randomBytes(32).toString('hex');
  const crypto = server.get<FieldCrypto>(FIELD_CRYPTO);
  const db = h.db();
  const session = await db.transaction().execute(async (trx) => {
    await trx
      .insertInto('devices')
      .values({
        id: deviceId,
        app_id: appId,
        device_hash: createHash('sha256').update(deviceId).digest('hex'),
        id_source: 'idfv',
        install_secret_cipher: Buffer.from(crypto.encrypt(secret, installSecretContext(deviceId))),
        platform: 'ios',
        app_version: '2.0.0',
        last_seen_at: h.clock.now(),
      })
      .execute();
    return createSession(
      trx,
      { uid, app_id: appId, device_id: deviceId, scp: 'full' },
      { clock: h.clock, tokens: server.get<TokenService>(TOKEN_SERVICE) },
    );
  });
  const remoteAddress = '10.6.12.10';
  const headers = {
    'x-app-id': appId,
    'x-platform': 'ios',
    'x-app-version': '2.0.0',
    'x-channel': 'official',
    'x-device-id': deviceId,
    authorization: `Bearer ${session.access_token}`,
  };
  function post(url: string, body: object, key: string) {
    const payload = JSON.stringify(body);
    const timestamp = String(Math.floor(h.clock.now().getTime() / 1000));
    const nonce = randomBytes(16).toString('hex');
    const digest = createHash('sha256').update(payload).digest('hex');
    const sign = createHmac('sha256', secret)
      .update(['POST', url, timestamp, nonce, digest].join('\n'))
      .digest('hex');
    return server.inject({
      method: 'POST',
      url,
      payload,
      remoteAddress,
      headers: {
        ...headers,
        'content-type': 'application/json',
        'x-timestamp': timestamp,
        'x-nonce': nonce,
        'x-sign': sign,
        'x-trace-id': randomUUID(),
        'idempotency-key': key,
      },
    });
  }
  function authUrl() {
    return server.inject({
      method: 'GET',
      url: '/v1/unions/pdd/auth-url?installed=false',
      remoteAddress,
      headers: { ...headers, 'x-trace-id': randomUUID() },
    });
  }
  return { uid, attrCode, deviceId, post, authUrl };
}

type Client = Awaited<ReturnType<typeof client>>;
interface Run {
  route: Route;
  count: number;
  max: number;
  appId: string;
  users: Sharer[];
  transport?: UnionTransport;
}

// shares 的应用只用于准备租户和观察结果。每个场景单独启动待测应用，首个请求前直接写入会话。
export function environment(provision: Provisioning) {
  let url: string;
  let redis: string;
  const h = sharesHarness({
    async createTestDatabase() {
      const database = await provision.createTestDatabase();
      url = database.urlFor('couli_app');
      return database;
    },
    async acquireTestRedis() {
      const instance = await provision.acquireTestRedis();
      redis = instance.url;
      return instance;
    },
  });

  async function run(
    options: Run,
    check: (clients: Client[], available: () => Promise<void>) => Promise<void>,
  ) {
    const { route, count, max, appId, users, transport } = options;
    const directory = await temporaryDirectory();
    const pool = requestPool(url, max, count, route);
    let restore: (() => void) | undefined;
    let server: Server | undefined;
    try {
      const master = randomBytes(32);
      const masterFile = join(directory, 'synthetic-master.hex');
      const keyFile = join(directory, 'synthetic-ring.json');
      const ring = await createWrappedKeyring(new LocalKeyProvider(master));
      writeFileSync(masterFile, master.toString('hex'), { mode: 0o600 });
      writeFileSync(keyFile, JSON.stringify(ring), { mode: 0o600 });
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('local transport only')));
      if (transport) restore = configureRegistry(directory, transport);
      if (route === 'shop') {
        Object.defineProperty(DemoUnionAdapter.prototype, 'shopConvertSources', {
          configurable: true,
          value: ['dataoke'],
        });
      }
      const { createHttpApp } = (await import(bootstrap.href)) as Bootstrap;
      const connection = loadConnectionConfig('api', { DATABASE_URL: url, REDIS_URL: redis });
      server = await createHttpApp('api', {
        config: loadConfig({
          APP_ENV: 'test',
          FIELD_KEY_PROVIDER: 'local',
          FIELD_MASTER_KEY_FILE: masterFile,
          FIELD_KEYRING_FILE: keyFile,
        }),
        clock: h.clock,
        logger,
        dbHandles: { db: pool.db, dbRead: null, close: async () => undefined },
        redisUrl: connection.redisUrl,
      });
      await server.init();
      const clients: Client[] = [];
      for (const user of users) clients.push(await client(h, server, appId, user));
      await check(clients, pool.available);
      await pool.available();
    } finally {
      try {
        await server?.close();
      } finally {
        restore?.();
        vi.unstubAllGlobals();
        if (route === 'shop') {
          Reflect.deleteProperty(DemoUnionAdapter.prototype, 'shopConvertSources');
        }
        try {
          await destroyDb(pool.db);
        } finally {
          await removeDirectory(directory);
        }
      }
    }
  }
  return { h, run };
}

export type Environment = ReturnType<typeof environment>;
