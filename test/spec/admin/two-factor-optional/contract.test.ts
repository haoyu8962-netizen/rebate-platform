import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  errorCodes,
  errorRetryKindByOperation,
} from '../../../../packages/contracts-ts/src/error-codes.gen.ts';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';

function yaml(file: string) {
  const url = new URL(`../../../../contracts/${file}.yaml`, import.meta.url);
  return parseYamlLite(readFileSync(url, 'utf8')) as Record<string, unknown>;
}

const contract = yaml('openapi');
const owners = ['/admin/v1/me', '/admin/v1/admins/{admin_id}'];

function at(...keys: string[]): unknown {
  let node: unknown = contract;
  for (const key of keys) {
    node = (node as Record<string, unknown> | undefined)?.[key];
    const ref = (node as { $ref?: string } | undefined)?.$ref;
    if (ref?.startsWith('#/')) node = at(...ref.slice(2).split('/'));
  }
  return node;
}

it('[AC-B1-34x-CONTRACT#1] 50301 的重试策略按操作覆盖：两个关闭操作恰为 never，整码仍为 later，生成表与码表一致', () => {
  const codes = yaml('error-codes')['codes'] as Record<string, unknown>[];
  const entry = codes.find((item) => item['code'] === 50301);
  expect(entry?.['retry_kind']).toBe('later');
  expect(entry?.['retry_kind_by_operation']).toStrictEqual({
    adminDisableMyTwoFactor: 'never',
    adminDisableAdminTwoFactor: 'never',
  });
  expect(errorCodes[50301].retry_kind).toBe(entry?.['retry_kind']);
  expect(errorRetryKindByOperation[50301]).toStrictEqual(entry?.['retry_kind_by_operation']);
});

it('[AC-B1-34x-CONTRACT#2] 两个关闭操作的 50301 响应示例不带 data', () => {
  for (const owner of owners) {
    const examples = at(
      'paths',
      `${owner}/two-factor/disable`,
      'post',
      'responses',
      '5XX',
      'content',
      'application/json',
      'examples',
    ) as Record<string, { value: { code: number } }>;
    const failures = Object.values(examples).filter(({ value }) => value.code === 50301);
    expect(failures.length, owner).toBeGreaterThan(0);
    for (const { value } of failures) expect(value).not.toHaveProperty('data');
  }
});

it('[AC-B1-34x-CONTRACT#3] 两个开启操作的错误码清单不含 50301', () => {
  for (const owner of owners) {
    const codes = at('paths', `${owner}/two-factor/enable`, 'post', 'x-error-codes');
    expect(codes).toBeInstanceOf(Array);
    expect(codes).not.toContain(50301);
  }
});

it('[AC-B1-34x-CONTRACT#4] two_factor_off 与 step_up_waived 三个字段的 schema 只允许 true', () => {
  for (const [model, key] of [
    ['AdminAccount', 'two_factor_off'],
    ['AdminMe', 'two_factor_off'],
    ['AdminMe', 'step_up_waived'],
  ] as const) {
    expect(at('components', 'schemas', model, 'properties', key, 'enum')).toStrictEqual([true]);
  }
});

it('[AC-B1-34x-CONTRACT#5] adminOpenSession 的错误码清单含 10009，请求体不允许多余字段', () => {
  const post = ['paths', '/admin/v1/auth/session', 'post'];
  expect(at(...post, 'operationId')).toBe('adminOpenSession');
  expect(at(...post, 'x-error-codes')).toContain(10009);
  const body = at(...post, 'requestBody', 'content', 'application/json', 'schema');
  expect(body).toHaveProperty('additionalProperties', false);
});
