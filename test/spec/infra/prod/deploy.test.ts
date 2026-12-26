import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ENTRIES } from '../staging/kit.ts';
import { marker, nodeFixture, prod, put, read } from './kit.ts';

const before = ['lock', 'preflight', 'backup', 'migrate', 'seed', 'config'];
const order = [...before, 'up new', 'smoke'];
const settled = (tag: string) => ENTRIES.map((name) => `settled ${tag} ${name}`);

function deploy(failure = '', previous = true, original = false) {
  const { root, state, etc, bin, trace, stub, run } = nodeFixture();
  const current = join(state, 'current');
  const old = join(state, 'releases/old/compose.yaml');
  const next = join(state, 'releases/new');
  const compose = read(join(prod, 'compose.yaml'));
  // #10 tests the exact shipped pair. For the remaining paths a valid Compose extension
  // also declares APP_ENV at two spaces, so the current indentation check cannot mask them.
  const candidate = original ? compose : `x-release:\n  APP_ENV: prod\n${compose}`;
  put(join(root, 'compose.yaml'), candidate);
  put(join(root, 'deploy.sh'), read(join(prod, 'deploy.sh')));
  put(join(etc, 'migrator.env'), `MIGRATOR_DATABASE_URL=${marker}\n`);
  if (previous) {
    put(current, 'old\n');
    put(old, '# previous release\n' + compose);
    put(join(state, 'releases/old/succeeded'), '');
    put(join(state, 'previous'), 'older\n');
  }
  const hook = `
step() {
  echo "$1" >> "$TRACE"
  if [[ "$1" == "$FAIL" ]]; then exit 23; fi
}
`;
  stub('flock', hook + '[[ "$*" == "-n 9" && -e /proc/$$/fd/9 ]]; step lock');
  stub('preflight', hook + '[[ "$*" == new ]]; step preflight');
  stub('backup', hook + '[[ "$*" == incr ]]; step backup');
  stub(
    'smoke',
    `${hook}
[[ "$*" == new ]]
[[ ! -e "$STATE/releases/new/succeeded" ]]
[[ "$(cat "$STATE/current" 2>/dev/null || true)" == "$PREVIOUS" ]]
step smoke`,
  );
  stub(
    'docker',
    `${hook}
case "$1" in
  run)
    [[ "$*" == *"couli-api:new"* ]]
    [[ "\${!#}" == "node packages/db/scripts/migrate.ts && node packages/db/scripts/seed.ts" ]]
    step migrate
    step seed ;;
  exec)
    [[ "$*" == *"psql"* ]]
    step config
    if [[ "$FAIL" == missing ]]; then echo h5_base_url; fi ;;
  compose)
    [[ "$2" == -f && -s "$3" ]]
    tag="$COULI_API_TAG"
    if [[ "$tag" == old ]]; then
      [[ "$3" == "$STATE/releases/old/compose.yaml" ]]
      grep -qx '# previous release' "$3"
    else
      [[ "$tag" == new ]]
      cmp -s "$3" "$HOME/compose.yaml"
    fi
    case "$4" in
      up)
        [[ "$*" == *"--wait"* && "$*" == *"--force-recreate"* ]]
        for arg in "\${@:5}"; do
          case "$arg" in api|stream|admin|worker|payout) exit 97 ;; esac
        done
        step "up $tag" ;;
      ps) printf '%s\\n' api stream worker admin payout ;;
      exec) step "settled $tag $6" ;;
      stop) [[ $# == 4 ]]; step "stop $tag" ;;
      *) exit 97 ;;
    esac ;;
  inspect)
    shift 3
    for id in "$@"; do
      if [[ "$FAIL" == restart && "$id" == payout && ! -e "$HOME/restarted" ]]; then
        touch "$HOME/restarted"
        echo 1
      else
        echo 0
      fi
    done ;;
  *) exit 97 ;;
esac`,
  );
  const script = original ? 'deploy.sh' : join(root, 'deploy.sh');
  const { status } = run(script, ['new', '--production'], {
    COULI_PROD_PREFLIGHT: join(bin, 'preflight'),
    COULI_PROD_BACKUP: join(bin, 'backup'),
    COULI_PROD_SMOKE: join(bin, 'smoke'),
    STATE: state,
    PREVIOUS: previous ? 'old' : '',
    FAIL: failure,
  });
  const steps = read(trace).trim().split('\n');
  if (failure) {
    expect(status).not.toBe(0);
    expect(existsSync(join(next, 'succeeded'))).toBe(false);
    expect(existsSync(current) ? read(current) : '').toBe(previous ? 'old\n' : '');
    if (previous) {
      expect(read(old)).toBe('# previous release\n' + compose);
      expect(read(join(state, 'previous'))).toBe('older\n');
    }
  } else {
    expect(status, steps.join(' ')).toBe(0);
    expect(read(current)).toBe('new\n');
    expect(existsSync(join(next, 'succeeded'))).toBe(true);
    expect(read(join(next, 'compose.yaml'))).toBe(candidate);
    if (previous) expect(read(join(state, 'previous'))).toBe('old\n');
  }
  return steps;
}

it('[AC-B1-26c#10] D9 shipped compose permits a first release', () => {
  expect(deploy('', false, true)).toEqual([...order, ...settled('new')]);
});

it('[AC-B1-26c#11] D9 lock through smoke precede recording the five-process release', () => {
  expect(deploy()).toEqual([...order, ...settled('new')]);
});

it.each([...before, 'missing'])(
  '[AC-B1-26c#12] D9 %s failure leaves running processes and records untouched',
  (failure) => {
    const last = failure === 'missing' ? 'config' : failure;
    expect(deploy(failure)).toEqual(before.slice(0, before.indexOf(last) + 1));
  },
);

it.each(['up new', 'restart', 'smoke', 'settled new api'])(
  '[AC-B1-26c#13] D9 %s failure restores the successful tag using its own compose',
  (failure) => {
    const attempted = [...before, 'up new'];
    if (failure === 'smoke' || failure.startsWith('settled')) attempted.push('smoke');
    if (failure.startsWith('settled')) attempted.push(failure);
    expect(deploy(failure)).toEqual([...attempted, 'up old', ...settled('old')]);
  },
);

it.each(['up new', 'smoke'])(
  '[AC-B1-26c#14] D9 first release %s failure stops all processes',
  (failure) => {
    const attempted = failure === 'smoke' ? order : [...before, 'up new'];
    expect(deploy(failure, false)).toEqual([...attempted, 'stop new']);
  },
);
