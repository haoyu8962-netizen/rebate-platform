import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { kmsNames, marker, master, nodeFixture, other, put, read } from './kit.ts';

const rings = ['keyring.json', 'prior-identity-keyring.json'];
const masterFile = 'secrets-app/master.key';
const receipt = 'keys-backup.sha256';
const appOnly = [
  'DATABASE_READ_URL',
  'DATABASE_MAINT_URL',
  'REDIS_URL',
  'TRUSTED_PROXIES',
  'ADMIN_TOKEN_SIGNING_KEY',
  'ADMIN_IP_ALLOWLIST',
  'CONFIG_SIGN_KEY_FILE',
  'CONFIG_SIGN_KEY_ID',
  'PDD_CLIENT_ID',
  'TAOBAO_APP_KEY',
  'JD_APP_KEY',
  'DATAOKE_APP_KEY',
  'SMS_ACCESS_KEY_ID',
  'SMS_ACCESS_KEY_SECRET',
  'SMS_SIGN_NAME',
  'SMS_TEMPLATE_VERIFY_CODE',
];

function prepared(confirmed = true) {
  const node = nodeFixture();
  const { etc, stub, run } = node;
  const file = (name: string) => join(etc, name);
  const common = `DATABASE_URL=${marker}
AGENT_USER_HASH_KEY=${master}
FIELD_KEY_PROVIDER=kms
PRIOR_IDENTITY_KEY_PROVIDER=kms
FIELD_KEYRING_FILE=/run/couli-keys/keyring.json
PRIOR_IDENTITY_KEYRING_FILE=/run/couli-keys/prior-identity-keyring.json
KMS_SECRET_DIR=/run/couli-secrets
`;
  put(file('app.env'), common + appOnly.map((key) => `${key}=${marker}\n`).join(''));
  put(file('payout.env'), common + 'PAYOUT_MODE=dry_run\n');
  const url = `${marker}?sslmode=verify-ca&uselibpqcompat=true`;
  put(file('migrator.env'), `MIGRATOR_DATABASE_URL=${url}`);
  mkdirSync(file('agent-prompts'));
  for (const path of [
    'pgbackrest/pgbackrest.conf',
    'pki/ca.crt',
    'jwt/es256.pem',
    'jwt/key-id',
    'jwt-pub/es256.pub.pem',
    'jwt-pub/key-id',
    'config-sign/es256.pem',
    'secrets-app/union/pdd/client-secret',
    'secrets-app/union/taobao/app-secret',
    'secrets-app/union/jd/app-secret',
    'secrets-app/union/dataoke/app-secret',
  ]) {
    put(file(path), marker);
  }
  for (const suffix of ['', '-payout']) {
    put(file(suffix ? 'secrets-payout/master.key' : masterFile), master + '\n');
    for (const ring of rings) put(file(`keys${suffix}/${ring}`), JSON.stringify({ marker, ring }));
  }
  if (confirmed) put(file(receipt), createHash('sha256').update(master + '\n').digest('hex'));

  // Only the synthetic owners need emulation. Size, mode and file contents remain real.
  stub(
    'stat',
    `if [[ "$1 $2" == "-c %u" ]]; then
  case "$3" in
    */pgbackrest/*) echo 999 ;;
    */keys-payout/*|*/secrets-payout/*) echo 20002 ;;
    *.env) exec /usr/bin/stat "$@" ;;
    *) echo 20001 ;;
  esac
else
  exec /usr/bin/stat "$@"
fi`,
  );
  stub('df', 'echo "30%"');
  stub(
    'docker',
    `case "$1" in
  image|run) exit 0 ;;
  inspect) echo healthy ;;
  ps) echo couli-prod-api-1 ;;
  *) exit 97 ;;
esac`,
  );
  function check(ok: boolean) {
    const { output, status } = run('preflight.sh', ['candidate']);
    expect(status, output).toBe(ok ? 0 : 1);
    if (!ok) expect(output).toContain('[preflight] PROBLEM:');
  }
  return { ...node, file, check };
}

