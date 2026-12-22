import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createGovernor, unionPolicy } from '../../platform/index.ts';
import {
  UNION_CALL_READS,
  UnionModule,
  createTaobaoPriceSettings,
  type UnionCallReads,
  type UnionModuleOptions,
} from '../../union/index.ts';
import {
  inOpenReads,
  openScopedConfig,
  openScopedReader,
  withOpenReads,
} from './link-open-reads.ts';

// B1-06zq: the wait itself is union's (archive.test.ts); here only where withOpenReads puts it.
const archives = vi.hoisted(() => ({ log: [] as string[] }));
vi.mock('../../union/index.ts', async (importOriginal) => {
  const union = await importOriginal<typeof import('../../union/index.ts')>();
  return {
    ...union,
    withArchivesAfter: async <T>(run: () => Promise<T>): Promise<T> => {
      archives.log.push('archives collected');
      try {
        return await union.withArchivesAfter(run);
      } finally {
        archives.log.push('archives waited for');
      }
    },
  };
});

describe('link-open-reads (B2-03d)', () => {
  it('[AC-B2-03d] inOpenReads is true only inside an open, both while pre-reading and locked', async () => {
    expect(inOpenReads()).toBe(false);
    const seen: boolean[] = [];
    await withOpenReads(
      async () => {
        seen.push(inOpenReads());
      },
      async () => {
        seen.push(inOpenReads());
      },
    );
    expect(seen).toEqual([true, true]);
    expect(inOpenReads()).toBe(false);
  });

  it('[AC-B2-03d] a load sees the scope it was started in', async () => {
    const reader = {};
    const load = async () => inOpenReads();
    expect(await openScopedReader(reader, 'k', 'flag', load)).toBe(false);
    await withOpenReads(
      async () => {
        expect(await openScopedReader(reader, 'k', 'flag', load)).toBe(true);
      },
      async () => {
        expect(await openScopedReader(reader, 'k', 'flag', load)).toBe(true);
      },
    );
  });
});

/** A scheduler's sleep whose back-off ends at once and whose 3 s time limit never comes. */
const idleUnlessBackoff = (ms: number): Promise<void> =>
  ms >= 3000 ? new Promise(() => undefined) : Promise.resolve();

