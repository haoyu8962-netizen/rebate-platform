import { expect, it } from 'vitest';
import { at, contract, list, object, text, yaml } from '../../contracts/order-claims/kit.ts';

it('[AC-F1-06zz-REPLAY#7] 契约写明同码重放', () => {
  const codes = list(yaml('contracts/error-codes.yaml')['codes']).map(object);
  const used = codes.find((entry) => entry['code'] === 20003);
  const required = codes.find((entry) => entry['code'] === 10003);
  const operations = Object.values(at(contract(), 'paths'))
    .map((item) => object(item)['post'])
    .filter((post) => post !== undefined)
    .map(object);
  const operation = (id: string) => operations.find((op) => op['operationId'] === id);

  expect(used).toHaveProperty('data.reason', expect.arrayContaining(['totp_used']));
  for (const id of ['adminBindTotp', 'adminVerifyTotp']) {
    expect(list(operation(id)?.['x-error-codes']), id).toContain(20003);
  }
  expect(text(operation('adminStepUp')?.['description'])).toContain('totp_used');
  expect(text(required?.['meaning'])).not.toContain('选短信验证而账号未登记验证手机号');
  expect(text(required?.['action'])).toContain('verify_phone_missing 不弹验证');
});
