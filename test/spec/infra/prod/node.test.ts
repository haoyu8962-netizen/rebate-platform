import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import {
  bootstrap,
  initialised,
  kmsNames,
  marker,
  master,
  nodeFixture,
  other,
  prod,
  put,
  read,
} from './kit.ts';

const rings = ['keyring.json', 'prior-identity-keyring.json'];
const masterFile = 'secrets-app/master.key';
const receipt = 'keys-backup.sha256';
const encrypted = `[global]
repo1-type=s3
repo1-s3-endpoint=oss-cn-shanghai-internal.aliyuncs.com
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=${marker}
`;
const payoutRule = 'hostssl couli couli_payout 10.78.42.2/32 scram-sha-256\n';
const adminOnly = ['ADMIN_TOKEN_SIGNING_KEY', 'ADMIN_IP_ALLOWLIST'];
const appOnly = [
  'DATABASE_READ_URL',
  'DATABASE_MAINT_URL',
  'REDIS_URL',
  'TRUSTED_PROXIES',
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

function prepared(confirmed = true, wrongOwner = '') {
  const node = nodeFixture();
  const { root, etc, stub, run } = node;
  const file = (name: string) => join(etc, name);
  const common = `DATABASE_URL=${marker}
AGENT_USER_HASH_KEY=${master}
FIELD_KEY_PROVIDER=kms
PRIOR_IDENTITY_KEY_PROVIDER=kms
FIELD_KEYRING_FILE=/run/couli-keys/keyring.json
PRIOR_IDENTITY_KEYRING_FILE=/run/couli-keys/prior-identity-keyring.json
KMS_SECRET_DIR=/run/couli-secrets
`;
  const settings = (keys: string[]) => keys.map((key) => `${key}=${marker}\n`).join('');
  put(file('app.env'), common + settings(appOnly));
  put(file('admin.env'), settings(adminOnly));
  put(file('payout.env'), common + 'PAYOUT_MODE=dry_run\n');
  const url = `${marker}?sslmode=verify-ca&uselibpqcompat=true`;
  put(file('migrator.env'), `MIGRATOR_DATABASE_URL=${url}`);
  mkdirSync(file('agent-prompts'));
  for (const path of [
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
  put(join(root, 'etc/pgbackrest/pgbackrest.conf'), encrypted);
  put(join(root, 'pg/data/pg_hba.conf'), payoutRule);
  for (const suffix of ['', '-payout']) {
    put(file(suffix ? 'secrets-payout/master.key' : masterFile), master + '\n');
    for (const ring of rings) put(file(`keys${suffix}/${ring}`), JSON.stringify({ marker, ring }));
  }
  if (confirmed) {
    const files = [masterFile, ...rings.map((ring) => `keys/${ring}`)];
    const lines = files.map((path) => {
      const content = read(file(path));
      const digest = createHash('sha256').update(content).digest('hex');
      return `${digest}  ${path}\n`;
    });
    put(file(receipt), lines.join(''));
  }

  // Only the synthetic owners need emulation. Size, mode and file contents remain real.
  stub(
    'stat',
    `if [[ "$1 $2" == "-c %u" ]]; then
  case "$3" in
    "${file(wrongOwner)}") echo 65534 ;;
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
  image) [[ "$*" == "image inspect $EXPECTED_IMAGE" ]]; echo inspected >> "$TRACE" ;;
  run)
    [[ "$*" == *" $EXPECTED_IMAGE "* ]]
    case "$*" in
      *"--network none "*) echo ran >> "$TRACE" ;;
      *)
        # What the entries answer: NETWORK WANTED HOST PORT.
        asked="$(sed -E 's/.*--network ([^ ]+) .* (open|closed) ([^ ]+) ([^ ]+)$/\\1 \\2 \\3 \\4/' <<< "$*")"
        echo "asked $asked" >> "$TRACE"
        [[ "$asked" != "$CUT_OFF" ]] ;;
    esac ;;
  inspect) [[ "$3" == '{{.State.Health.Status}}' ]]; echo healthy ;;
  ps) [[ "$2" == --format ]]; printf '%s\\n' couli-prod-api-1 $RUNNING ;;
  *) exit 97 ;;
esac`,
  );
  function check(ok: boolean, image = 'couli-api:candidate', cutOff = '-', running = '') {
    const { output, status } = run('preflight.sh', ['candidate'], {
      RUNNING: running,
      EXPECTED_IMAGE: image,
      CUT_OFF: cutOff,
    });
    expect(status, output).toBe(ok ? 0 : 1);
    if (!ok) expect(output).toContain('[preflight] PROBLEM:');
    return output;
  }
  return { ...node, file, check };
}

it('[AC-B1-26c#15] D3/D4/D6/D10 preflight admits the confirmed dry_run baseline', () => {
  prepared().check(true);
});

const entries = [
  'couli-prod-app open 10.78.42.1 5433',
  'couli-prod-app open 10.78.42.1 5434',
  'couli-prod-app open 10.78.42.1 6379',
  'couli-prod-payout open 10.78.42.2 5433',
  'couli-prod-payout closed 10.78.42.1 6379',
  'couli-prod-payout closed 10.78.42.1 5433',
  'couli-prod-app closed 10.78.42.2 5433',
];
it.each(entries)('[AC-B1-26c#69] D10 BR-WDR-13 preflight refuses unless %s', (entry) => {
  const { check, trace } = prepared();
  const [network = '', want = ''] = entry.split(' ');
  const output = check(false, undefined, entry);
  expect(output).toContain(`must be ${want} from network ${network} `);
  expect(output).toContain('[preflight] 1 problem(s)');
  const asked = read(trace).split('\n');
  expect(asked.filter((line) => line.startsWith('asked ')).map((line) => line.slice(6))).toEqual(
    entries,
  );
});

it.each([
  ['the entry of the applications', payoutRule.replace('42.2', '42.1')],
  ['a second entry', `${payoutRule}hostssl couli couli_payout 0.0.0.0/0 scram-sha-256\n`],
  ['no encryption', payoutRule.replace('hostssl', 'host')],
  ['nowhere', '# hostssl couli couli_payout 10.78.42.2/32 scram-sha-256\n'],
])('[AC-B1-26c#79] D10 BR-WDR-13 preflight refuses payout logging in from %s', (_, rules) => {
  const { root, check } = prepared();
  put(join(root, 'pg/data/pg_hba.conf'), rules);
  const output = check(false);
  expect(output).toContain('couli_payout must have exactly one line');
  expect(output).toContain('[preflight] 1 problem(s)');
});

it.each([
  ['a repository on this machine', encrypted.replace('=s3', '=posix')],
  ['no encryption', encrypted.replace('=aes-256-cbc', '=none')],
  ['an override for the stanza', `${encrypted}[couli-prod]\nrepo1-type = posix\n`],
  ['a bucket on this machine', encrypted.replace(/endpoint=.*/, 'endpoint=127.0.0.1')],
  ['a disabled line', encrypted.replace('repo1-cipher-type', '#repo1-cipher-type')],
])('[AC-B1-26c#70] C8 preflight refuses database backups with %s', (_, text) => {
  const { root, check } = prepared();
  put(join(root, 'etc/pgbackrest/pgbackrest.conf'), text);
  expect(check(false)).toContain('[preflight] 1 problem(s)');
});

// One file of every kind the check covers: a union key is placed by hand and has no other guard.
const guarded = [
  masterFile,
  'secrets-payout/master.key',
  'secrets-app/union/pdd/client-secret',
  'keys/keyring.json',
  'config-sign/es256.pem',
];
it.each([...guarded, 'app.env'])(
  '[AC-B1-26c#58] D1 preflight refuses world-readable %s',
  (name) => {
    const { file, check } = prepared();
    chmodSync(file(name), 0o644);
    check(false);
  },
);

it.each(guarded)('[AC-B1-26c#59] D1 preflight refuses %s owned by the wrong user', (name) => {
  prepared(true, name).check(false);
});

it('[AC-B1-26c#40] C2 preflight checks the retained image for a successful tag', () => {
  const { state, check } = prepared();
  put(join(state, 'history'), '1 candidate\n2 later\n');
  check(true, 'couli-prod-api:candidate');
});

it('[AC-B1-26c#51] C10 preflight inspects and runs the supplied immutable image', () => {
  const { run, trace } = prepared();
  const id = 'sha256:' + 'c'.repeat(64);
  const { status, output } = run('preflight.sh', ['candidate'], {
    COULI_PROD_IMAGE: id,
    RUNNING: '',
    EXPECTED_IMAGE: id,
    CUT_OFF: '-',
  });
  expect(status, output).toBe(0);
  expect(read(trace).split('\n')).toEqual(expect.arrayContaining(['inspected', 'ran']));
});

const forbidden = ['REDIS_URL', 'COULI_JWT_DIR', 'JWT_PRIVATE_KEY_PEM', 'CONFIG_SIGN_KEY_FILE'];
const refusals = [
  ['D3', 'payout', 'PAYOUT_MODE', 'live'],
  ...adminOnly.map((key) => ['C1', 'admin', key, '']),
  ['C1', 'admin', 'DATABASE_URL', marker],
  ['C7', 'payout', 'SMS_ACCESS_KEY_SECRET', marker],
  ['C7', 'payout', 'UNKNOWN_SETTING', marker],
  ...['app', 'payout'].flatMap((entry) => [
    ['C1', entry, 'ADMIN_TOKEN_SIGNING_KEY', marker],
    ['C7', entry, 'KMS_SECRET_DIR', '/run/another-directory'],
    ['D4', entry, 'KMS_SECRET_DIR', ''],
    ['D4', entry, 'KMS_SECRET_DIR', 'relative/secrets'],
    ['D4', entry, 'FIELD_KEY_PROVIDER', 'local'],
    ...kmsNames.map((key) => ['D4', entry, key, marker]),
  ]),
  ...forbidden.map((key) => ['D10', 'payout', key, marker]),
];

// The value stands before the name: NAME=value in a title looks like a secret to gitleaks.
const titled = refusals.map(([clause = '', entry = '', key = '', val = '']) => {
  return [clause, val || 'nothing', `${entry}.env ${key}`, entry, key, val] as const;
});
it.each(titled)('[AC-B1-26c#16] %s preflight refuses %s in %s', (_, __, ___, entry, key, val) => {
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

const payoutRings = rings.map((ring) => `keys-payout/${ring}`);
it.each([masterFile, 'secrets-payout/master.key', ...payoutRings])(
  '[AC-B1-26c#18] C5/D6 a different copy at %s invalidates release clearance',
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
  expect(existsSync(backup)).toBe(true);
  expect(statSync(backup).size).toBeGreaterThan(0);
  for (const secret of [master, marker]) expect(read(backup).includes(secret)).toBe(false);
  expect(existsSync(file(receipt))).toBe(false);
  return { action, check, file, stub };
}

it('[AC-B1-26c#48] C14 confirmation covers only the keys decrypted from the backup', () => {
  const { action, check, file, stub } = archive();
  const original = read(file(masterFile));
  const digest = createHash('sha256').update(original).digest('hex');
  put(file('replacement'), other + '\n');
  // Rotate both live copies after a successful comparison. The two processes still
  // agree, so only the receipt can prevent release with the unbacked-up master.
  stub(
    'cmp',
    `/usr/bin/cmp "$@"
etc="$HOME/etc/couli-prod"
if [[ "\${!#}" == "$etc/secrets-app/master.key" && -f "$etc/replacement" ]]; then
  cp "$etc/replacement" "$etc/secrets-payout/master.key"
  mv "$etc/replacement" "$etc/secrets-app/master.key"
fi`,
  );
  expect(action('confirm')).toBe(0);
  for (const path of [masterFile, 'secrets-payout/master.key']) {
    expect(read(file(path)) === other + '\n').toBe(true);
  }
  expect(read(file(receipt)).split('\n')).toContain(`${digest}  ${masterFile}`);
  check(false);
});

it.each(['master.key', ...rings])(
  '[AC-B1-26c#19] C5/D6 confirmation is required and expires when both copies of %s change',
  (name) => {
    const { action, check, file } = archive();
    check(false);
    expect(action('confirm')).toBe(0);
    check(true);
    const masterKey = name === 'master.key';
    const dirs = masterKey ? ['secrets-app', 'secrets-payout'] : ['keys', 'keys-payout'];
    const changed = masterKey ? other + '\n' : JSON.stringify({ other, ring: name });
    for (const dir of dirs) put(file(`${dir}/${name}`), changed);
    check(false);
  },
);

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

function keyFixture() {
  const node = bootstrap();
  const { etc, stub, run } = node;
  const dirs = ['secrets-app', 'secrets-payout', 'keys', 'keys-payout'];
  for (const dir of dirs) mkdirSync(join(etc, dir));
  // Start the contender while the first run is generating its first ring, before any
  // final file exists. Close the inherited lock descriptor and use the real flock.
  stub(
    'docker',
    `[[ "$1" == run && "$*" == *"keyring-init-kms.ts"* ]]
echo "generate \${!#}" >> "$TRACE"
if [[ -n "$CONTENDER" && "\${!#}" == /out/keyring.json ]]; then
  [[ ! -e "$HOME/etc/couli-prod/secrets-app/master.key" ]]
  status=0
  CONTENDER='' bash "$CONTENDER" candidate --production 9>&- || status=$?
  echo "contender $status" >> "$TRACE"
fi
for arg in "$@"; do
  if [[ "$arg" == *"/out:/out" ]]; then out="\${arg%:/out}"; fi
done
printf '%s' "$CANARY-\${!#}" > "$out/$(basename "\${!#}")"`,
  );
  function init(concurrent = false) {
    return run('init-keys.sh', ['candidate', '--production'], {
      CONTENDER: concurrent ? join(prod, 'init-keys.sh') : '',
    });
  }
  return { ...node, dirs, init };
}

it('[AC-B1-26c#35] C6 concurrent init-keys refuses the contender before generation', () => {
  const { init, trace, etc } = keyFixture();
  const result = init(true);
  expect(result.status).toBe(0);
  const events = read(trace).split('\n');
  expect(events.filter((line) => /^(generate|contender) /.test(line))).toEqual([
    'generate /out/keyring.json',
    'contender 2',
    'generate /out/prior-identity-keyring.json',
  ]);
  const value = read(join(etc, masterFile)).trim();
  expect(value).toMatch(/^[a-f0-9]{64}$/);
  expect(result.output.includes(value)).toBe(false);
  expect(read(join(etc, 'secrets-payout/master.key')).trim()).toBe(value);
});

const appRings = rings.map((ring) => `keys/${ring}`);
it.each([masterFile, 'secrets-payout/master.key', ...appRings, ...payoutRings])(
  '[AC-B1-26c#60] D5 init-keys changes nothing when only %s survives',
  (name) => {
    const { etc, dirs, init, trace } = keyFixture();
    const path = join(etc, name);
    const content = name.endsWith('.key') ? master + '\n' : JSON.stringify({ marker });
    put(path, content, 0o400);
    expect(init().status).toBe(2);
    expect(read(trace)).toBe('');
    const files = dirs.flatMap((dir) => readdirSync(join(etc, dir)).map((f) => `${dir}/${f}`));
    expect(files).toEqual([name]);
    expect(read(path) === content).toBe(true);
    expect(statSync(path).mode & 0o777).toBe(0o400);
  },
);

it('[AC-B1-26c#21] D2/D5/D7 init-keys refuses a second run without changing either copy', () => {
  const { etc, dirs, init, canaries, trace } = keyFixture();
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
  const { etc, output, sql, run } = initialised();
  const payout = read(join(etc, 'payout.env'));
  expect(payout).toContain('PAYOUT_MODE=dry_run');
  expect(payout).toContain('DATABASE_URL=postgres://couli_payout:');
  expect(payout).not.toMatch(/REDIS|JWT|CONFIG_SIGN|ADMIN_TOKEN/);
  const settings = Array.from(payout.matchAll(/^([^#=\s]+)=/gm), (match) => match[1]);
  expect(settings.sort()).toEqual([
    'AGENT_USER_HASH_KEY',
    'DATABASE_URL',
    'FIELD_KEYRING_FILE',
    'FIELD_KEY_PROVIDER',
    'KMS_SECRET_DIR',
    'PAYOUT_MODE',
    'PRIOR_IDENTITY_KEYRING_FILE',
    'PRIOR_IDENTITY_KEY_PROVIDER',
  ]);
  const admin = read(join(etc, 'admin.env'));
  expect(admin).toMatch(/^ADMIN_TOKEN_SIGNING_KEY=.+$/m);
  expect(admin).toMatch(/^ADMIN_IP_ALLOWLIST=/m);
  for (const name of ['app.env', 'admin.env', 'payout.env', 'migrator.env']) {
    const path = join(etc, name);
    if (name !== 'admin.env') expect(read(path)).not.toMatch(/^ADMIN_/m);
    if (name === 'app.env' || name === 'payout.env') {
      expect(read(path)).toMatch(/^KMS_SECRET_DIR=\/run\/couli-secrets$/m);
    }
    expect(statSync(path).mode & 0o077).toBe(0);
    const secrets = read(path).matchAll(/(?:KEY=|:)([a-zA-Z0-9_-]{32,})(?:@|$)/gm);
    const values = Array.from(secrets, (match) => match[1] ?? '');
    expect(values.length).toBeGreaterThan(0);
    for (const secret of values) expect(output.includes(secret)).toBe(false);
  }
  // The five roles, one password each, and the database every process is pointed at.
  const passwords = Array.from(sql.matchAll(/ALTER ROLE couli_(\w+) PASSWORD '(\w+)'/g));
  expect(passwords.map((match) => match[1])).toEqual([
    'migrator',
    'app',
    'payout',
    'readonly',
    'maint',
  ]);
  expect(new Set(passwords.map((match) => match[2])).size).toBe(5);
  const all = ['app.env', 'payout.env', 'migrator.env']
    .map((name) => read(join(etc, name)))
    .join('');
  for (const [, role = '', password = ''] of passwords) {
    const entry = { payout: '2:5433', readonly: '1:5434' }[role] ?? '1:5433';
    expect(all).toContain(`postgres://couli_${role}:${password}@10.78.42.${entry}/couli?`);
  }
  expect(all.match(/sslmode=verify-ca&sslrootcert=\/etc\/pki\/ca\.crt/g)).toHaveLength(5);
  expect(read(join(etc, 'pki/ca.crt'))).toBe('fixture authority\n');
  expect(run('init-node.sh', ['--production']).status).toBe(2);
});

it('[AC-B1-26c#71] D10 init-node refuses before Pigsty has installed the database', () => {
  const { etc, run, trace } = bootstrap();
  expect(run('init-node.sh', ['--production']).status).toBe(2);
  expect(read(trace)).toBe('');
  expect(readdirSync(etc)).toEqual([]);
});

// The database as check.sh sees it: writable, archiving, backed up HOURS ago.
function database(writable = 't', failing = 'f', hours = 0) {
  return `case "$*" in
  *"/psql "*pg_is_in_recovery*) echo ${writable} ;;
  *"/psql "*pg_stat_archiver*) echo ${failing} ;;
  *"pgbackrest --stanza=couli-prod "*" info") echo "[{\\"stop\\":$(( $(date +%s) - ${hours} * 3600 ))}]" ;;
  *) exit 97 ;;
esac`;
}

// The entries and Redis as check.sh asks for them.
function answering({ root, stub }: ReturnType<typeof nodeFixture>, refused = '-') {
  put(join(root, 'etc/redis/redis-prod-1-6379.conf'), `requirepass ${marker}\n`);
  stub(
    'redis-cli',
    `[[ "$*" == "-h 10.78.42.1 ping" && "$REDISCLI_AUTH" == "${marker}" && "${refused}" != redis ]]; echo PONG`,
  );
  stub('pg_isready', `[[ "$*" == "-q -t 5 -h "* && "$*" != *" -h ${refused}" ]]`);
  stub(
    'systemctl',
    `[[ "$1 $2" == "is-active -q" && "$3" != "$(cat "$HOME/down" 2> /dev/null).service" ]]`,
  );
  put(join(root, 'alerts'), '[{"labels":{"alertname":"PostgresRestart","severity":"INFO"}}]');
  stub(
    'curl',
    `for address; do :; done
[[ "$address" == http://127.0.0.1:* && "$address" != *":$(cat "$HOME/stopped" 2> /dev/null || echo -)/"* ]]
[[ "$address" != */api/v2/alerts* ]] || cat "$HOME/alerts"`,
  );
}

it.each([
  ['Redis 连不上', 'redis'],
  ['数据库入口 10.78.42.1:5433 连不上', '10.78.42.1 -p 5433'],
  ['数据库入口 10.78.42.2:5433 连不上', '10.78.42.2 -p 5433'],
])('[AC-B1-26c#86] C8 check.sh reports %s', (problem, refused) => {
  const node = nodeFixture();
  node.stub('docker', 'echo healthy');
  node.stub('df', 'echo 10%');
  node.stub('awk', 'echo 4096');
  node.stub('runuser', database());
  answering(node, refused);
  const { status, output } = node.run('check.sh', []);
  expect(status).toBe(1);
  expect(output.trim()).toBe(problem);
});

it.each(['couli-staging-api-1', 'couli-pg', 'couli-redis'])(
  '[AC-B1-26c#93] D8 production does not run beside %s of staging',
  (name) => {
    const output = prepared().check(false, undefined, undefined, name);
    expect(output).toContain('[preflight] 1 problem(s)');
    expect(output).toContain('staging');
    const node = nodeFixture();
    node.stub('docker', `[[ "$1" == ps ]] && echo ${name} || echo healthy`);
    node.stub('df', 'echo 10%');
    node.stub('awk', 'echo 4096');
    node.stub('runuser', database());
    answering(node);
    expect(node.run('check.sh', []).output.trim()).toBe('测试环境在运行：正式环境运行时要停着');
  },
);

it('[AC-B1-26c#96] D8 staging counts as running while docker does not answer', () => {
  // Only the first question fails: docker is back for everything after it.
  const once = `if [[ "$1 $2" == "ps --format" && ! -e "$HOME/asked" ]]; then touch "$HOME/asked"; exit 1; fi`;
  const node = prepared();
  const real = read(join(node.bin, 'docker')).replace(/^#!.*\nset -eu\n/, '');
  node.stub('docker', `${once}\n${real}`);
  const output = node.check(false);
  expect(output).toContain('[preflight] 1 problem(s)');
  expect(output).toContain('whether staging is stopped');
  const host = nodeFixture();
  host.stub('docker', `${once}\necho healthy`);
  host.stub('df', 'echo 10%');
  host.stub('awk', 'echo 4096');
  host.stub('runuser', database());
  answering(host);
  expect(host.run('check.sh', []).output.trim()).toBe('Docker 查不到容器，不能确认测试环境停着');
});

it.each([
  'vmetrics',
  'vlogs',
  'vmalert',
  'alertmanager',
  'grafana-server',
  'vector',
  'node_exporter',
  'pg_exporter',
  'pgbackrest_exporter',
  'redis_exporter',
])('[AC-B1-26c#97] C8 check.sh reports %s down while the others answer', (unit) => {
  const node = nodeFixture();
  node.stub('docker', 'echo healthy');
  node.stub('df', 'echo 10%');
  node.stub('awk', 'echo 4096');
  node.stub('runuser', database());
  answering(node);
  put(join(node.root, 'down'), unit);
  const { status, output } = node.run('check.sh', []);
  expect(output.trim()).toBe(`监控服务没在运行：${unit}`);
  expect(status).toBe(1);
});

const alert = (name: string, severity: string) => ({ labels: { alertname: name, severity } });
it.each([
  ['nothing for the dashboards', '-', [alert('PostgresRestart', 'INFO')], ''],
  [
    'alerts, once each',
    '-',
    [alert('RedisDown', 'CRIT'), alert('NodeFsSpaceFull', 'WARN'), alert('RedisDown', 'CRIT')],
    '监控告警：NodeFsSpaceFull RedisDown',
  ],
  ['a stopped sender', '9059', [], '监控停了，图表和它的告警都没有'],
  ['a stopped store', '8428', [], '监控停了，图表和它的告警都没有'],
  ['stopped rules', '8880', [], '监控停了，图表和它的告警都没有'],
])('[AC-B1-26c#94] C8 check.sh passes on %s from the monitoring', (_, stopped, alerts, problem) => {
  const node = nodeFixture();
  node.stub('docker', 'echo healthy');
  node.stub('df', 'echo 10%');
  node.stub('awk', 'echo 4096');
  node.stub('runuser', database());
  answering(node);
  put(join(node.root, 'stopped'), stopped);
  put(join(node.root, 'alerts'), JSON.stringify(alerts));
  const { status, output } = node.run('check.sh', []);
  expect(output.trim()).toBe(problem);
  expect(status).toBe(problem ? 1 : 0);
});

it.each([
  ['数据库连不上或不可写', database('f')],
  ['数据库日志归档失败', database('t', 't')],
  ['超过 26 小时没有成功的备份', database('t', 'f', 27)],
  ['数据库连不上或不可写', 'exit 2'],
])('[AC-B1-26c#72] C8 check.sh reports %s', (problem, body) => {
  const node = nodeFixture();
  const { stub, run } = node;
  stub('docker', 'echo healthy');
  stub('df', 'echo 10%');
  stub('runuser', body);
  answering(node);
  const { status, output } = run('check.sh', []);
  expect(status).toBe(1);
  expect(output).toContain(problem);
});

it.each([
  ['matches the record', '1 a\n2 b\n', 'couli-prod-api:b', 'couli-prod-api:a', ''],
  ['runs another version', '1 a\n2 b\n', 'couli-prod-api:a', 'couli-prod-api:a', '发布记录是 b'],
  ['lost the image to go back to', '1 a\n2 b\n3 b\n', 'couli-prod-api:b', '', '上一版本 a 的镜像'],
  ['lost the image of a like number', '1 01\n2 1\n', 'couli-prod-api:1', '', '上一版本 01 的镜像'],
])('[AC-B1-26c#64] C2 check.sh reports when production %s', (_, history, runs, kept, problem) => {
  const node = nodeFixture();
  const { state, stub, run } = node;
  put(join(state, 'history'), history);
  stub(
    'docker',
    `case "$*" in
  *Config.Image*) echo "$RUNS" ;;
  "image inspect "*) [[ "$3" == "$KEPT" ]] ;;
  *) echo healthy ;;
esac`,
  );
  stub('runuser', database());
  answering(node);
  // The memory of the machine that runs the tests is not under test.
  stub('awk', 'if [[ "$*" == *MemAvailable* ]]; then echo 4096; else exec /usr/bin/awk "$@"; fi');
  // Everything else is healthy, so the exit status is about the release alone.
  stub('df', 'echo 10%');
  const { status, output } = run('check.sh', [], { RUNS: runs, KEPT: kept });
  for (const text of ['发布记录是', '上一版本']) {
    expect(output.includes(text)).toBe(problem !== '' && problem.startsWith(text));
  }
  if (problem) expect(output).toContain(problem);
  expect(status, output).toBe(problem ? 1 : 0);
});
