import { expect, vi } from 'vitest';
import { READ, type Fixture, type Harness, type HttpApp } from '../auth/kit.ts';
import { advancePastSudoWindow, success } from './kit.ts';

export const TIMEOUT = 120_000;

export async function expectAudit(
  db: Harness['db'],
  appId: string,
  action: string,
  actorId: string,
) {
  const rows = await db
    .withSchema('app')
    .selectFrom('audit_logs')
    .select('admin_id')
    .where('app_id', '=', appId)
    .where('action', '=', action)
    .where('admin_id', '=', actorId)
    .execute();
  expect(rows, action).toEqual([{ admin_id: actorId }]);
}

type Advance = (clock: Fixture['clock'], token: string) => Promise<void>;

/** The domain kits own and close the entry. Capture it so the writer's own session can use GET. */
export async function withAdminWindow(run: (advance: Advance) => Promise<void>): Promise<void> {
  const bootstrap = (await import(
    new URL('../../../../apps/api/src/bootstrap.ts', import.meta.url).href
  )) as {
    createHttpApp(entry: string, overrides?: unknown): Promise<HttpApp>;
  };
  const create = vi.spyOn(bootstrap, 'createHttpApp');
  try {
    await run(async (clock, token) => {
      const entry = create.mock.results.at(-1);
      expect(entry?.type).toBe('return');
      const app = await (entry!.value as Promise<HttpApp>);
      await advancePastSudoWindow(clock, async () => {
        const response = await app.inject({
          method: 'GET',
          url: READ,
          remoteAddress: '127.0.0.1',
          headers: { authorization: `Bearer ${token}` },
        });
        success(response);
        return response;
      });
    });
  } finally {
    create.mockRestore();
  }
}
