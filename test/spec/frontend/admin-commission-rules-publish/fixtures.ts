import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  NOW,
  TRACE,
  createServer,
  detailPath,
  error,
  v1,
  v2,
  v3,
  v5,
  type Version,
} from '../admin-commission-rules/fixtures.ts';
import { D1, detail, scheduled, type Detail } from '../admin-commission-rules-editor/server.ts';

export type Totals = Schema<'AdminCommissionRuleTrialTotals'>;
export type Trial = Schema<'AdminCommissionRuleTrial'>;
export const trials = detailPath(D1) + '/trials';
export const publish = detailPath(D1) + '/publish';
export const expires = '2026-03-24T00:10:00+08:00';

function totals(
  reserve_bp: number,
  reserve_fen: number,
  own_fen: number,
  direct_fen: number,
  indirect_fen: number,
  platform_retain_fen: number,
): Totals {
  return { reserve_bp, reserve_fen, own_fen, direct_fen, indirect_fen, platform_retain_fen };
}

export function trialReply(data: Trial) {
  const body: Schema<'AdminCommissionRuleTrialResponse'> = {
    code: 0,
    msg: '',
    trace_id: TRACE,
    data,
  };
  return Response.json(body);
}

export function readDetail(data: Detail) {
  const body: Schema<'AdminCommissionRuleVersionDetailResponse'> = {
    code: 0,
    msg: '',
    trace_id: TRACE,
    data,
  };
  return Response.json(body);
}

export function invalid() {
  return error(400, 20001, { reason: 'commission_rule_invalid', fields: ['effective_from'] });
}

export function changedBase() {
  return error(409, 20902, {
    resource: 'commission_rule_version',
    reason: 'base_version_changed',
  });
}

export function trialConflict(reason: 'trial_expired' | 'trial_sample_changed') {
  return error(409, 20902, { resource: 'commission_rule_trial', reason });
}

export type Scenario = 'scheduled' | 'indirect' | 'missingCurrent' | 'empty';

export function scenario(kind: Scenario = 'scheduled') {
  const indirect = kind === 'indirect' || kind === 'missingCurrent';
  const header = { ...D1, indirect_enabled: indirect, effective_from: scheduled };
  const draft = detail(header);
  const base = detail(v3);
  const current = detail(v2);
  const pdd = draft.reserves.find((row) => row.platform === 'pdd')!;
  base.reserves.find((row) => row.platform === 'pdd')!.reserve_bp = 0;
  current.reserves.find((row) => row.platform === 'pdd')!.reserve_bp = 1000;
  if (!indirect) {
    pdd.reserve_bp = 1333;
    const l1 = draft.rules.find(
      (row) => row.platform === 'pdd' && row.order_type === 'self' && row.level === 'L1',
    )!;
    l1.r_own_bp = 3333;
    l1.r_direct_bp = 555;
  }
  if (kind === 'missingCurrent') {
    current.reserves = current.reserves.filter((row) => row.platform !== 'jd');
    current.rules = current.rules.filter((row) => row.platform !== 'jd');
  }

  // v2 生效中，v3 待生效。报告对比 v2，发布差异对比 v3。
  const trial: Trial = {
    trial_id: 'T1',
    sample_count: 200,
    sample_from: '2026-03-17T00:00:00+08:00',
    sample_to: NOW,
    expires_at: expires,
    report: {
      platforms: [
        {
          platform: 'taobao',
          current: totals(1000, 10000, 45000, 7200, 0, 37800),
          draft: indirect
            ? totals(1000, 10000, 45000, 7200, 3000, 34800)
            : totals(1000, 10000, 45000, 7200, 0, 37800),
        },
        {
          platform: 'pdd',
          current: totals(1000, 1000, 4500, 900, 0, 3600),
          draft: indirect
            ? totals(200, 200, 4900, 980, 490, 3430)
            : totals(1333, 1333, 2888, 481, 0, 5298),
        },
        {
          platform: 'jd',
          current: kind === 'missingCurrent' ? null : totals(0, 0, 617, 123, 0, 495),
          draft: indirect ? totals(0, 0, 617, 123, 61, 434) : totals(0, 0, 617, 123, 0, 495),
        },
      ],
    },
  };
  if (kind === 'empty') {
    trial.sample_count = 0;
    for (const row of trial.report.platforms) {
      row.draft = totals(row.draft.reserve_bp, 0, 0, 0, 0, 0);
      row.current = totals(row.current!.reserve_bp, 0, 0, 0, 0, 0);
    }
  }

  const server = createServer([v1, v2, v3, header, v5]);
  for (const item of [current, base, draft]) {
    server.once('GET', detailPath(item), () => readDetail(item));
  }
  const published: Version = {
    ...header,
    status: 'published',
    publisher_id: header.drafter_id,
    published_at: NOW,
  };
  function success() {
    server.put(published);
    const body: Schema<'AdminCommissionRuleVersionResponse'> = {
      code: 0,
      msg: '',
      trace_id: TRACE,
      data: published,
    };
    return Response.json(body);
  }
  return { server, draft, trial, published, success };
}

export type Flow = ReturnType<typeof scenario>;
