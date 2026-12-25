import { expect, it, vi } from 'vitest';
import { createMetricsRegistry } from '../../../../../apps/api/src/modules/platform/metrics/index.ts';
import {
  handleAlertmanagerWebhook,
  type ForwarderOptions,
} from '../../../../../infra/monitoring/forwarder/webhook.ts';
import { asset, list, record, string } from '../../../infra/staging/kit.ts';
import { configuration, notifications } from '../../alerting/kit.ts';
import { rules } from '../../alerting-eval/kit.ts';
import { samples } from '../kit.ts';
import { firing } from '../withdrawal-fail/promql-lite.ts';
import { OVERDUE, RESENT } from './kit.ts';

const NIGHT = '2031-04-06T01:00:00+08:00';
const NOW = Date.parse(NIGHT) / 1000;

async function firingAlerts(alertname: string, metric: string) {
  const matches = rules('couli-fund.yaml').filter((rule) => rule['alert'] === alertname);
  expect(matches, alertname).toHaveLength(1);
  const rule = matches[0]!;
  const annotations = record(rule['annotations']);
  const labels = Object.fromEntries(
    Object.entries(record(rule['labels'])).map(([key, value]) => [key, string(value)]),
  );
  expect(labels).not.toHaveProperty('app_id');
  expect(labels).not.toHaveProperty('job_id');
  const registry = createMetricsRegistry({
    entry: 'worker',
    collectUnsentOver24h: async () => ({ over24h: { alpha: 1, clear: 0 } }),
    collectTransferResent: async () => ({
      jobs: {
        a: { appId: 'alpha', createdAtSeconds: NOW - 86399 },
        b: { appId: 'alpha', createdAtSeconds: NOW - 600 },
        expired: { appId: 'alpha', createdAtSeconds: NOW - 86400 },
      },
    }),
  });
  // Each expression filters a single metric. Evaluate one series at a time to keep job_id.
  const expr = string(rule['expr']).replaceAll('time()', String(NOW));
  return samples(await registry.render())
    .filter((s) => s.name === metric)
    .filter((s) => firing(expr, { [metric]: { [s.labels['app_id']!]: s.value } }).length > 0)
    .map((s) => ({
      labels: { ...s.labels, ...labels, alertname },
      annotations,
      status: 'firing',
      startsAt: NIGHT,
    }));
}

// Exercise the configured local routes and the real forwarder with in-memory requests only.
async function deliver(alerts: Awaited<ReturnType<typeof firingAlerts>>) {
  const config = configuration();
  const service = asset('infra/monitoring/forwarder/couli-alert-forwarder.service');
  const listen = /^ExecStart=.* --listen=(\S+)/m.exec(service);
  expect(listen).not.toBeNull();
  const push = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ errcode: 0 }));
  const options: ForwarderOptions = {
    webhookFiles: { finance: 'finance', oncall: 'oncall' },
    readWebhookFile: async (receiver) => `https://${receiver}.example.invalid/send`,
    fetch: push,
    sleep: async () => undefined,
    timeoutSignal: () => new AbortController().signal,
    now: () => Date.parse(NIGHT),
  };
  const { alertname } = alerts[0]!.labels;
  const groupKey = `${alertname}:alpha`;
  for (const alert of alerts) {
    expect(notifications(config, alert.labels, NIGHT)).toEqual(['finance', 'oncall']);
  }
  for (const receiver of config.receivers) {
    const name = string(receiver['name']);
    const hook = record(list(receiver['webhook_configs'])[0]);
    const url = string(hook['url']);
    expect(url).toBe(`http://${listen![1]}/${name}`);
    push.mockClear();
    // A redelivery is suppressed. A different job joining the same group must reach the robot.
    const first = alerts.slice(0, 1);
    for (const batch of [first, first, alerts]) {
      const request = new Request(url, {
        method: 'POST',
        body: JSON.stringify({ groupKey, status: 'firing', receiver: name, alerts: batch }),
      });
      expect((await handleAlertmanagerWebhook(request, options)).status).toBe(200);
      expect(push).toHaveBeenCalledTimes(batch.length);
    }
    for (const call of push.mock.calls) {
      const request = new Request(...call);
      expect(request.url).toBe(`https://${name}.example.invalid/send`);
      const body = record(await request.json());
      const message = string(record(body['markdown'])['content']);
      expect(message).toContain(alertname);
      expect(message).toContain('账单未核');
    }
  }
}

it('[AC-B2-09zr#17] 满 24 小时无转账尝试，夜间财务和值班的消息都提示账单未核', async () => {
  const alerts = await firingAlerts('CouliPayoutUnsentOver24h', OVERDUE);
  expect(alerts).toMatchObject([{ labels: { app_id: 'alpha', severity: 'critical' } }]);
  // The forwarder only displays summary. Escalation instructions in description alone are lost.
  expect(alerts[0]!.annotations['summary']).toMatch(
    /人工|排查|核查|核对|检查|手动|manual|investigat|\bcheck\b|review|person|human/i,
  );
  await deliver(alerts);
});

it('[AC-B2-09zr#18] 同应用第二次补投仍通知夜间双组，消息提示账单未核，满 24 小时的补投已过窗', async () => {
  const alerts = await firingAlerts('CouliPayoutTransferResent', RESENT);
  expect(alerts).toHaveLength(2);
  for (const job_id of ['a', 'b']) {
    expect(alerts).toContainEqual(
      expect.objectContaining({ labels: expect.objectContaining({ app_id: 'alpha', job_id }) }),
    );
  }
  await deliver(alerts);
});
