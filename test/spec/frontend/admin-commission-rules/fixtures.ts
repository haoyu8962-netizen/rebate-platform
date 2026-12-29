import type { PermissionSnapshot } from '../../../../apps/admin/src/providers/access-control/index.ts';
import { ADMIN_PERMISSIONS } from '../../../../apps/api/src/modules/admin/domain/permissions.gen.ts';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';

export type Version = Schema<'AdminCommissionRuleVersion'>;
export const BASE = 'https://admin.example.invalid';
export const MENU = 'commission-rules';
export const LIST = '/admin/v1/commission-rules';
export const TRACE = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f5a6b';
export const NOW = '2026-03-24T00:00:00+08:00';
export const AFTER_V3 = '2026-04-02T00:00:00+08:00';
export const DRAFTER = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7b01';
export const PUBLISHER = '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f7b02';

function id(number: number): string {
  return '0199a3b4-5c6d-7e8f-9a0b-' + number.toString(16).padStart(12, '0');
}

type TimedVersion = Version & { effective_from: string };

export function version(number: number, overrides: Partial<TimedVersion> = {}): TimedVersion {
  return {
    rule_version_id: id(number),
    version_no: number,
    note: null,
    status: 'published',
    effective_from: '2026-03-01T00:00:00+08:00',
    base_version_id: id(1),
    indirect_enabled: false,
    drafter_id: DRAFTER,
    publisher_id: PUBLISHER,
    created_at: '2026-02-20T08:20:31+08:00',
    published_at: '2026-02-21T12:45:12+08:00',
    revoked_at: null,
    in_effect: false,
    ...overrides,
  };
}

export const v1 = version(1, {
  effective_from: '2026-02-01T00:00:00+08:00',
  created_at: '2026-01-01T00:00:00+08:00',
  published_at: '2026-01-01T00:00:00+08:00',
  base_version_id: null,
  drafter_id: null,
  publisher_id: null,
});
export const v2 = version(2, { in_effect: true });
export const v3 = version(3, {
  effective_from: '2026-04-01T00:00:00+08:00',
  base_version_id: v2.rule_version_id,
  created_at: '2026-03-02T08:28:19+08:00',
  published_at: '2026-03-03T06:54:32+08:00',
});
export const v4 = version(4, {
  status: 'draft',
  effective_from: '2026-05-01T07:08:09+08:00',
  base_version_id: v3.rule_version_id,
  note: '十一月调整',
  indirect_enabled: true,
  created_at: '2026-03-12T07:08:09+08:00',
  publisher_id: null,
  published_at: null,
});
export const v5 = version(5, {
  status: 'revoked',
  effective_from: '2026-04-15T00:00:00+08:00',
  base_version_id: v3.rule_version_id,
  created_at: '2026-03-13T08:22:16+08:00',
  published_at: '2026-03-14T09:12:35+08:00',
  revoked_at: '2026-03-18T10:11:12+08:00',
});
export const v6 = version(6, {
  effective_from: '2026-05-02T00:00:00+08:00',
  base_version_id: v3.rule_version_id,
  created_at: '2026-03-19T09:15:15+08:00',
  published_at: '2026-03-20T11:12:13+08:00',
});
export const VERSIONS = [v1, v2, v3, v4, v5];

const platforms = ['taobao', 'jd', 'pdd'] as const;
const levels = ['L1', 'L2', 'L3'] as const;
const orderTypes = ['self', 'share'] as const;

export const V4_RULES = platforms.flatMap((platform, platformIndex) =>
  orderTypes.flatMap((order_type, orderIndex) =>
    levels.map((level, levelIndex) => {
      const index = (platformIndex * orderTypes.length + orderIndex) * levels.length + levelIndex;
      return {
        platform,
        level,
        order_type,
        r_own_bp: 2117 + index * 23,
        r_direct_bp: 831 + index * 17,
        r_indirect_bp: 205 + index * 13,
      } satisfies Schema<'AdminCommissionRule'>;
    }),
  ),
);

const v4Reserves = { taobao: 1234, jd: 500, pdd: 5 };

