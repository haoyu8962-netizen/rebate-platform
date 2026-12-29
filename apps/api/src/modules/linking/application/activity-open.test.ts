// B1-38: unit tests of what the venue entry adds to the open's composition — which lk the venue is
// converted with, and which refusal keeps no link. Synthetic values and an in-memory query stub
// only: no database, no network. Rule tests: test/spec/campaigns/**.
import type { DB } from '@couli/db';
import {
  DummyDriver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler,
  type CompiledQuery,
} from 'kysely';
import { describe, expect, it, vi } from 'vitest';
import { FixedClock, type HandlerResult } from '../../platform/index.ts';
import { UnionError, type ActivityConvertResult, type UnionIdentity } from '../../union/index.ts';
import { createActivityOpen, type ActivityOpenOptions } from './activity-open.ts';

const APP = 'synthetic-app';
const USER = '0199a3b4-5c6d-7000-8000-0000000000e1';
const CAMPAIGN = '0199a3b4-5c6d-7000-8000-0000000000f1';
const NOW = '2032-04-01T00:00:00.000Z';
const VENUE = 'https://venue.example.test/promo';

type Convert = (req: unknown, identity: UnionIdentity) => Promise<ActivityConvertResult>;

/** One jd entry whose link is stored with the lk `stored1`, with the statements it ran. */
async function enter(convertActivity: Convert) {
  const statements: string[] = [];
  const driver = new DummyDriver();
  const connection = await driver.acquireConnection();
  connection.executeQuery = async <Row>(query: CompiledQuery) => {
    statements.push(query.sql);
    const rows = query.sql.startsWith('insert into "links"') ? [{ lk: 'stored1' }] : [];
    return { rows: rows as Row[] };
  };
  driver.acquireConnection = async () => connection;
  const db = new Kysely<DB>({
    dialect: {
      createDriver: () => driver,
      createAdapter: () => new PostgresAdapter(),
      createIntrospector: (handle) => new PostgresIntrospector(handle),
      createQueryCompiler: () => new PostgresQueryCompiler(),
    },
  });
  const warn = vi.fn();
  const service = createActivityOpen({
    db,
    clock: new FixedClock(NOW),
    callerContext: { current: async () => ({ appId: APP, userId: USER, deviceId: null }) },
    attrCodes: { attrCode: async () => 'synth001' },
    config: {
      configValue: async (_appId: string, key: string) =>
        key === 'convert.enabled.jd' ||
        key === 'campaign.open.enabled.jd' ||
        key === 'attr.click_code.jd'
          ? { value: true, version: 1 }
          : null,
    },
    pids: {
      getActivePid: async (query: Record<string, unknown>) => ({
        app_id: query['appId'],
        platform: 'jd',
        pid_scene: query['pidScene'],
        pid: 'synthetic-slot',
        union_account_id: 'synthetic-account',
        status: 'active',
      }),
    },
    registry: { get: () => ({ platform: 'jd', convertActivity }) },
    campaignOf: async () => ({
      campaignId: CAMPAIGN,
      platform: 'jd',
      targetRef: 'synthetic-target',
      startAt: new Date('2032-03-31T00:00:00.000Z'),
      endAt: new Date('2032-04-02T00:00:00.000Z'),
    }),
    idempotency: {
      executeInTransaction: async (
        _request: unknown,
        handler: (trx: unknown) => Promise<HandlerResult>,
      ) => {
        const { status, envelope } = await handler(db);
        return { status, body: JSON.stringify(envelope), source: 'handler' };
      },
    },
    logger: { warn },
    appEnv: 'staging',
    environment: { appEnv: 'staging', apps: undefined, verifiedPaths: {} },
  } as unknown as ActivityOpenOptions);
  try {
    const result = await service.open({
      campaignId: CAMPAIGN,
      body: {},
      idempotencyKey: 'synthetic-key',
      traceId: 'synthetic-trace',
      client: 'h5',
    });
    return { result, statements, warned: JSON.stringify(warn.mock.calls) };
  } finally {
    await db.destroy();
  }
}

describe('the campaign venue entry (B1-38)', () => {
  it('[AC-B1-38-UNIT] the venue is converted with the lk its link was stored with', async () => {
    const convert = vi.fn<Convert>(async () => ({ url: VENUE }));
    const { result, statements } = await enter(convert);
    expect(result).toMatchObject({
      status: 200,
      envelope: { code: 0, data: { jump: { primary: { type: 'h5', value: VENUE } } } },
    });
    expect(convert).toHaveBeenCalledTimes(1);
    expect(convert.mock.calls[0]![1]).toMatchObject({
      subUnionId: 'n_synth001_stored1',
      claims: { appId: APP, promotionSlot: 'synthetic-slot' },
    });
    expect(statements.some((sql) => sql.startsWith('ROLLBACK'))).toBe(false);
    expect(statements.at(-1)).toMatch(/^insert into "link_logs"/);
  });

  it('[AC-B1-38-UNIT] a venue the union refuses is a stored refusal: its link is taken back', async () => {
    const { result, statements } = await enter(() =>
      Promise.reject(new UnionError('item_unavailable', `refused ${VENUE}`, 'jd')),
    );
    expect(result).toMatchObject({
      status: 422,
      envelope: { code: 30149, data: { reason: 'not_convertible' } },
    });
    const inserted = statements.findIndex((sql) => sql.startsWith('insert into "links"'));
    expect(statements[inserted - 1]).toBe('SAVEPOINT activity_open_link');
    expect(statements.at(-1)).toBe('ROLLBACK TO SAVEPOINT activity_open_link');
  });

  it.each([
    ['an upstream failure', () => Promise.reject(new Error(`failed ${VENUE}`))],
    ['an address that is not https', () => Promise.resolve({ url: 'http://venue.example.test/' })],
  ])(
    '[AC-B1-38-UNIT] %s is 50303 (rolled back whole), with no address answered or logged',
    async (_label, convert) => {
      const { result, warned } = await enter(convert);
      expect(result).toMatchObject({ status: 503, envelope: { code: 50303 } });
      expect(JSON.stringify(result)).not.toContain('venue.example.test');
      expect(warned).toContain('linking.activity_open.convert_failed');
      expect(warned).not.toContain('venue.example.test');
    },
  );
});
