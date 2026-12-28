import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import type { PermissionSnapshot } from '../../../../apps/admin/src/providers/access-control/index.ts';
import { BASE_URL, TRACE_ID } from '../admin-data/fixtures.ts';

export { BASE_URL };
export type Version = Schema<'AdminAgreementVersionDetail'>;
export type PublishBody = Schema<'AdminAgreementPublishRequest'>;
export const LIST = '/admin/v1/agreements';
export const VERSIONS = `${LIST}/labor_agreement/versions`;

/** 2026-12-22 10:00 in Beijing. */
export const NOW = Date.parse('2026-12-22T02:00:00Z');

export const PERMITTED: PermissionSnapshot = {
  isSuper: false,
  permissions: ['content.agreement'],
};
/** Sees the 内容管理 menu, but may not manage agreements. */
export const ARTICLE_ONLY: PermissionSnapshot = {
  isSuper: false,
  permissions: ['content.article'],
};

export type Node = {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: Node[];
};
export function paragraph(...content: (string | Node)[]): Node {
  return {
    type: 'paragraph',
    content: content.map((part) =>
      typeof part === 'string' ? { type: 'text', text: part } : part,
    ),
  };
}
export function doc(...content: Node[]): Node {
  return { type: 'doc', content };
}
export const LINK = 'https://docs.example.test/sample';
export function link(text: string, href = LINK): Node {
  return { type: 'text', text, marks: [{ type: 'link', attrs: { href } }] };
}

/** Obvious sample words only: nothing here may read like real terms. */
export function version(number: number, patch: Partial<Version> = {}): Version {
  return {
    type: 'labor_agreement',
    version: number,
    min_version: number,
    requires_resign: true,
    article_id: '0199a3b4-0000-7000-8000-000000000003',
    article_version: number,
    text_sha256: String(number).repeat(64).slice(0, 64),
    url: `https://cdn.example.test/legal/sample-v${String(number)}.html`,
    legal_confirmed_by: `样例法务${String(number)}`,
    legal_confirm_note: `样例说明第${String(number)}次`,
    published_at: new Date(Date.UTC(2026, 9, number, 17, 30)).toISOString(),
    published_by: `0199a3b4-0000-7000-8000-${String(number).padStart(12, '0')}`,
    title: `测试标题${String(number)}`,
    body: JSON.stringify(
      doc(paragraph(`测试文字甲${String(number)}`), paragraph(`测试文字乙${String(number)}`)),
    ),
    ...patch,
  };
}
/** Hand-written expectation of what the apps show of version(number). */
export function plainOf(number: number): string {
  return `测试标题${String(number)}\n\n测试文字甲${String(number)}\n\n测试文字乙${String(number)}`;
}

/** Published by a colleague: signatures from version 1 on stay valid. */
export const KEPT = { min_version: 1, requires_resign: false } as const;

export function ok(data: unknown): Response {
  return Response.json({ code: 0, msg: '', data, trace_id: TRACE_ID });
}
const STATUS: Record<number, number> = {
  10403: 403,
  20902: 409,
  30701: 404,
  42901: 429,
  50001: 500,
};
export function failure(code: number, data: unknown = null): Response {
  return Response.json(
    { code, msg: 'sample refusal', data, trace_id: TRACE_ID },
    { status: STATUS[code] ?? 400, headers: code === 42901 ? { 'Retry-After': '1' } : {} },
  );
}
/** Replies that leave the outcome of a write unknown. */
export const UNKNOWN: Record<string, () => Response> = {
  网络错误: () => {
    throw new TypeError('connection lost');
  },
  'HTTP 500 带 50001': () => failure(50001),
  '回复不是 JSON': () => new Response('<html>sample</html>', { status: 200 }),
};

export interface RequestLog {
  method: string;
  path: string;
  query: Record<string, string>;
  headers: Headers;
  body: unknown;
}
type Reply = (request: RequestLog) => Response | Promise<Response>;

function withoutText(row: Version): Schema<'AdminAgreementVersion'> {
  const rest: Partial<Version> = { ...row };
  delete rest.title;
  delete rest.body;
  return rest as Schema<'AdminAgreementVersion'>;
}

/** Scripted HTTP fake: only the version CAS is real; tests prescribe every other refusal. */
export function createServer(initial: Version[] = []) {
  const state = structuredClone(initial);
  const log: RequestLog[] = [];
  const overrides: { method: string; path: string; reply: Reply }[] = [];
  let pending = 0;
  const latest = () => Math.max(0, ...state.map((row) => row.version));

  function normal(request: RequestLog): Response {
    if (request.method === 'GET' && request.path === LIST) {
      const page = Number(request.query['page'] ?? 1);
      const size = Number(request.query['page_size'] ?? 20);
      const items = state
        .toSorted((a, b) => b.version - a.version)
        .slice((page - 1) * size, page * size)
        .map(withoutText);
      return ok({ items, page, page_size: size, total: state.length });
    }
    if (request.method === 'GET' && request.path.startsWith(`${VERSIONS}/`)) {
      const row = state.find((each) => request.path === `${VERSIONS}/${String(each.version)}`);
      return row === undefined ? failure(30701) : ok(row);
    }
    if (request.method === 'POST' && request.path === VERSIONS) {
      const body = request.body as PublishBody;
      if (body.expected_version !== latest()) return failure(20902, { resource: 'agreement' });
      const row = version(latest() + 1, {
        title: body.title,
        body: body.body,
        min_version: body.min_version,
        requires_resign: body.requires_resign,
        legal_confirmed_by: body.legal_confirmed_by,
        legal_confirm_note: body.legal_confirm_note,
        published_at: new Date(NOW).toISOString(),
      });
      state.push(row);
      return ok(withoutText(row));
    }
    return failure(20001, { fields: ['path'] });
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const text = await req.text();
    const entry: RequestLog = {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body: text ? (JSON.parse(text) as unknown) : undefined,
    };
    log.push(entry);
    pending += 1;
    try {
      const index = overrides.findIndex((r) => r.method === entry.method && r.path === entry.path);
      return await (index < 0 ? normal(entry) : overrides.splice(index, 1)[0]!.reply(entry));
    } finally {
      pending -= 1;
    }
  };
  return {
    state,
    log,
    fetch,
    normal,
    get pending() {
      return pending;
    },
    requests(method: string, path?: string) {
      return log.filter((r) => r.method === method && (path === undefined || r.path === path));
    },
    posts() {
      return log.filter((r) => r.method !== 'GET');
    },
    once(method: string, path: string, reply: Reply) {
      overrides.push({ method, path, reply });
    },
  };
}
export type Server = ReturnType<typeof createServer>;