describe('a pre-read that failed (B1-06zq)', () => {
  it('[AC-B1-06zq-UNIT#19] is read again while pre-reading; what then succeeded is kept for the run', async () => {
    const reader = {};
    const failed = new Error('synthetic: read failed once');
    const load = vi.fn(async () => 'value').mockRejectedValueOnce(failed);
    const read = () => openScopedReader(reader, 'k', 'config', load);
    await withOpenReads(
      async () => {
        // Asked for together they share one read; only a later ask reads again.
        expect(await Promise.allSettled([read(), read()])).toEqual([
          { status: 'rejected', reason: failed },
          { status: 'rejected', reason: failed },
        ]);
        expect(load).toHaveBeenCalledTimes(1);
        expect(await read()).toBe('value');
        expect(await read()).toBe('value');
      },
      async () => {
        expect(await read()).toBe('value');
      },
    );
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('[AC-B1-06zq-UNIT#20] is not read again once locked: the run meets the last failure', async () => {
    const reader = {};
    const errors = [new Error('synthetic: first'), new Error('synthetic: second')];
    const load = vi
      .fn(async () => 'value')
      .mockRejectedValueOnce(errors[0])
      .mockRejectedValueOnce(errors[1]);
    const read = () => openScopedReader(reader, 'k', 'config', load);
    await withOpenReads(
      async () => {
        // A caller that retries in its own catch, the tightest a retry can be.
        await expect(read().catch(() => read())).rejects.toBe(errors[1]);
      },
      async () => {
        await expect(read()).rejects.toBe(errors[1]);
        await expect(read()).rejects.toBe(errors[1]);
      },
    );
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('[AC-B1-06zq-UNIT#21] a governed union read retried while pre-reading gets a fresh read', async () => {
    const reader = {};
    const load = vi
      .fn(async () => 'sku')
      .mockRejectedValueOnce(new Error('synthetic: store unavailable'));
    const governor = createGovernor('unit:union', unionPolicy('online'), {
      scheduler: { now: () => 0, sleep: idleUnlessBackoff },
    });
    const getItem = () =>
      governor.call(async () => `item by ${await openScopedReader(reader, 'k', 'mode', load)}`, {
        kind: 'idempotent_read',
        purpose: 'online',
      });
    await withOpenReads(
      async () => {
        expect(await getItem()).toBe('item by sku');
      },
      async () => {
        expect(await getItem()).toBe('item by sku');
      },
    );
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('withOpenReads and the raw payload archives (B1-06zq)', () => {
  beforeEach(() => {
    archives.log.length = 0;
  });

  it('[AC-B1-06zq-UNIT#6] the run alone is inside the archive wait, whether it answers or throws', async () => {
    const prepare = async () => void archives.log.push('prepared');
    const answer = await withOpenReads(prepare, async () => {
      archives.log.push('ran');
      return 'answer';
    });
    const order = ['prepared', 'archives collected', 'ran', 'archives waited for'];
    expect(answer).toBe('answer');
    expect(archives.log).toEqual(order);

    archives.log.length = 0;
    const refused = new Error('synthetic: rolled back');
    await expect(
      withOpenReads(prepare, async () => {
        archives.log.push('ran');
        throw refused;
      }),
    ).rejects.toBe(refused);
    expect(archives.log).toEqual(order);
  });
});

describe('the taobao price settings of a union call (B1-06zq, BR-PRICE-02)', () => {
  const APP = 'synthetic-app';
  const STORED: Readonly<Record<string, string | string[]>> = {
    'price.taobao.member_title_keywords': ['合成会员'],
    'price.taobao.coupon_titles': ['合成券'],
    'price.taobao.discount_titles': ['合成直降'],
    'price.taobao.unknown_promo': 'count',
    'price.taobao.basis': 'coupon_only',
  };
  const OPTIONS = {
    member_title_keywords: ['合成会员'],
    coupon_titles: ['合成券'],
    discount_titles: ['合成直降'],
    unknown_promo: 'count',
    basis: 'coupon_only',
  };

  interface FactoryProvider {
    readonly provide: unknown;
    readonly useFactory?: (...args: unknown[]) => unknown;
  }

  /** union's own UNION_CALL_READS and the settings reader its adapters map prices with. */
  function setup(failing?: { readonly key: string; readonly error: Error }) {
    const configValue = vi.fn(async (_appId: string, key: string) => {
      if (key === failing?.key) throw failing.error;
      return { value: STORED[key] ?? null, version: 1 };
    });
    const config = openScopedConfig({ configValue });
    const options: UnionModuleOptions = { config: () => config, readScope: openScopedReader };
    const providers = (UnionModule.forRoot(undefined, options).providers ??
      []) as unknown as readonly FactoryProvider[];
    const logger = { warn: vi.fn() };
    // The configuration port is built by its own provider, the only one with a description of it.
    const build = (match: (token: unknown) => boolean, ...args: unknown[]): unknown => {
      const factory = providers.find(({ provide }) => match(provide))?.useFactory;
      if (factory === undefined) throw new Error('unit: union provider missing');
      return factory(...args);
    };
    build((token) => String(token) === 'Symbol(UNION_TAOBAO_PRICE_CONFIG)', {}, {});
    const reads = build((token) => token === UNION_CALL_READS, logger) as UnionCallReads;
    return { configValue, logger, reads, settings: createTaobaoPriceSettings({ config, logger }) };
  }

  it('[AC-B1-06zq-UNIT#7] all of them are read before the transaction; inside it none is, for this app only', async () => {
    const { configValue, logger, reads, settings } = setup();
    await withOpenReads(
      () => reads.prepare({ appId: APP, platform: 'taobao' }),
      async () => {
        const wanted = Object.keys(STORED).map((key) => [APP, key]);
        expect([...configValue.mock.calls].sort()).toEqual(wanted.sort());
        configValue.mockClear();
        expect(await settings.read(APP)).toEqual(OPTIONS);
        expect(await settings.read(APP)).toEqual(OPTIONS);
        expect(logger.warn).not.toHaveBeenCalled();

        // Another app's settings were not read ahead: its keys fail closed, never this app's values.
        expect(await settings.read('another-app')).toEqual({});
        expect(logger.warn).toHaveBeenCalledTimes(5);
        expect(configValue).not.toHaveBeenCalled();
      },
    );
  });

  it('[AC-B1-06zq-UNIT#8] one read failing does not fail the preparation; the call using it meets the failure', async () => {
    const key = 'price.taobao.coupon_titles';
    const { configValue, logger, reads, settings } = setup({
      key,
      error: new RangeError('synthetic: store unavailable'),
    });
    let ran = false;
    await withOpenReads(
      async () => {
        await expect(reads.prepare({ appId: APP, platform: 'taobao' })).resolves.toBeUndefined();
        expect(logger.warn).not.toHaveBeenCalled();
      },
      async () => {
        ran = true;
        configValue.mockClear();
        const others = Object.entries(OPTIONS).filter(([name]) => name !== 'coupon_titles');
        expect(await settings.read(APP)).toEqual(Object.fromEntries(others));
        expect(logger.warn.mock.calls.map(([fields]) => fields)).toEqual([
          { event: 'TAOBAO_PRICE_CONFIG_READ_FAILED', key, error_class: 'RangeError' },
        ]);
        expect(configValue).not.toHaveBeenCalled();
      },
    );
    expect(ran).toBe(true);
  });
});
