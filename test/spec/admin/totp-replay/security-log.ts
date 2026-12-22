import { expect } from 'vitest';
import { phone } from '../../identity/sms-codes/kit.ts';
import { NOW, type Harness } from '../auth/kit.ts';

// 给账号登记测试号码，避免在手机号为空时漏掉明文日志。
export async function setVerifyPhone(h: Harness, adminId: string, appId: string) {
  const number = phone('138');
  const context = `admin_users.verify_phone:${appId}:${adminId}`;
  await h.db
    .updateTable('admin_users')
    .set({
      verify_phone_cipher: Buffer.from(h.fields.encrypt(number, context)),
      verify_phone_hmac: h.fields.blindIndex(number, 'admin_users.verify_phone'),
      verify_phone_set_at: NOW,
    })
    .where('id', '=', adminId)
    .where('app_id', '=', appId)
    .returning('id')
    .executeTakeFirstOrThrow();
  return number;
}

export function expectReplayLog(
  lines: string[],
  adminId: string,
  code: string,
  secret: string,
  number: string,
) {
  const events = lines.filter((line) => line.includes(adminId) && /replay|reused|used/i.test(line));
  expect(events).toHaveLength(1);
  const text = lines.join('\n');
  expect(text).not.toContain(secret);
  expect(text).not.toContain(number);
  // 避免把时间戳等长数字的一部分误认作六位动态码。
  expect(text.split(/\D+/)).not.toContain(code);
}