it('[AC-B1-26c#15] D3/D4/D6/D10 preflight admits the confirmed dry_run baseline', () => {
  prepared().check(true);
});

const refusals = [
  ['D3', 'payout', 'PAYOUT_MODE', 'live'],
  ...['app', 'payout'].flatMap((entry) => [
    ['D4', entry, 'KMS_SECRET_DIR', ''],
    ['D4', entry, 'KMS_SECRET_DIR', 'relative/secrets'],
    ['D4', entry, 'FIELD_KEY_PROVIDER', 'local'],
    ...kmsNames.map((key) => ['D4', entry, key, marker]),
  ]),
  ...['REDIS_URL', 'COULI_JWT_DIR', 'JWT_PRIVATE_KEY_PEM', 'CONFIG_SIGN_KEY_FILE'].map(
    (key) => ['D10', 'payout', key, marker],
  ),
];

it.each(refusals)('[AC-B1-26c#16] %s preflight refuses %s.env %s (%#)', (_, entry, key, val) => {
  const { file, check } = prepared();
  const path = file(`${entry}.env`);
  const rest = read(path).replace(new RegExp(`^${key}=.*\\n`, 'm'), '');
  put(path, `${rest}${key}=${val}\n`);
  check(false);
});

it.each([
  'secrets-app/payout/alipay/app-cert',
  'secrets-payout/payout/alipay/app-private-key',
  'secrets-payout/union/pdd/client-secret',
])('[AC-B1-26c#17] D2/D3 preflight rejects unexpected file %s', (name) => {
  const { file, check } = prepared();
  put(file(name), marker);
  check(false);
});

it.each([masterFile, 'secrets-payout/master.key'])(
  '[AC-B1-26c#18] D6 a different master at %s invalidates release clearance',
  (name) => {
    const { file, check } = prepared();
    put(file(name), other + '\n');
    check(false);
  },
);

function archive() {
  const { root, stub, run, file, check } = prepared(false);
  // Only relocate the /run workspace and replace terminal input. Real tar, OpenSSL
  // encryption/decryption, comparison and the confirmation record are under test.
  stub(
    'mktemp',
    `if [[ "$1" == -d && "$2" == /run/couli-keys-confirm.* ]]; then
  exec /usr/bin/mktemp -d "$HOME/confirm.XXXXXX"
fi
exec /usr/bin/mktemp "$@"`,
  );
  stub(
    'openssl',
    `if [[ "$1" == enc ]]; then exec /usr/bin/openssl "$@" -pass env:PHRASE; fi
exec /usr/bin/openssl "$@"`,
  );
  const backup = join(root, 'offline.enc');
  function action(mode: string, phrase = marker) {
    return run('backup/backup-keys.sh', [mode, backup], { PHRASE: phrase }).status;
  }
  expect(action('create')).toBe(0);
  expect(statSync(backup).size).toBeGreaterThan(0);
  for (const secret of [master, marker]) expect(read(backup).includes(secret)).toBe(false);
  expect(existsSync(file(receipt))).toBe(false);
  return { action, check, file };
}

it('[AC-B1-26c#19] D6 creation alone cannot release, confirmation works until rotation', () => {
  const { action, check, file } = archive();
  check(false);
  expect(action('confirm')).toBe(0);
  check(true);
  for (const path of [masterFile, 'secrets-payout/master.key']) put(file(path), other + '\n');
  check(false);
});

it.each(['wrong passphrase', masterFile, ...rings.map((ring) => `keys/${ring}`)])(
  '[AC-B1-26c#20] D6/D7 no confirmation on mismatch of %s',
  (change) => {
    const { action, file, check } = archive();
    const wrong = change === 'wrong passphrase';
    if (!wrong) put(file(change), other + '\n');
    expect(action('confirm', wrong ? other : marker)).toBe(1);
    expect(existsSync(file(receipt))).toBe(false);
    check(false);
  },
);

