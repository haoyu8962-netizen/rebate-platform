import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { expect, onTestFinished } from 'vitest';

export const prod = resolve(import.meta.dirname, '../../../../infra/prod');
export const marker = 'fixture-only-B1-26c';
export const master = 'ab'.repeat(32);
export const other = 'cd'.repeat(32);
export const kmsNames = [
  'KMS_REGION_ID',
  'KMS_ENDPOINT',
  'KMS_KEY_ID',
  'KMS_RAM_ROLE',
  'KMS_ACCESS_KEY_FILE',
  'KMS_UNRECOGNIZED',
];

export function put(file: string, text: string, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode });
}

export function read(file: string) {
  // A script that did not write the file fails the test as an assertion, not as ENOENT.
  expect(existsSync(file), file).toBe(true);
  return readFileSync(file, 'utf8');
}

export function temporary() {
  const base = resolve(prod, '../../.tmp');
  mkdirSync(base, { recursive: true });
  const root = mkdtempSync(join(base, 'B1-26c-'));
  onTestFinished(() => {
    // init-keys and init-node leave directories at 0500. Restore owner write for cleanup.
    for (const item of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (item.isDirectory()) chmodSync(join(item.parentPath, item.name), 0o700);
    }
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

export function nodeFixture() {
  const root = temporary();
  const bin = join(root, 'bin');
  const etc = join(root, 'etc/couli-prod');
  const state = join(root, 'var/lib/couli-prod');
  const data = join(root, 'data/couli-prod');
  const trace = join(root, 'trace');
  const canaries = [marker, master, other];
  for (const path of [etc, state, data]) mkdirSync(path, { recursive: true });
  put(trace, '');

  function stub(name: string, body: string) {
    put(join(bin, name), `#!/bin/bash\nset -eu\n${body}\n`, 0o700);
  }

  // Every command that would reach the host or the network, whether or not this machine has it.
  for (const name of [
    'docker',
    'systemctl',
    'systemd-run',
    'runuser',
    'nft',
    'getent',
    'curl',
    'pg_isready',
    'redis-cli',
  ]) {
    stub(name, `echo 'unexpected ${name}' >&2; exit 97`);
  }

  function run(script: string, args: string[], env: Record<string, string> = {}) {
    // Without the script the test fails here, as an assertion.
    expect(existsSync(resolve(prod, script)), script).toBe(true);
    const result = spawnSync('bash', [resolve(prod, script), ...args], {
      cwd: root,
      encoding: 'utf8',
      timeout: 12_000,
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: root,
        TMPDIR: root,
        COULI_PROD_ROOT: root,
        COULI_PROD_DATA: data,
        TRACE: trace,
        CANARY: marker,
        ...env,
      },
    });
    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    const output = result.stdout + result.stderr;
    // D7: even failing invocations must not leak a secret in diagnostics.
    for (const value of canaries) expect(output.includes(value)).toBe(false);
    expect(result.status).not.toBe(97);
    return { status: result.status, output };
  }

  return { root, bin, etc, state, data, trace, canaries, stub, run };
}

// A node where files belong to whoever runs the test.
export function bootstrap() {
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

// init-node.sh run to the end: what it told Docker and PostgreSQL.
export function initialised() {
  const node = bootstrap();
  const { root, etc, stub, run } = node;
  put(join(etc, 'pigsty/installed'), '2026-12-28\n');
  put(join(root, 'pg/cert/ca.crt'), 'fixture authority\n');
  put(join(etc, 'pigsty/pigsty.yml'), `        redis_password: ${'5'.repeat(48)}\n`);
  stub(
    'docker',
    `case "$1 $2" in
  "network create") echo "$*" >> "$HOME/networks" ;;
  *) exit 97 ;;
esac`,
  );
  stub(
    'runuser',
    `[[ "$*" == "-u postgres -- /usr/pgsql/bin/psql "*" -d "* ]]
cat >> "$HOME/sql"`,
  );
  const { status, output } = run('init-node.sh', ['--production']);
  expect(status).toBe(0);
  const networks = read(join(root, 'networks'))
    .trim()
    .split('\n')
    .map((line) => ({
      name: line.split(' ').at(-1) ?? '',
      subnet: /--subnet (\S+)/.exec(line)?.[1] ?? '',
      bridge: /bridge\.name=(\S+)/.exec(line)?.[1] ?? '',
    }));
  return { ...node, output, networks, sql: read(join(root, 'sql')) };
}
