import { expect, it, vi } from 'vitest';
import {
  UNION_REGISTRY,
  UnionModule,
} from '../../../../apps/api/src/modules/union/union.module.ts';
import { clock, configured, endpoints, observePdd } from '../pdd-live-wiring/kit.ts';
import { CUSTOM } from '../pdd-query-identity/kit.ts';
import { modes, privateFree, success } from './kit.ts';

vi.mock('../../../../apps/api/src/modules/platform/config/pdd-startup.ts', async (original) => ({
  ...(await original<
    typeof import('../../../../apps/api/src/modules/platform/config/pdd-startup.ts')
  >()),
  openPddCredentials: vi.fn(async () => async () => ({
    clientId: 'synthetic-client',
    clientSecret: 'fake-key',
  })),
}));

// 抓 live 日志将汇总告警当未知错误处理、漏记数量或重复输出。
it('[AC-B1-38c#21] 外单坏行汇总只写一条 warn，带数量、平台和接口名', async () => {
  const observed = observePdd();
  try {
    const warn = vi.fn();
    const logger = { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn(), child: () => logger };
    const config = { ...configured('synthetic-unused-file'), pddQueryCustomParameters: CUSTOM };
    const provider = UnionModule.forRoot().providers?.find(
      (p) => typeof p === 'object' && 'provide' in p && p.provide === UNION_REGISTRY,
    );
    expect(provider).toBeDefined();
    const factory = (provider as { useFactory: (...args: unknown[]) => unknown }).useFactory;
    await success(async () => factory(endpoints(), config, clock, logger));
    const hook = observed.constructor.mock.calls[0]?.[0].warn;
    expect(hook).toBeTypeOf('function');
    warn.mockClear();
    const event = 'pdd_order_foreign_slot';
    const method = modes[0].method;
    const warning = { event, error_code: event, type: method, platform: 'pdd', count: 7 };
    await success(async () => (hook as unknown as (value: typeof warning) => void)(warning));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toMatchObject({ event, platform: 'pdd', method, count: 7 });
    privateFree(warn.mock.calls);
  } finally {
    vi.restoreAllMocks();
  }
});
