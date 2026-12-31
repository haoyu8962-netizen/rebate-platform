import { inspect } from 'node:util';
import { expect } from 'vitest';
import { alipayKeys, appKeys, fixture, signNode } from '../channel/fixtures.ts';

// 全部是合成输入，只检验约定的接口形状，未作为通道实测样例。
export const PAYER = '2088123456789012';
export const AMOUNT = '87654321.09';
export const FEN = 8765432109n;

export function response(
  fields: Record<string, unknown>,
  options: { status?: number; serial?: string; invalidSignature?: boolean } = {},
) {
  const node = JSON.stringify(fields, null, 2);
  const signature = signNode(options.invalidSignature ? '{}' : node);
  const serial = options.serial === undefined ? '' : `,"alipay_cert_sn":"${options.serial}"`;
  return {
    status: options.status ?? 200,
    body: `{"alipay_fund_account_query_response":${node},"sign":"${signature}"${serial}}`,
  };
}

export function expectPrivate(logger: ReturnType<typeof fixture>['logger'], error?: unknown) {
  const text = inspect([logger.warn.mock.calls, logger.info.mock.calls, error], {
    depth: null,
    maxStringLength: null,
  });
  for (const value of [PAYER, AMOUNT, String(FEN), appKeys().privateKey, alipayKeys().publicKey]) {
    for (const line of value.trim().split('\n')) expect(text).not.toContain(line);
  }
}