function detail(item: Version): Schema<'AdminCommissionRuleVersionDetail'> {
  if (item.rule_version_id === v4.rule_version_id) {
    return {
      ...item,
      reserves: platforms.map((platform) => ({ platform, reserve_bp: v4Reserves[platform] })),
      // Scramble the response so the matrix must use the platform, level and order type.
      rules: V4_RULES.map((_, index) => V4_RULES[(index * 7 + 5) % V4_RULES.length]!),
    };
  }
  return {
    ...item,
    reserves: platforms.map((platform) => ({
      platform,
      reserve_bp: platform === 'taobao' ? 1000 : 0,
    })),
    rules: platforms.flatMap((platform) =>
      orderTypes.flatMap((order_type) =>
        levels.map((level) => ({
          platform,
          level,
          order_type,
          r_own_bp: 5000,
          r_direct_bp: 1000,
          r_indirect_bp: item.indirect_enabled ? 500 : 0,
        })),
      ),
    ),
  };
}

export function detailRoute(item: Version): string {
  return MENU + '/' + item.rule_version_id;
}

export function detailPath(item: Version): string {
  return LIST + '/' + item.rule_version_id;
}

export function revokePath(item: Version): string {
  return detailPath(item) + '/revoke';
}

export function revoked(item: Version): Version {
  return { ...item, status: 'revoked', revoked_at: NOW, in_effect: false };
}

function ok<T>(data: T): { code: 0; msg: string; data: T; trace_id: string } {
  return { code: 0, msg: '', data, trace_id: TRACE };
}

export function detailReply(item: Version): Response {
  const body: Schema<'AdminCommissionRuleVersionDetailResponse'> = ok(detail(item));
  return Response.json(body);
}

const messages = {
  10403: '没有权限',
  20001: '参数错误',
  20902: '状态已变化，请刷新后重试',
  50001: '服务器内部错误',
};

export function error(status: number, code: keyof typeof messages, data: unknown = null): Response {
  return Response.json({ code, msg: messages[code], data, trace_id: TRACE }, { status });
}

export function missingVersion(): Response {
  return error(400, 20001, { fields: ['rule_version_id'] });
}

export function conflict(reason?: 'already_effective'): Response {
  return error(409, 20902, {
    resource: 'commission_rule_version',
    ...(reason === undefined ? {} : { reason }),
  });
}

export interface RequestLog {
  readonly method: string;
  readonly path: string;
  readonly query: URLSearchParams;
  readonly headers: Headers;
  readonly body: string | null;
}

type Reply = () => Response | Promise<Response | undefined>;
interface Override {
  readonly matches: (request: RequestLog) => boolean;
  readonly reply: Reply;
}

export const operator: PermissionSnapshot = { isSuper: false, permissions: ['config.business'] };

// 同一组测试权限重复挂载时沿用同一账号，避免不同账号共用未知标记。
const accounts = new Map<string, readonly [number, string]>([
  ['config.business', [101, 'commission-operator']],
  ['fund.view', [102, 'commission-finance']],
  ['content.page', [103, 'commission-content']],
  ['super', [104, 'commission-super']],
  ['config.business,fund.view', [105, 'commission-combined']],
]);

function adminMe(snapshot: PermissionSnapshot): Schema<'AdminMe'> {
  const profile = snapshot.isSuper ? 'super' : [...snapshot.permissions].sort().join(',');
  const [number, username] = accounts.get(profile) ?? ([106, 'commission-other'] as const);
  return {
    admin_id: id(number),
    username,
    display_name: '小狸',
    is_super: snapshot.isSuper,
    verify_phone_masked: null,
    permissions: ADMIN_PERMISSIONS.permissions
      .filter(({ key }) => snapshot.isSuper || snapshot.permissions.includes(key))
      .map(({ key, step_up_tier, operations }) => ({
        key,
        step_up_tier,
        step_up_operations: [...operations],
      })),
  };
}

