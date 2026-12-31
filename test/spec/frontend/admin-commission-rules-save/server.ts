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
  pending?: boolean | 'soon';
  empty?: boolean;
  seedOnly?: boolean;
  revokeFailure?: 'already_effective' | '断网时已生效' | '断网时仍未生效';
  failure?: { stage: Stage; kind: '50001' | '断网'; attempt?: number };
  deleteFails?: boolean;
  competingSave?: 'trials' | 'publish';
  staleTrial?: 'trial_expired' | 'trial_sample_changed';
  lostReply?: '已发布' | '未发布' | '无法核实';
  replyKind?: '断网' | '502' | '50001' | '200 正文损坏';
  holdPublish?: Promise<void>;
  afterPublish?: 'revoked' | 'readFailure';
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

function trial(trial_id: string, current: Detail | undefined, draft: Detail) {
  const data: Schema<'AdminCommissionRuleTrial'> = {
    trial_id,
    sample_count: 0,
    sample_from: '2026-03-17T00:00:00+08:00',
    sample_to: NOW,
    expires_at: '2026-03-24T00:10:00+08:00',
    report: {
      platforms: draft.reserves.map(({ platform, reserve_bp }) => ({
        platform,
        current: current
          ? totals(current.reserves.find((r) => r.platform === platform)!.reserve_bp)
          : null,
        draft: totals(reserve_bp),
      })),
    },
  };
  return ok(data);
}

function disconnected(): never {
  throw new Error('网络断开');
}

function brokenReply(kind: Options['replyKind']) {
  if (kind === '502') return new Response('<html>Bad Gateway</html>', { status: 502 });
  if (kind === '50001') return error(500, 50001);
  if (kind === '200 正文损坏') return new Response('{"code":0,"data":', { status: 200 });
  return disconnected();
}

