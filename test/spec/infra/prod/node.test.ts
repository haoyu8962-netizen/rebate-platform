import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { kmsNames, marker, master, nodeFixture, other, prod, put, read } from './kit.ts';

const rings = ['keyring.json', 'prior-identity-keyring.json'];
const masterFile = 'secrets-app/master.key';
const receipt = 'keys-backup.sha256';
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
  const settings = (keys: string[]) => keys.map((key) => `${key}=${marker}\n`).join('');
  put(file('app.env'), common + settings(appOnly));
  put(file('admin.env'), settings(adminOnly));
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
  image) [[ "$*" == "image inspect $EXPECTED_IMAGE" ]]; echo inspected >> "$TRACE" ;;
  run) [[ "$*" == *"--network none $EXPECTED_IMAGE "* ]]; echo ran >> "$TRACE" ;;
  inspect) [[ "$3" == '{{.State.Health.Status}}' ]]; echo healthy ;;
  ps) [[ "$2" == --format ]]; echo couli-prod-api-1 ;;
  *) exit 97 ;;
esac`,
  );
  function check(ok: boolean, image = 'couli-api:candidate') {
    const { output, status } = run('preflight.sh', ['candidate'], { EXPECTED_IMAGE: image });
    expect(status, output).toBe(ok ? 0 : 1);
    if (!ok) expect(output).toContain('[preflight] PROBLEM:');
  }
  return { ...node, file, check };
}

it('[AC-B1-26c#15] D3/D4/D6/D10 preflight admits the confirmed dry_run baseline', () => {
  prepared().check(true);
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
    EXPECTED_IMAGE: id,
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

it.each(refusals)('[AC-B1-26c#16] %s preflight refuses %s.env %s=%s', (_, entry, key, val) => {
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
  const { etc, stub, run } = bootstrap();
  put(join(etc, 'pgbackrest/pgbackrest.conf'), marker);
  stub('docker', 'case "$1" in image|compose|exec) exit 0 ;; *) exit 97 ;; esac');
  const { status, output } = run('init-node.sh', ['--production']);
  expect(status).toBe(0);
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
});

it.each([
  ['matches the record', '1 a\n2 b\n', 'couli-prod-api:b', 'couli-prod-api:a', ''],
  ['runs another version', '1 a\n2 b\n', 'couli-prod-api:a', 'couli-prod-api:a', '发布记录是 b'],
  ['lost the image to go back to', '1 a\n2 b\n3 b\n', 'couli-prod-api:b', '', '上一版本 a 的镜像'],
  ['lost the image of a like number', '1 01\n2 1\n', 'couli-prod-api:1', '', '上一版本 01 的镜像'],
])('[AC-B1-26c#64] C2 check.sh reports when production %s', (_, history, runs, kept, problem) => {
  const { state, stub, run } = nodeFixture();
  put(join(state, 'history'), history);
  stub(
    'docker',
    `case "$*" in
  *Config.Image*) echo "$RUNS" ;;
  "image inspect "*) [[ "$3" == "$KEPT" ]] ;;
  *psql*) echo f ;;
  *pgbackrest*) echo "[{\\"stop\\":$(date +%s)}]" ;;
  *) echo healthy ;;
esac`,
  );
  // Everything else is healthy, so the exit status is about the release alone.
  stub('df', 'echo 10%');
  const { status, output } = run('check.sh', [], { RUNS: runs, KEPT: kept });
  for (const text of ['发布记录是', '上一版本']) {
    expect(output.includes(text)).toBe(problem !== '' && problem.startsWith(text));
  }
  if (problem) expect(output).toContain(problem);
  expect(status, output).toBe(problem ? 1 : 0);
});
