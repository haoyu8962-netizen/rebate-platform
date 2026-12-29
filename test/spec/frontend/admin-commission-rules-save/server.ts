// @vitest-environment jsdom
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  LIST,
  NOW,
  TRACE,
  V4_RULES,
  conflict,
  createServer,
  error,
  missingVersion,
  revoked,
  v1,
  v2,
  v3,
  v4,
  version,
  type Version,
} from '../admin-commission-rules/fixtures.ts';

type Detail = Schema<'AdminCommissionRuleVersionDetail'>;
type Draft = Schema<'AdminCommissionRuleDraftRequest'>;
type Stage = 'draft' | 'validation' | 'trials';
interface Options {
  pending?: boolean;
  failure?: { stage: Stage; kind: '50001' | '断网' };
  deleteFails?: boolean;
  competingSave?: 'trials' | 'publish';
  staleTrial?: 'trial_expired' | 'trial_sample_changed';
  lostReply?: '已发布' | '未发布' | '无法核实';
  holdPublish?: Promise<void>;
}

export const reserves: Detail['reserves'] = [
  { platform: 'pdd', reserve_bp: 5 },
  { platform: 'taobao', reserve_bp: 1234 },
  { platform: 'jd', reserve_bp: 500 },
];

export function target(rule: Schema<'AdminCommissionRule'>) {
  return rule.platform === 'jd' && rule.order_type === 'self' && rule.level === 'L2';
}

function initial(header: Version, own: number, jdReserve: number): Detail {
  return {
    ...header,
    indirect_enabled: true,
    rules: V4_RULES.map((r) => (target(r) ? { ...r, r_own_bp: own } : r)).reverse(),
    reserves: reserves.map((r) => (r.platform === 'jd' ? { ...r, reserve_bp: jdReserve } : r)),
  };
}

function ok(data: unknown) {
  return Response.json({ code: 0, msg: '', data, trace_id: TRACE });
}

function totals(reserve_bp: number) {
  return {
    reserve_bp,
    reserve_fen: 0,
    own_fen: 0,
    direct_fen: 0,
    indirect_fen: 0,
    platform_retain_fen: 0,
  };
}

function trial(trial_id: string, current: Detail, draft: Detail) {
  const data: Schema<'AdminCommissionRuleTrial'> = {
    trial_id,
    sample_count: 0,
    sample_from: '2026-03-17T00:00:00+08:00',
    sample_to: NOW,
    expires_at: '2026-03-24T00:10:00+08:00',
    report: {
      platforms: draft.reserves.map(({ platform, reserve_bp }) => ({
        platform,
        current: totals(current.reserves.find((r) => r.platform === platform)!.reserve_bp),
        draft: totals(reserve_bp),
      })),
    },
  };
  return ok(data);
}

function disconnected(): never {
  throw new Error('网络断开');
}

