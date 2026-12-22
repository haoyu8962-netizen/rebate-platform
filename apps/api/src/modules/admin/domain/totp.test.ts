import { expect, it } from 'vitest';
import { FixedClock } from '../../platform/index.ts';
import {
  createTotpVerifier,
  decodeBase32,
  hotp,
  totpTimeStep,
  type TotpClaim,
  type TotpReplayStore,
} from './totp.ts';

// RFC 6238 Appendix B 公开测试种子（ASCII "12345678901234567890"），非密钥；运行时按 RFC 4648 编成 Base32。
const RFC_KEY_BASE32 = rfc4648Base32(Buffer.from('12345678901234567890', 'ascii'));
function rfc4648Base32(bytes: Buffer): string {
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? [])
    .map((g) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(g.padEnd(5, '0'), 2)])
    .join('');
}

it('[AC-F1-06b-HOTP#1] RFC 4226 Appendix D values from the Base32 test key', () => {
  const key = decodeBase32(RFC_KEY_BASE32);
  expect(key.toString('ascii')).toBe('12345678901234567890');
  expect([0n, 1n, 2n, 3n, 9n].map((c) => hotp(key, c, 6))).toEqual([
    '755224',
    '287082',
    '359152',
    '969429',
    '520489',
  ]);
});

it('[AC-F1-06b-HOTP#2] Base32 rejects lower case and foreign characters; steps are 30 s from T0', () => {
  expect(() => decodeBase32('gezdgnbv')).toThrow(/Base32/);
  expect(() => decodeBase32('GEZD1')).toThrow(/Base32/);
  expect(() => decodeBase32('')).toThrow(/empty/);
  expect(decodeBase32('GEZDGNBV====').toString('ascii')).toBe('12345');
  expect(totpTimeStep(new Date(29_999))).toBe(0n);
  expect(totpTimeStep(new Date(30_000))).toBe(1n);
});

/** Field cipher double: the cipher is the plain Base32 secret (context ignored). */
const plainCrypto = { decrypt: (cipher: string) => cipher };

/** Replay store with the PG store's rule: a step is free only above the last consumed step. */
function lastStepStore(): TotpReplayStore & { claims: bigint[] } {
  let last = -1n;
  const claims: bigint[] = [];
  return {
    claims,
    consume(claim: TotpClaim) {
      claims.push(claim.timeStep);
      if (claim.timeStep <= last) return Promise.resolve(false);
      last = claim.timeStep;
      return Promise.resolve(true);
    },
  };
}

function verifierAt(iso: string, replay: TotpReplayStore = lastStepStore()) {
  const clock = new FixedClock(iso);
  const key = decodeBase32(RFC_KEY_BASE32);
  const codeAt = (delta: number) => hotp(key, totpTimeStep(clock.now()) + BigInt(delta), 6);
  const totp = createTotpVerifier({ clock, crypto: plainCrypto, replay, digits: 6 });
  const request = (code: string) => ({
    appId: 'couli',
    adminId: 'admin-1',
    secretCipher: Buffer.from(RFC_KEY_BASE32, 'utf8'),
    code,
  });
  return { clock, codeAt, totp, request };
}

const AT = '2026-10-09T02:00:10.000Z';

it('[AC-F1-06zz] check: ok once, then the same code is a replay, not a wrong code', async () => {
  const { codeAt, totp, request } = verifierAt(AT);
  expect(await totp.check(request(codeAt(0)))).toBe('ok');
  expect(await totp.check(request(codeAt(0)))).toBe('replay');
  // A code of an earlier step in the window counts as used once a later step was used.
  if (codeAt(-1) !== codeAt(0)) expect(await totp.check(request(codeAt(-1)))).toBe('replay');
  // The next step is still free.
  if (codeAt(1) !== codeAt(0)) expect(await totp.check(request(codeAt(1)))).toBe('ok');
});

it('[AC-F1-06zz] check: malformed, unmatched and out-of-window codes are wrong and consume nothing', async () => {
  const store = lastStepStore();
  const { codeAt, totp, request } = verifierAt(AT, store);
  const window = new Set([codeAt(-1), codeAt(0), codeAt(1)]);
  const far = [codeAt(-3), codeAt(3)].find((code) => !window.has(code))!;
  let unmatched = '000000';
  while (window.has(unmatched)) unmatched = String(Number(unmatched) + 1).padStart(6, '0');
  for (const code of ['', '12345', '1234567', '12345a', '１２３４５６', ` ${codeAt(0)}`]) {
    expect(await totp.check(request(code)), code).toBe('wrong');
  }
  expect(await totp.check(request(unmatched))).toBe('wrong');
  expect(await totp.check(request(far))).toBe('wrong');
  expect(store.claims).toEqual([]);
});

it('[AC-F1-06zz] verify stays the boolean of check; port failures propagate from both', async () => {
  const { codeAt, totp, request } = verifierAt(AT);
  expect(await totp.verify(request(codeAt(0)))).toBe(true);
  expect(await totp.verify(request(codeAt(0)))).toBe(false);
  expect(await totp.verify(request('abcdef'))).toBe(false);
  const failing: TotpReplayStore = { consume: () => Promise.reject(new Error('pg down')) };
  const broken = verifierAt(AT, failing);
  await expect(broken.totp.check(broken.request(broken.codeAt(0)))).rejects.toThrow('pg down');
  await expect(broken.totp.verify(broken.request(broken.codeAt(0)))).rejects.toThrow('pg down');
});

it('[AC-F1-06zz] check: a code matching several steps is ok while any of them is free', async () => {
  // Every matched step is tried in ascending order; replay only when all are refused.
  const refused = new Set<bigint>();
  const store: TotpReplayStore = {
    consume: (claim) => Promise.resolve(!refused.has(claim.timeStep)),
  };
  const { clock, codeAt, totp, request } = verifierAt(AT, store);
  const current = totpTimeStep(clock.now());
  refused.add(current - 1n).add(current);
  expect(await totp.check(request(codeAt(0)))).toBe(codeAt(1) === codeAt(0) ? 'ok' : 'replay');
  refused.add(current + 1n);
  expect(await totp.check(request(codeAt(0)))).toBe('replay');
});
