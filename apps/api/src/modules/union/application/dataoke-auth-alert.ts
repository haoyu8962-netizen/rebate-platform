// The alert for a lapsed 大淘客 authorization (BR-ID-24; 大淘客 outer codes 10072 / 10210 / 10211, which
// infra/dataoke/response.ts classifies as site_auth_invalid, the only source of that code).
// The worker reads the Taobao orders, refunds and punishments through 大淘客, over the authorization
// the site owner gave in 大淘客's own console. That is not the one 凑狸's back office renews
// (union_accounts.auth_status / auth_expires_at), so:
// - nothing here touches the account, pauses a window or stops a request: a window keeps failing and
//   being retried by the queue, and goes on by itself once 大淘客 is authorized again;
// - the alert is one error line that names 大淘客's console. union_auth_alerts and the UNION_AUTH_EXPIRED
//   message are not used: both tell the site owner to re-authorize in 凑狸's back office.
// One alert per account and +08:00 day. It is armed again when the read that raised it (orders,
// refunds or punishments) next gets a page, so a later lapse on the same day alerts again; another
// read succeeding does not arm it. The marks live in this process: a worker restart may repeat the
// day's alert once.
import { accountingDate } from '@couli/domain';
import type { Clock, RootLogger } from '../../platform/index.ts';
import { UnionError, type CallCtx, type UnionAdapter } from '../domain/types.ts';

export interface DataokeAuthAlertDeps {
  readonly clock: Clock;
  readonly logger: Pick<RootLogger, 'error'>;
  /** The union account whose orders the adapter reads (D10-36); null when there is none. */
  readonly account: () => Promise<string | null>;
}

type OrderRead = 'orders' | 'refunds' | 'punishments';

const ACTION =
  '大淘客的淘宝联盟授权已失效，淘宝订单、维权暂时拉不到：请到大淘客个人中心重新授权；' +
  '凑狸后台的【重新授权】是另一份授权，不能恢复';

/**
 * `adapter` with its order, refund and punishment reads alerting as above; their results as is. Only
 * Taobao is read through 大淘客: another platform's adapter is returned itself.
 */
export function withDataokeAuthAlert(
  adapter: UnionAdapter,
  deps: DataokeAuthAlertDeps,
): UnionAdapter {
  if (adapter.platform !== 'taobao') return adapter;
  /** Per App: the last alert (account and day) and the read that raised it. */
  const alerted = new Map<string, { readonly key: string; readonly read: OrderRead }>();

  const alert = async (read: OrderRead, appId: string, error: UnionError): Promise<void> => {
    // A failed lookup must neither hide the alert nor replace the error being reported.
    const account = await deps.account().catch(() => null);
    const key = `${account ?? ''}:${accountingDate(deps.clock.now())}`;
    if (alerted.get(appId)?.key === key) return;
    alerted.set(appId, { key, read });
    deps.logger.error(
      {
        alert: 'P1',
        event: 'dataoke_auth_invalid',
        platform: 'taobao',
        app_id: appId,
        union_account_id: account,
        source: read,
        // Fixed text with the request path and the code only (infra/dataoke/response.ts).
        detail: error.message,
        action: ACTION,
      },
      'dataoke authorization lapsed; re-authorize in the dataoke console',
    );
  };

  const watched = async <T>(read: OrderRead, ctx: CallCtx, call: () => Promise<T>): Promise<T> => {
    let page: T;
    try {
      page = await call();
    } catch (error) {
      if (error instanceof UnionError && error.code === 'site_auth_invalid') {
        await alert(read, ctx.appId, error);
      }
      throw error;
    }
    if (alerted.get(ctx.appId)?.read === read) alerted.delete(ctx.appId);
    return page;
  };

  const { listRefunds, listPunishments } = adapter;
  return {
    ...adapter,
    listOrders: (win, opt, ctx) => watched('orders', ctx, () => adapter.listOrders(win, opt, ctx)),
    ...(listRefunds === undefined
      ? {}
      : {
          listRefunds: (win, ctx, ...opt) =>
            watched('refunds', ctx, () => listRefunds.call(adapter, win, ctx, ...opt)),
        }),
    ...(listPunishments === undefined
      ? {}
      : {
          listPunishments: (win, ctx, ...opt) =>
            watched('punishments', ctx, () => listPunishments.call(adapter, win, ctx, ...opt)),
        }),
  };
}
