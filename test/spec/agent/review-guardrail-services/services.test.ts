import { expect, it } from 'vitest';
import {
  createAliyunGradedReview,
  createAliyunInputReview,
  createAliyunOutputReview,
  type AliyunReviewDeps,
} from '../../../../apps/api/src/modules/agent/guard/review/index.ts';
import { ManualScheduler } from '../../platform/http/kit.ts';
import { CONTENT, CREDENTIALS, ENDPOINT, SIGNED_HEADERS, response } from '../guard-review/kit.ts';

// 2026-12-28 实测的脱敏响应形状，三种情况的 HTTP 状态均为 200。
const cases = [
  {
    body: {
      Code: 200,
      Message: 'OK',
      Data: { RiskLevel: 'none', Result: [{ Label: 'nonLabel' }] },
    },
    verdict: 'pass',
  },
  {
    body: {
      Code: 200,
      Message: 'OK',
      Data: { RiskLevel: 'high', Result: [{ Label: 'contraband_act' }] },
    },
    verdict: 'block',
  },
  { body: { Code: 408 }, verdict: 'timeout' },
] as const;

for (const [side, service, createReview] of [
  ['input', 'query_security_check', createAliyunInputReview],
  ['output', 'response_security_check', createAliyunOutputReview],
] as const) {
  it(`[AC-B3-06k#1][BR-AI-18] ${service} 区分放行、命中和未开通`, async () => {
    for (const { body, verdict } of cases) {
      const services: (string | null)[] = [];
      const deps: AliyunReviewDeps = {
        scheduler: new ManualScheduler(),
        timeoutMs: () => 1000,
        endpoint: ENDPOINT,
        credentials: () => CREDENTIALS,
        sign: () => Promise.resolve(SIGNED_HEADERS),
        fetch: (_url, init) => {
          services.push(new URLSearchParams(init.body).get('Service'));
          return Promise.resolve(response(body));
        },
      };
      await expect(createReview(deps).review(CONTENT)).resolves.toBe(verdict);
      const graded = createAliyunGradedReview(deps, side);
      await expect(graded.review(CONTENT, 'low')).resolves.toBe(verdict);
      expect(services).toEqual([service, service]);
    }
  });
}