export function rulesServer(options: Options = {}) {
  // 沿用原夹具的权限、列表、筛选和分页。列表只放头，详情保存实际提交的整份内容。
  const server = createServer([]);
  const details = new Map<string, Detail>();
  const submissions = new Map<string, Draft>();
  const trials = new Map<string, string>();
  let awaitingList: Detail | undefined;
  let started = Date.now();
  const elapsed = () => (awaitingList ? 0 : Date.now() - started);
  let activation: { item: Detail; at: number } | undefined;
  let second = 0;
  let lostReply = options.lostReply;
  function published() {
    updateEffect();
    return [...details.values()].filter((item) => item.status === 'published');
  }
  const inEffect = () => published().find((item) => item.in_effect);
  const current = () => inEffect()!;
  const drafts = () => [...details.values()].filter((item) => item.status === 'draft');
  let next = 5;
  let trialNo = 100;
  let offline = false;
  let competed = false;
  let rejectedDraft: Draft | undefined;
  let rejectedTrial: string | undefined;
  let acceptedTrial: string | undefined;
  let failedRead = false;

  function put(detail: Detail) {
    const { rules, reserves, ...header } = detail;
    details.set(header.rule_version_id, { ...header, rules, reserves });
    server.put(header);
    return header;
  }

  if (options.seedOnly) {
    put({
      ...v1,
      in_effect: true,
      rules: V4_RULES.map((row) => ({ ...row, r_indirect_bp: 0 })),
      reserves: reserves.map(({ platform }) => ({ platform, reserve_bp: 0 })),
    });
  } else {
    if (!options.empty) {
      put(initial(v1, 3210, 876));
      put(initial(v2, 2278, 500));
    }
    if (options.pending) {
      const base_version_id = options.empty ? null : v2.rule_version_id;
      let effective_from = '2026-04-01T17:08:09+08:00';
      if (options.revokeFailure && options.revokeFailure !== '断网时仍未生效') {
        effective_from = '2026-03-24T00:00:01+08:00';
      }
      if (options.pending === 'soon') effective_from = '2026-03-24T00:00:02+08:00';
      const item = initial({ ...v3, base_version_id, effective_from }, 4111, 601);
      put(item);
      if (options.pending === 'soon') awaitingList = item;
    }
    // 保留一份无关草稿，防止把最新草稿当作基准，或在失败时误删。
    if (!options.empty) {
      const base = options.pending ? v3 : v2;
      put(initial({ ...v4, base_version_id: base.rule_version_id }, 6100, 999));
    }
  }

  function activate(item: Detail) {
    const previous = [...details.values()].find((row) => row.in_effect);
    if (previous) put({ ...previous, in_effect: false });
    put({ ...item, in_effect: true });
  }

  // 模拟在每秒的第 100 毫秒发布。到下一个整秒，列表头和详情一起切换。
  function updateEffect() {
    if (activation && Date.now() >= activation.at) {
      activate(activation.item);
      activation = undefined;
    }
  }

  function timestamp(fraction = '') {
    return '2026-03-24T00:00:' + String(second).padStart(2, '0') + fraction + '+08:00';
  }

  function publish(item: Detail) {
    if (options.pending === 'soon') second = Math.floor(elapsed() / 1000);
    const published_at = timestamp('.100');
    second++;
    const pending: Detail = {
      ...item,
      status: 'published',
      effective_from: timestamp(),
      published_at,
      publisher_id: item.drafter_id,
      in_effect: false,
    };
    const header = put(pending);
    if (options.afterPublish === 'revoked') {
      // 回应仍是发布成功的版本头，随后读取时这版已被另一人撤销。
      put({ ...pending, ...revoked(pending), revoked_at: '2026-03-24T00:00:00.500+08:00' });
    } else {
      const at = options.pending === 'soon' ? started + second * 1000 : Date.now() + 900;
      activation = { item: pending, at };
    }
    return header;
  }

  function saveByOther() {
    competed = true;
    const published_at = second === 0 ? NOW : timestamp('.100');
    second++;
    const other = version(next++, {
      base_version_id: inEffect()?.rule_version_id ?? null,
      created_at: published_at,
      published_at,
      effective_from: published_at === NOW ? NOW : timestamp(),
    });
    activate(initial(other, 4321, 757));
    return other.rule_version_id;
  }

  // 记录请求到达时已发布的版本，区分发起发布与发布成功。
  const publishedAtDraft: string[][] = [];
  function failure(stage: Stage) {
    if (options.failure?.stage !== stage) return undefined;
    const { attempt } = options.failure;
    if (attempt !== undefined && attempt !== publishedAtDraft.length) return undefined;
    return options.failure.kind === '断网' ? disconnected() : error(500, 50001);
  }

  function save(body: Draft) {
    const failed = failure('draft');
    if (failed) return failed;
    for (const [index, row] of body.rules.entries()) {
      for (const field of ['r_own_bp', 'r_direct_bp', 'r_indirect_bp'] as const) {
        if (row[field] > 8000) {
          rejectedDraft = body;
          return error(400, 20001, { fields: [`rules.${index}.${field}`] });
        }
      }
    }
    const draft: Detail = {
      ...version(next++),
      ...body,
      status: 'draft',
      note: body.note ?? null,
      created_at: timestamp(),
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
    const exceeded = item.rules.some(
      (r) => target(r) && r.r_own_bp === 8000 && r.r_direct_bp === 2100,
    );
    if (step === 'validation') {
      const failed = failure(step);
      if (failed) return failed;
      const problems: Schema<'AdminCommissionRuleProblem'>[] = exceeded
        ? [{ code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' }]
        : [];
      return ok({ valid: !exceeded, problems });
    }
    const future = details.get(v3.rule_version_id);
    if (exceeded || activation || (future?.status === 'published' && !future.in_effect)) {
      return error(400, 20001, { reason: 'commission_rule_invalid', fields: ['rules'] });
    }
    // 放行后才判断发布冲突，让用户能在收到冲突前继续编辑。
    if (step === 'publish' && options.holdPublish) await options.holdPublish;
    if (step === options.competingSave && !competed) saveByOther();
    if (item.base_version_id !== (inEffect()?.rule_version_id ?? null)) {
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
      return trial(trialId, inEffect(), item);
    }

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
    const outcome = lostReply;
    lostReply = undefined;
    if (outcome === '未发布') return brokenReply(options.replyKind);
    acceptedTrial = trialId;
    const header = publish(item);
    if (outcome) {
      offline = outcome === '无法核实';
      return brokenReply(options.replyKind);
    }
    return ok(header);
  }

  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { method, headers } = request;
    const { pathname: path, searchParams: query } = new URL(request.url);
    if (!path.startsWith(LIST)) return server.fetch(request);
    updateEffect();
    if (
      acceptedTrial &&
      !failedRead &&
      options.afterPublish === 'readFailure' &&
      method === 'GET'
    ) {
      failedRead = true;
      return error(500, 50001);
    }
    if (!offline && method === 'GET' && path === LIST) {
      const response = await server.fetch(request);
      // 首次列表返回时才开始计时，后续读取不延后生效时间。
      if (awaitingList) {
        started = Date.now();
        activation = { item: awaitingList, at: started + 2000 };
        awaitingList = undefined;
      }
      return response;
    }
    if (path === LIST && method === 'POST') {
      publishedAtDraft.push(published().map((item) => item.rule_version_id));
    }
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
      if (
        item.status !== 'published' ||
        item.in_effect ||
        Date.parse(item.effective_from!) <= Date.parse(NOW)
      ) {
        return conflict('already_effective');
      }
      if (options.revokeFailure === '断网时仍未生效') return disconnected();
      if (options.revokeFailure) {
        second++;
        activate(item);
        return options.revokeFailure === 'already_effective'
          ? conflict('already_effective')
          : disconnected();
      }
      if (activation?.item.rule_version_id === id) activation = undefined;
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
    publishedAtDraft,
    saveByOther,
    published,
    current,
    drafts,
    details,
    rejectedDraft: () => rejectedDraft,
    now: () => new Date(Date.parse(NOW) + elapsed()).toISOString(),
    failedRead: () => failedRead,
    trialResult: () => ({ rejectedTrial, acceptedTrial }),
    publishes: () => server.writes().filter(({ path }) => path.endsWith('/publish')),
  };
}

export type RulesServer = ReturnType<typeof rulesServer>;