export function createServer(initial: readonly Version[] = VERSIONS) {
  const versions = new Map(initial.map((item) => [item.rule_version_id, item]));
  const requests: RequestLog[] = [];
  const overrides: Override[] = [];
  const unexpected: RequestLog[] = [];
  let me = adminMe(operator);

  function setAccount(snapshot: PermissionSnapshot) {
    me = adminMe(snapshot);
    return { username: me.username, displayName: me.display_name ?? me.username };
  }

  function put(item: Version): void {
    versions.set(item.rule_version_id, item);
  }

  function remove(item: Version): void {
    versions.delete(item.rule_version_id);
  }

  function reads(path: string): RequestLog[] {
    return requests.filter((request) => request.method === 'GET' && request.path === path);
  }

  function listReads(status: Version['status'] | null = null, page = 1, size = 20): RequestLog[] {
    return reads(LIST).filter(
      ({ query }) =>
        query.get('status') === status &&
        query.get('page') === String(page) &&
        query.get('page_size') === String(size),
    );
  }

  function once(
    method: string,
    path: string,
    reply: Reply,
    filter: (request: RequestLog) => boolean = () => true,
  ): void {
    overrides.push({
      matches: (request) => request.method === method && request.path === path && filter(request),
      reply,
    });
  }

  function holdNextWrite(method: 'POST' | 'DELETE', path: string): () => void {
    const gate = Promise.withResolvers<undefined>();
    once(method, path, () => gate.promise);
    return () => gate.resolve(undefined);
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    // 登录守卫的公共读取，不计入页面请求或意外请求。
    if (request.method === 'GET' && url.pathname === '/admin/v1/me/permissions') {
      const body: Schema<'AdminMeResponse'> = ok(me);
      return Response.json(body);
    }
    const log: RequestLog = {
      method: request.method,
      path: url.pathname,
      query: url.searchParams,
      headers: new Headers(request.headers),
      body: request.body === null ? null : await request.text(),
    };
    requests.push(log);

    const index = overrides.findIndex(({ matches }) => matches(log));
    const override = index < 0 ? undefined : overrides.splice(index, 1)[0];
    if (override !== undefined) {
      const reply = await override.reply();
      if (reply !== undefined) return reply;
    }

    if (log.method === 'GET' && log.path === LIST) {
      const page = Number(log.query.get('page') ?? 1);
      const page_size = Number(log.query.get('page_size') ?? 20);
      const status = log.query.get('status');
      const invalid = [
        ...(Number.isInteger(page) && page >= 1 && page <= 200 ? [] : ['page']),
        ...(Number.isInteger(page_size) && page_size >= 1 && page_size <= 200 ? [] : ['page_size']),
        ...(status === null || ['draft', 'published', 'revoked'].includes(status)
          ? []
          : ['status']),
      ];
      if (invalid.length > 0) return error(400, 20001, { fields: invalid });
      const rows = [...versions.values()]
        .filter((item) => status === null || item.status === status)
        .sort((left, right) => Date.parse(right.created_at) - Date.parse(left.created_at));
      const offset = (page - 1) * page_size;
      const body: Schema<'AdminCommissionRuleVersionListResponse'> = ok({
        items: rows.slice(offset, offset + page_size),
        page,
        page_size,
        total: rows.length,
      });
      return Response.json(body);
    }

    const match = /^\/admin\/v1\/commission-rules\/([^/]+)(\/revoke)?$/.exec(log.path);
    if (match !== null) {
      const item = versions.get(decodeURIComponent(match[1]!));
      const revoke = match[2] !== undefined;
      if (log.method === 'GET' && !revoke) {
        return item === undefined ? missingVersion() : detailReply(item);
      }
      if (log.method === 'POST' && revoke) {
        if (item === undefined) return missingVersion();
        if (item.status !== 'published') return conflict();
        if (item.in_effect || Date.parse(item.effective_from ?? '') <= Date.parse(NOW)) {
          return conflict('already_effective');
        }
        const updated = revoked(item);
        put(updated);
        const body: Schema<'AdminCommissionRuleVersionResponse'> = ok(updated);
        return Response.json(body);
      }
      if (log.method === 'DELETE' && !revoke) {
        if (item === undefined) return missingVersion();
        if (item.status !== 'draft') return conflict();
        remove(item);
        const body: Schema<'AdminCommissionRuleDeletedResponse'> = ok({
          rule_version_id: item.rule_version_id,
          deleted_at: NOW,
        });
        return Response.json(body);
      }
    }

    unexpected.push(log);
    return error(500, 50001);
  };

  return {
    fetch,
    setAccount,
    requests,
    reads,
    listReads,
    once,
    holdNextWrite,
    put,
    remove,
    unexpected,
    writes: () => requests.filter(({ method }) => method === 'POST' || method === 'DELETE'),
  };
}

export type Server = ReturnType<typeof createServer>;