export function rulesServer(options: Options = {}) {
  // 沿用原夹具的权限、列表、筛选和分页。列表只放头，详情保存实际提交的整份内容。
  const server = createServer([]);
  const details = new Map<string, Detail>();
  const submissions = new Map<string, Draft>();
  const trials = new Map<string, string>();
  const published = () => [...details.values()].filter((item) => item.status === 'published');
  const current = () => published().find((item) => item.in_effect)!;
  const drafts = () => [...details.values()].filter((item) => item.status === 'draft');
  let next = 5;
  let trialNo = 100;
  let offline = false;
  let competed = false;
  let rejectedTrial: string | undefined;
  let acceptedTrial: string | undefined;

  function put(detail: Detail) {
    const { rules, reserves, ...header } = detail;
    details.set(header.rule_version_id, { ...header, rules, reserves });
    server.put(header);
    return header;
  }

  put(initial(v1, 3210, 876));
  put(initial(v2, 2278, 500));
  if (options.pending) {
    put(initial({ ...v3, effective_from: '2026-04-01T17:08:09+08:00' }, 4111, 601));
  }
  // 保留一份无关草稿，防止把最新草稿当作基准，或在失败时误删。
  const base = options.pending ? v3 : v2;
  put(initial({ ...v4, base_version_id: base.rule_version_id }, 6100, 999));

  function activate(item: Detail) {
    put({ ...current(), in_effect: false });
    const at = published().length === 2 ? NOW : '2026-03-24T00:00:01+08:00';
    return put({
      ...item,
      status: 'published',
      effective_from: at,
      published_at: at,
      publisher_id: item.drafter_id,
      in_effect: true,
    });
  }

  function failure(stage: Stage) {
    if (options.failure?.stage !== stage) return undefined;
    return options.failure.kind === '断网' ? disconnected() : error(500, 50001);
  }

  function save(body: Draft) {
    const failed = failure('draft');
    if (failed) return failed;
    const draft: Detail = {
      ...version(next++),
      ...body,
      status: 'draft',
      note: body.note ?? null,
      created_at: NOW,
      published_at: null,
      publisher_id: null,
    };
    submissions.set(draft.rule_version_id, body);
    put(draft);
    return ok(draft);
  }

  async function run(item: Detail, step: string, body: string | null) {
    const id = item.rule_version_id;
    if (item.status !== 'draft') return conflict();
    // 只模拟指定格触发的服务端上限错误，不在测试里重算业务上限。
    const exceeded = item.rules.some((r) => target(r) && r.r_own_bp === 9900);
    if (step === 'validation') {
      const failed = failure(step);
      if (failed) return failed;
      const problems: Schema<'AdminCommissionRuleProblem'>[] = exceeded
        ? [{ code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' }]
        : [];
      return ok({ valid: !exceeded, problems });
    }
    if (exceeded || published().some((row) => row.rule_version_id === v3.rule_version_id)) {
      return error(400, 20001, { reason: 'commission_rule_invalid', fields: ['rules'] });
    }
    if (step === options.competingSave && !competed) {
      competed = true;
      const other = version(next++, { base_version_id: v2.rule_version_id, created_at: NOW });
      activate(initial(other, 4321, 757));
    }
    if (item.base_version_id !== current().rule_version_id) {
      return error(409, 20902, {
        resource: 'commission_rule_version',
        reason: 'base_version_changed',
      });
    }
    if (step === 'trials') {
      const failed = failure(step);
      if (failed) return failed;
      const trialId = version(trialNo++).rule_version_id;
      trials.set(id, trialId);
      return trial(trialId, current(), item);
    }

    await options.holdPublish;
    const request = JSON.parse(body ?? '{}') as Schema<'AdminCommissionRulePublishRequest'>;
    const trialId = trials.get(id);
    if (!trialId || request.trial_id !== trialId || trialId === rejectedTrial) {
      return error(400, 20001, { fields: ['trial_id'] });
    }
    if (options.staleTrial && !rejectedTrial) {
      rejectedTrial = trialId;
      return error(409, 20902, {
        resource: 'commission_rule_trial',
        reason: options.staleTrial,
      });
    }
    if (options.lostReply === '未发布') return disconnected();
    acceptedTrial = trialId;
    const header = activate(item);
    if (options.lostReply) {
      offline = options.lostReply === '无法核实';
      return disconnected();
    }
    return ok(header);
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { method, headers } = request;
    const { pathname: path, searchParams: query } = new URL(request.url);
    if (!path.startsWith(LIST)) return server.fetch(request);
    if (!offline && method === 'GET' && path === LIST) return server.fetch(request);
    const body = request.body === null ? null : await request.text();
    const log = { method, path, query, headers, body };
    server.requests.push(log);
    if (offline) return disconnected();
    if (path === LIST && method === 'POST') return save(JSON.parse(body ?? '{}') as Draft);
    const [id, step] = path.slice(LIST.length + 1).split('/');
    const item = details.get(id ?? '');
    if (!item) return missingVersion();
    if (!step && method === 'GET') return ok(item);
    if (!step && method === 'DELETE') {
      if (item.status !== 'draft') return conflict();
      if (options.deleteFails) return error(500, 50001);
      details.delete(item.rule_version_id);
      server.remove(item);
      return ok({ rule_version_id: item.rule_version_id, deleted_at: NOW });
    }
    if (step === 'revoke' && method === 'POST') {
      if (item.status !== 'published' || Date.parse(item.effective_from!) <= Date.parse(NOW)) {
        return conflict('already_effective');
      }
      return ok(put({ ...item, ...revoked(item) }));
    }
    if (
      (step === 'validation' && method === 'GET') ||
      ((step === 'trials' || step === 'publish') && method === 'POST')
    ) {
      return run(item, step, body);
    }
    server.unexpected.push(log);
    return error(500, 50001);
  };

  return {
    ...server,
    fetch,
    submissions,
    published,
    current,
    drafts,
    details,
    trialResult: () => ({ rejectedTrial, acceptedTrial }),
    publishes: () => server.writes().filter(({ path }) => path.endsWith('/publish')),
  };
}

export type RulesServer = ReturnType<typeof rulesServer>;
