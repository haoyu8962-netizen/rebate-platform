import { randomUUID } from 'node:crypto';
import type { DB } from '@couli/db';
import { sql, type Transaction } from 'kysely';
import type { Scene } from '../merge-account/kit.ts';
import { ME } from '../nickname/kit.ts';

export const nickname = '初夏清风';

export function patch(s: Scene) {
  const app = s.kit.app as unknown as {
    inject(request: {
      method: 'PATCH';
      url: string;
      headers: Record<string, string>;
      payload: string;
    }): Promise<{ json<T>(): T }>;
  };
  return app.inject({
    method: 'PATCH',
    url: ME,
    headers: {
      ...s.headers,
      'x-device-id': s.device.id,
      authorization: `Bearer ${s.session.access_token}`,
    },
    payload: JSON.stringify({ nickname }),
  });
}

export function personalize(s: Scene) {
  return s.post('/v1/consents', {
    type: 'personalization',
    version: 1,
    channel: 'privacy_center',
    accepted: false,
    client_at: s.kit.clock.now().toISOString(),
  });
}

export function stage(appId: string, uid: string, done = false) {
  return async (trx: Transaction<DB>) => {
    await sql`UPDATE app.users SET status = ${done ? 'deleted' : 'deleting'},
      deleted_reason = ${done ? 'account_deleted' : null}
      WHERE app_id = ${appId} AND id = ${uid}`.execute(trx);
    await sql`INSERT INTO app.deletion_requests
      (id, app_id, user_id, status, apply_at, cooling_until, processed_at, balance_snapshot_fen)
      VALUES (${randomUUID()}, ${appId}, ${uid}, ${done ? 'done' : 'processing'},
        '2026-10-01T00:00Z', '2026-10-08T00:00Z', ${done ? '2026-10-16T02:00Z' : null}, 0)`.execute(
      trx,
    );
  };
}
