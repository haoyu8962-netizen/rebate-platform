import { expect, it } from 'vitest';
import { initialised } from './kit.ts';

// The login pigsty/install.sh creates for the exporter. CREATE DATABASE lets PUBLIC connect,
// init-node.sh takes that away, and without its own grant the exporter sees no table sizes.
const login = 'dbuser_monitor';

it('[AC-B1-26e#1] C8 the monitoring login may connect to the business database and nothing more', () => {
  const { sql } = initialised();
  const statements = sql.split(';').map((text) => text.replace(/\s+/g, ' ').trim());
  const position = (pattern: RegExp) => statements.findIndex((text) => pattern.test(text));
  const revoked = position(/^REVOKE CONNECT ON DATABASE couli FROM PUBLIC$/);
  const granted = position(new RegExp(`^GRANT CONNECT ON DATABASE couli TO .*\\b${login}\\b`));
  expect(revoked).toBeGreaterThan(-1);
  expect(granted).toBeGreaterThan(revoked);
  // CONNECT is all it gets: no other statement names it, or the groups it belongs to.
  const others = statements.filter((_, index) => index !== granted);
  for (const name of [login, 'pg_monitor', 'dbrole_readonly']) {
    expect(others.filter((text) => new RegExp(`\\b${name}\\b`).test(text))).toEqual([]);
  }
  expect(statements[granted]).not.toMatch(/WITH GRANT OPTION/i);
});

it('[AC-B1-26e#2] D1 the business database stays closed to every login that is not named', () => {
  const { sql } = initialised();
  const statements = sql.split(';').map((text) => text.replace(/\s+/g, ' ').trim());
  // Every grant on the database counts, however it is written: one, of CONNECT alone.
  const grants = statements.filter((text) => /^GRANT .*\bON DATABASE .*\bcouli\b/i.test(text));
  expect(grants).toHaveLength(1);
  const names = /^GRANT CONNECT ON DATABASE couli TO ([\w, ]+)$/.exec(grants[0] ?? '')?.[1] ?? '';
  expect(names.split(', ').sort()).toEqual([
    'couli_app',
    'couli_maint',
    'couli_payout',
    'couli_readonly',
    login,
  ]);
});