function bootstrap() {
  const node = nodeFixture();
  node.stub('chown', 'echo "chown $*" >> "$TRACE"');
  node.stub(
    'install',
    `echo "install $*" >> "$TRACE"
args=()
while (( $# )); do
  case "$1" in
    -o|-g) shift 2 ;;
    *) args+=("$1"); shift ;;
  esac
done
exec /usr/bin/install "\${args[@]}"`,
  );
  return node;
}

it('[AC-B1-26c#21] D2/D5/D7 init-keys refuses a second run without changing either copy', () => {
  const { etc, stub, run, canaries, trace } = bootstrap();
  const dirs = ['secrets-app', 'secrets-payout', 'keys', 'keys-payout'];
  for (const dir of dirs) mkdirSync(join(etc, dir));
  stub(
    'docker',
    `[[ "$1" == run && "$*" == *"keyring-init-kms.ts"* ]]
for arg in "$@"; do
  if [[ "$arg" == *"/out:/out" ]]; then out="\${arg%:/out}"; fi
done
printf '%s' "$CANARY-\${!#}" > "$out/$(basename "\${!#}")"`,
  );
  const init = () => run('init-keys.sh', ['candidate', '--production']);
  const first = init();
  expect(first.status).toBe(0);
  const value = read(join(etc, masterFile)).trim();
  expect(value).toMatch(/^[a-f0-9]{64}$/);
  expect(first.output.includes(value)).toBe(false);
  canaries.push(value);
  const operations = read(trace);
  for (const [uid, secrets, keys] of [
    ['20001', 'secrets-app', 'keys'],
    ['20002', 'secrets-payout', 'keys-payout'],
  ] as const) {
    expect(operations).toContain(`chown ${uid}:${uid} ${etc}/${secrets} ${etc}/${keys}`);
    const installs = operations.split('\n').filter((line) => line.includes(`-o ${uid} -g ${uid}`));
    expect(installs.some((line) => line.endsWith(` ${etc}/${secrets}/master.key`))).toBe(true);
    expect(installs.some((line) => line.endsWith(` ${etc}/${keys}/`))).toBe(true);
  }
  const snapshot = () =>
    dirs.map((dir) => {
      const path = join(etc, dir);
      const names = readdirSync(path).sort();
      expect(names).toEqual(dir.startsWith('keys') ? rings : ['master.key']);
      expect(statSync(path).mode & 0o077).toBe(0);
      return names.map((name) => {
        const file = join(path, name);
        expect(statSync(file).mode & 0o077).toBe(0);
        return read(file);
      });
    });
  const before = snapshot();
  expect(before[0]).toEqual(before[1]);
  expect(before[2]).toEqual(before[3]);
  expect(init().status).toBe(2);
  expect(read(trace)).toBe(operations);
  expect(snapshot()).toEqual(before);
});

it('[AC-B1-26c#22] D1/D7/D10 init-node keeps application secrets out of payout and output', () => {
  const { etc, stub, run } = bootstrap();
  put(join(etc, 'pgbackrest/pgbackrest.conf'), marker);
  stub('docker', 'case "$1" in image|compose|exec) exit 0 ;; *) exit 97 ;; esac');
  const { status, output } = run('init-node.sh', ['--production']);
  expect(status).toBe(0);
  const payout = read(join(etc, 'payout.env'));
  expect(payout).toContain('PAYOUT_MODE=dry_run');
  expect(payout).toContain('DATABASE_URL=postgres://couli_payout:');
  expect(payout).not.toMatch(/REDIS|JWT|CONFIG_SIGN|ADMIN_TOKEN/);
  for (const name of ['app.env', 'payout.env', 'migrator.env']) {
    const path = join(etc, name);
    expect(statSync(path).mode & 0o077).toBe(0);
    const secrets = read(path).matchAll(/(?:KEY=|:)([a-zA-Z0-9_-]{32,})(?:@|$)/gm);
    const values = Array.from(secrets, (match) => match[1] ?? '');
    expect(values.length).toBeGreaterThan(0);
    for (const secret of values) expect(output.includes(secret)).toBe(false);
  }
});
