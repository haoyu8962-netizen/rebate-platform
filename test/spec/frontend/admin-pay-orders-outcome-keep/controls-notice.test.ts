// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { changedBody, inProgress } from '../admin-pay-orders-write/fixtures.ts';
import { FLOW_TIMEOUT } from '../admin-pay-orders-write/helpers.ts';
import { FAILED, refundCase, submitAndRead } from './scenarios.ts';

it.each([
  { name: '40901', answer: inProgress },
  { name: '20901', answer: changedBody },
])(
  '[AC-F1-13d#15] 对照：支付单退款收到 $name 时，提示不得将退款说成失败',
  async ({ answer }) => {
    const { server, path, open, fill } = refundCase('order');
    const modal = await open();
    await fill(modal);
    server.once('POST', path, answer);
    const reply = await submitAndRead(server, modal, () => server.requests('POST', path), 1);
    expect(reply).not.toMatch(FAILED);
  },
  FLOW_TIMEOUT,
);
