import { expect, it } from 'vitest';
import { list, record, string } from '../../../infra/staging/kit.ts';
import { rules, yaml } from '../../alerting-eval/kit.ts';
import { OVERDUE, RESENT } from './kit.ts';

function fundAlert(metric: string, alert: string, severity: string) {
  const references = (rule: Record<string, unknown>) =>
    new RegExp(`\\b${metric}\\b`).test(string(rule['expr']));
  const doc = yaml('infra/monitoring/rules/couli-fund.yaml');
  const matches = list(doc['groups'])
    .map(record)
    .flatMap((group) =>
      list(group['rules'])
        .map(record)
        .filter(references)
        .map((rule) => ({ group: group['name'], rule })),
    );
  expect(matches, metric).toHaveLength(1);
  const { group, rule } = matches[0]!;
  expect(group).toBe('couli-fund-payout');
  expect(rule['alert']).toBe(alert);
  expect(rule['for']).toBe('5m');
  expect(rule['labels']).toMatchObject({ severity, fund: 'true' });
  const annotations = record(rule['annotations']);
  for (const key of ['summary', 'description']) {
    const text = string(annotations[key]).trim();
    expect(text).not.toBe('');
    expect(text).not.toMatch(/payee|real[_ -]?name|logon[_ -]?id|account\b|phone|mobile|e-?mail/i);
    expect(text).not.toMatch(/\bname\b|bank[_ -]?card|recipient[_ -]?name|合成姓名|收款人|姓名/i);
    expect(text).not.toMatch(/账号|帐号|手机|银行卡号|\d{11}|\S+@\S+\.\S+/);
  }
  expect(rules('couli.yaml').filter(references)).toEqual([]);
  return string(rule['expr']);
}

it('[AC-B2-09zr#9] 执行满 24 小时仍未尝试的张数大于零持续 5 分钟，触发 critical 资金告警', () => {
  const expr = fundAlert(OVERDUE, 'CouliPayoutUnsentOver24h', 'critical');
  expect(expr).toBe(`${OVERDUE} > 0`);
});

it('[AC-B2-09zr#10] 补投距今严格小于 86400 秒持续 5 分钟，逐任务触发 warning 资金告警', () => {
  const expr = fundAlert(RESENT, 'CouliPayoutTransferResent', 'warning');
  expect(expr).toBe(`(time() - ${RESENT}) < 86400`);
});
