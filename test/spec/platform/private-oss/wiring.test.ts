import { expect, it, vi } from 'vitest';
import { copy, credential, get, put, screenshot, setup, sheet, unavailable } from './kit.ts';
import { loadConfig } from '../../../../apps/api/src/modules/platform/config/index.ts';
import {
  EXPORT_STORE,
  type ExportStore,
} from '../../../../apps/api/src/modules/platform/export-store/index.ts';
import type { ImportStore } from '../../../../apps/api/src/modules/platform/import-store/index.ts';
import { HjyIgnoreEvidenceStore } from '../../../../apps/api/src/modules/union/infra/hjy-ignore-evidence-store.ts';
import { fixture } from '../export-store/kit.ts';
import { ENTRIES, list, record, services } from '../../infra/staging/kit.ts';

interface Factory {
  provide: unknown;
  inject: unknown[];
  useFactory(...dependencies: unknown[]): unknown;
}

interface Entry {
  imports: { providers?: Factory[] }[];
}

interface WorkerOptions {
  rightsImports(assembly: object): { store: ImportStore } | undefined;
}

const src = new URL('../../../../apps/api/src/', import.meta.url);

// 只取入口实际注册的工厂，按注入标识传参，不启动进程或创建数据库、队列连接。
async function entry(name: 'admin' | 'api' | 'worker') {
  const { AppModule } = (await import(new URL('app.module.ts', src).href)) as {
    AppModule: { forEntry(options: object): Entry };
  };
  const platform = (await import(new URL('modules/platform/index.ts', src).href)) as Record<
    string,
    symbol
  >;
  const oss = setup();
  const { clock, logger } = fixture('staging');
  const config = {
    ...loadConfig({ APP_ENV: 'test' }),
    appEnv: 'staging',
    privateOss: oss,
    mediaOss: { ...oss, bucket: 'public-media' },
  };
  const root = AppModule.forEntry({ entry: name, clock, logger, config });
  const db = {};
  const values = new Map<unknown, unknown>([
    [platform.CLOCK, clock],
    [platform.ROOT_LOGGER, logger],
    [platform.APP_CONFIG, config],
    [platform.FIELD_CRYPTO, {}],
  ]);
  if (name === 'admin') {
    values.set(platform.DB, db);
    values.set(platform.JOB_QUEUE, {});
  }
  function build<T>(token: unknown): T {
    const providers = root.imports.flatMap((module) => module.providers ?? []);
    const factory = providers.find((p) => p.provide === token);
    expect(factory?.useFactory).toBeTypeOf('function');
    const args = factory!.inject.map((dep) =>
      values.get(typeof dep === 'object' && dep !== null && 'token' in dep ? dep.token : dep),
    );
    return factory!.useFactory(...args) as T;
  }
  return { oss, build, assembly: { db, clock, logger, events: { publish: vi.fn() } } };
}

it.each(['admin', 'api', 'worker'] as const)(
  '[AC-B1-30e#22] %s 全局导出与后台联盟截图使用 privateOss，不能用 mediaOss',
  async (name) => {
    const { oss, build } = await entry(name);
    const exports = build<ExportStore>(EXPORT_STORE);
    expect(await exports.put(copy).catch(unavailable)).toBeUndefined();
    expect(put).toHaveBeenCalledExactlyOnceWith(oss, credential, {
      ...copy,
      key: `exports/${copy.key}`,
    });
    if (name === 'admin') {
      put.mockClear();
      const evidence = build<HjyIgnoreEvidenceStore>(HjyIgnoreEvidenceStore);
      expect(await evidence.put(screenshot).catch(unavailable)).toBeUndefined();
      expect(put).toHaveBeenCalledExactlyOnceWith(oss, credential, {
        ...screenshot,
        key: `evidence/${screenshot.key}`,
      });
    }
  },
);

it('[AC-B1-30e#23] 订单后台上传导入文件使用入口私有桶', async () => {
  const { ADMIN_RIGHTS_IMPORTS } = (await import(
    new URL('modules/orders/http/admin/rights-imports.controller.ts', src).href
  )) as { ADMIN_RIGHTS_IMPORTS: symbol };
  const { oss, build } = await entry('admin');
  const deps = build<{ store: ImportStore }>(ADMIN_RIGHTS_IMPORTS);
  expect(deps?.store).toBeDefined();
  expect(await deps.store.put(sheet).catch(unavailable)).toBeUndefined();
  expect(put).toHaveBeenCalledExactlyOnceWith(oss, credential, {
    ...sheet,
    key: `imports/${sheet.key}`,
  });
});

it('[AC-B1-30e#24] worker 的导入任务从同一私有桶及 imports 路径取回文件', async () => {
  const { OrdersModule, orderSyncToken } = (await import(
    new URL('modules/orders/index.ts', src).href
  )) as {
    OrdersModule: { forWorker(options: WorkerOptions): unknown };
    orderSyncToken(): symbol;
  };
  const spy = vi.spyOn(OrdersModule, 'forWorker');
  try {
    const { oss, build, assembly } = await entry('worker');
    // 让入口注入配置、时钟与字段加密端口；不提供队列，运行体不会注册任务。
    build(orderSyncToken());
    expect(spy).toHaveBeenCalledOnce();
    const deps = spy.mock.calls[0]![0].rightsImports(assembly);
    expect(deps?.store).toBeDefined();
    expect(await deps!.store.get(sheet.key).catch(unavailable)).toEqual(sheet.bytes);
    expect(get).toHaveBeenCalledExactlyOnceWith(oss, credential, `imports/${sheet.key}`);
  } finally {
    spy.mockRestore();
  }
});

it('[AC-B1-30e#25] staging 只给 api、admin 和 worker 只读挂载可缺的私有凭据目录', () => {
  const all = services();
  const recipients: string[] = [];
  for (const name of ENTRIES) {
    for (const volume of list(record(all[name])['volumes'] ?? [])) {
      const [source, target] =
        typeof volume === 'string'
          ? volume.split(':')
          : [record(volume)['source'], record(volume)['target']];
      if (![source, target].some((path) => String(path).includes('couli-private-files'))) continue;
      recipients.push(name);
      expect(volume).toMatchObject({
        type: 'bind',
        source: '/etc/couli-private-files',
        target: '/run/couli-private-files',
        read_only: true,
        bind: { create_host_path: true },
      });
    }
  }
  expect(recipients.sort()).toEqual(['admin', 'api', 'worker']);
});
