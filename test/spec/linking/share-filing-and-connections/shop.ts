import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import { storeConfig, storeSwitch } from '../convert-off-reason/kit.ts';
import { expectRefused } from '../shares/kit.ts';
import { PATH } from '../shop-open/http-kit.ts';
import type { Environment } from './app.ts';
import { batch } from './pool.ts';

export async function shop(
  { h, run }: Environment,
  max: number,
  count: number,
  mode: 'distinct' | 'same' | 'off' | 'replay' = 'distinct',
) {
  const t = await h.tenant();
  const { appId } = t;
  const db = h.db();
  await storeConfig(db, appId, 'shop.entry.enabled.taobao', true);
  await storeConfig(db, appId, 'shop.entry.source.taobao', 'dataoke');
  if (mode === 'off') await storeSwitch(db, appId, 'taobao', false, 'maintenance');
  const users = [await t.user({ taobao: 'absent' })];
  while (mode !== 'same' && users.length < count) users.push(await t.user({ taobao: 'absent' }));
  const keys = Array.from({ length: count }, () => randomUUID());
  const sessions = () =>
    db.selectFrom('union_auth_sessions').selectAll().where('app_id', '=', appId).execute();
  await run({ route: 'shop', appId, users, count, max }, async (clients, available) => {
    const callers = keys.map((_, i) => clients[mode === 'same' ? 0 : i]!);
    const send = () =>
      batch(callers.map((caller, i) => caller.post(PATH, { platform: 'taobao' }, keys[i]!)));
    const responses = await send();
    await available();
    const rows = await sessions();
    expect(await h.persisted(appId)).toEqual({ links: [], materials: [] });
    if (mode === 'off') {
      const { data } = await expectRefused(responses[0]!, 503, 50301);
      expect(data).toEqual({ platform: 'taobao', reason: 'maintenance' });
      expect(rows).toEqual([]);
      return;
    }
    const issued = new Set<string>();
    for (const [i, response] of responses.entries()) {
      const { data } = await expectRefused(response, 422, 30101);
      expect(data).toMatchObject({ auth_url: expect.any(String), state: expect.any(String) });
      const state = String(data?.['state']);
      expect(new URL(String(data?.['auth_url'])).searchParams.get('state')).toBe(state);
      issued.add(state);
      const row = rows.find((s) => s.state === state);
      expect(row).toMatchObject({
        user_id: callers[i]!.uid,
        device_id: callers[i]!.deviceId,
        platform: 'taobao',
        link_id: null,
        used_at: null,
      });
      expect(row!.expire_at.getTime() - h.clock.now().getTime()).toBe(600_000);
    }
    expect(issued.size).toBe(count);
    expect(rows).toHaveLength(count);
    if (mode === 'replay') {
      const again = await send();
      expect(again[0]!.json()).toEqual(responses[0]!.json());
      expect(await sessions()).toEqual(rows);
    }
  });
}
