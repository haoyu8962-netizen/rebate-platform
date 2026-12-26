import { spawnSync } from 'node:child_process';
import {
  chmodSync,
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

  for (const name of ['docker', 'systemctl', 'nft', 'getent', 'curl', 'flock']) {
    stub(name, `echo 'unexpected ${name}' >&2; exit 97`);
  }

  function run(script: string, args: string[], env: Record<string, string> = {}) {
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
