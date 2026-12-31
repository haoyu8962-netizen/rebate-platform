import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { nodeFixture, prod, put, read } from './kit.ts';

// The real deploy.sh, stopped at every single command between the switch marker and the exit. Docker is
// a small model: one image per name, and what the five processes run now (tag and compose file).
const DOCKER = `
sum() { sha256sum < "$1" | cut -c1-12; }
case "$1 $2" in
  "image inspect") name="\${!#}"; [[ -s "$HOME/images/$name" ]] || exit 1; cat "$HOME/images/$name" ;;
  "tag "*) echo "$2" > "$HOME/images/$3" ;;
  "ps -q") [[ "$(cat "$HOME/running")" == none ]] || echo all ;;
  "stop "*) echo none > "$HOME/running" ;;
  "compose -f")
    case "$4" in
      config) [[ -s "$3" ]]; printf '{"services":{"api":%s,"stream":%s,"worker":%s,"admin":%s,"payout":%s}}' "$E" "$E" "$E" "$E" "$E" ;;
      up) echo "$COULI_API_TAG $(sum "$3")" > "$HOME/running" ;;
      ps) printf '%s\\n' a b c d e ;;
    esac ;;
  "inspect --format") printf '%s\\n' 0 0 0 0 0 ;;
esac`;

// Sourced by bash before the script: counts commands from the marker on and signals at number STOP.
// A subshell counts on its own, so some runs get the signal twice, as from an impatient second Ctrl-C.
const STOPPER = `
stopper() {
  if [[ -z "\${ARMED:-}" ]]; then
    if [[ ! -e "$COULI_PROD_ROOT/var/lib/couli-prod/switching.partial" ]]; then return 0; fi
    ARMED=1 COUNT=0
  fi
  COUNT=$((COUNT + 1))
  if [[ "$COUNT" == "$STOP" ]]; then echo hit > "$HOME/hit"; kill "-$SIG" $$; fi
}
[[ "$0" != *deploy.sh || -z "\${STOP:-}" ]] || { set -T; trap stopper DEBUG; }
`;

const starts = {
  first: '',
  upgrade: '1 older\n2 old\n',
  again: '1 old\n2 new\n',
  back: '1 new\n2 old\n',
};

type Start = keyof typeof starts;
type Signal = 'KILL' | 'TERM';
type Smoke = 'ok' | 'bad';

async function stopAt(start: Start, signal: Signal, smoke: Smoke, stop: number) {
  const { root, bin, state, stub } = nodeFixture();
  const file = (n: string) => join(state, `releases/${n}.yaml`);
  const history = join(state, 'history');
  const record = () => (existsSync(history) ? read(history) : '');
  const before = starts[start];
  const lines = before.split('\n').filter(Boolean);
  for (const line of lines) {
    const [n = '', tag = ''] = line.split(' ');
    put(file(n), `# release ${n}\n`);
    put(join(root, 'images', `couli-prod-api:${tag}`), `id-${tag}\n`);
  }
  if (before) put(history, before);
  put(join(root, 'images/couli-api:new'), 'id-new\n');
  const originals = lines.map((_, i) => read(file(String(i + 1))));
  for (const name of ['compose.yaml', 'deploy.sh', 'pg.sh']) {
    expect(existsSync(join(prod, name)), name).toBe(true);
    copyFileSync(join(prod, name), join(root, name));
  }
  put(join(root, 'stopper'), STOPPER);
  stub('docker', DOCKER);
  stub('runuser', 'cat > /dev/null');
  stub('ok', 'exit 0');
  stub('bad', 'exit 1');

  // What the last line of the record names: its tag and its own compose file, or nothing at all.
  function recorded() {
    const [n = '', tag = ''] = (record().trim().split('\n').at(-1) ?? '').split(' ');
    if (!tag) return 'none\n';
    return `${tag} ${createHash('sha256')
      .update(read(file(n)))
      .digest('hex')
      .slice(0, 12)}\n`;
  }
  function consistent(at: string) {
    expect(read(join(root, 'running')), at).toBe(recorded());
    expect(existsSync(join(state, 'switching')), at).toBe(false);
  }
  put(join(root, 'running'), recorded());

  function run(tag: string, extra: Record<string, string> = {}) {
    const ok = join(bin, 'ok');
    const child = spawn('bash', [join(root, 'deploy.sh'), tag, '--production'], {
      cwd: root,
      stdio: 'ignore',
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: root,
        COULI_PROD_ROOT: root,
        COULI_PROD_PREFLIGHT: ok,
        COULI_PROD_BACKUP: ok,
        COULI_PROD_SMOKE: ok,
        E: '{"environment":{"APP_ENV":"prod"}}',
        ...extra,
      },
    });
    return new Promise<number | null>((done) => child.on('close', (code) => done(code)));
  }

  const code = await run('new', {
    STOP: String(stop),
    SIG: signal,
    BASH_ENV: join(root, 'stopper'),
    COULI_PROD_SMOKE: join(bin, smoke),
  });
  const hit = existsSync(join(root, 'hit'));
  const at = `${start}, smoke ${smoke}, ${signal} at command ${stop}`;
  const after = `${before}${lines.length + 1} new\n`;
  // The record is the old one or the new one, and no earlier release was touched.
  expect(smoke === 'ok' ? [before, after] : [before], at).toContain(record());
  if (!hit) expect(record(), at).toBe(smoke === 'ok' ? after : before);
  // Whatever calls the script must not take a stopped release for a success.
  if (hit && signal === 'KILL') expect(code, at).toBe(null);
  else if (record() === before) expect(code, at).toBeGreaterThan(0);
  else if (!hit) expect(code, at).toBe(0);
  expect(
    lines.map((_, i) => read(file(String(i + 1)))),
    at,
  ).toEqual(originals);

  if (signal === 'KILL') {
    // Nothing can clean up after a kill. The next run does, even one that releases nothing itself.
    // Its last child may hold the release lock for a moment: that run would be refused, by design.
    const kept = record();
    spawnSync('flock', [join(state, 'deploy.lock'), 'true'], { timeout: 5_000 });
    await run('missing');
    expect(record(), at).toBe(kept);
  }
  consistent(at);
  // And the release can be repeated.
  expect(await run('new'), at).toBe(0);
  consistent(at);
  return hit;
}

const signals: Signal[] = ['KILL', 'TERM'];
// Going back is the same code for every start with an earlier release, so a bad smoke test needs two.
const cases = (Object.keys(starts) as Start[]).flatMap((start) => {
  const smokes: Smoke[] = start === 'first' || start === 'upgrade' ? ['ok', 'bad'] : ['ok'];
  return signals.flatMap((signal) => smokes.map((smoke) => ({ start, signal, smoke })));
});

it.each(cases)(
  '[AC-B1-26c#63] C3/C11 $start, smoke $smoke: $signal at any command leaves one consistent release',
  { timeout: 60_000 },
  async ({ start, signal, smoke }) => {
    let stop = 1;
    for (let more = true; more; stop += 8) {
      const batch = Array.from({ length: 8 }, (_, i) => stopAt(start, signal, smoke, stop + i));
      const results = await Promise.allSettled(batch);
      for (const result of results) if (result.status === 'rejected') throw result.reason;
      more = results.every((result) => result.status === 'fulfilled' && result.value);
    }
    // Guards the harness: a counter that never fires would pass everything.
    expect(stop).toBeGreaterThan(24);
  },
);
