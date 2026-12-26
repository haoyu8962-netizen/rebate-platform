import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ENTRIES } from '../staging/kit.ts';
import { marker, nodeFixture, prod, put, read } from './kit.ts';

const prepare = ['backup', 'migrate', 'seed', 'config'];
const before = ['lock', 'preflight', 'inspect old', 'tag', ...prepare];
const first = ['lock', 'preflight', 'tag', ...prepare];
const switchAndSmoke = ['up new', 'smoke'];
const settled = (tag: string) => ENTRIES.map((name) => `settled ${tag} ${name}`);
const restore = ['up old', ...settled('old')];

type Start = 'clean' | 'interrupted' | 'retained';

function deploy(failure = '', previous = true, stateAtStart: Start = 'clean') {
  const { root, state, etc, bin, trace, stub, run } = nodeFixture();
  const current = join(state, 'current');
  const switching = join(state, 'switching');
  const old = join(state, 'releases/old/compose.yaml');
  const next = join(state, 'releases/new');
  const compose = read(join(prod, 'compose.yaml'));
  const reused = stateAtStart === 'retained';
  const invalid = compose.replace(/^\s*APP_ENV: prod$/m, '');
  const saved = '# retained release\n' + (failure === 'saved env' ? invalid : compose);
  let script = 'deploy.sh';
  if (failure === 'missing env') {
    expect(invalid).not.toBe(compose);
    script = join(root, 'deploy.sh');
    put(script, read(join(prod, 'deploy.sh')));
    put(join(root, 'compose.yaml'), invalid);
  }
  if (stateAtStart === 'interrupted') put(switching, 'aborted\n');
  if (reused) {
    put(join(next, 'succeeded'), '');
    put(join(next, 'compose.yaml'), saved);
    put(join(root, 'expected.yaml'), saved);
  }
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
  stub(
    'flock',
    `[[ "$*" == "-n 9" && /proc/$$/fd/9 -ef "$STATE/deploy.lock" ]]
echo lock >> "$TRACE"
if [[ "$FAIL" == lock ]]; then
  exec 8< "$STATE/deploy.lock"
  /usr/bin/flock -n 8
fi
exec /usr/bin/flock "$@"`,
  );
  stub('preflight', hook + '[[ "$*" == new && ! -e "$STATE/switching" ]]; step preflight');
  stub('backup', hook + '[[ "$*" == incr ]]; step backup');
  stub(
    'smoke',
    `${hook}
[[ "$*" == new ]]
[[ "$(cat "$STATE/switching")" == new ]]
if [[ "$REUSED" == no ]]; then [[ ! -e "$STATE/releases/new/succeeded" ]]; fi
[[ "$(cat "$STATE/current" 2>/dev/null || true)" == "$PREVIOUS" ]]
if [[ "$FAIL" == TERM ]]; then
  grep -aq '/deploy.sh' "/proc/$PPID/cmdline"
  kill -TERM "$PPID"
fi
step smoke`,
  );
  stub(
    'docker',
    `${hook}
case "$1" in
  image)
    [[ "$2" == inspect ]]
    case "\${!#}" in
      couli-prod-api:old) step "inspect old"; echo previous ;;
      couli-api:new) step "inspect loaded"; echo loaded ;;
      couli-prod-api:new)
        step "inspect kept"
        if [[ "$FAIL" == "reused tag" ]]; then echo original; else echo loaded; fi ;;
      *) exit 97 ;;
    esac ;;
  tag)
    [[ "$*" == "tag couli-api:new couli-prod-api:new" ]]
    step tag ;;
  ps)
    [[ "$*" == "ps -q --filter label=com.docker.compose.project=couli-prod" ]]
    printf '%s\\n' api stream worker admin payout ;;
  stop)
    [[ "$*" == "stop api stream worker admin payout" ]]
    step "stop all" ;;
  run)
    [[ " $* " == *" couli-prod-api:new "* ]]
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
      cmp -s "$3" "$CANDIDATE"
    fi
    case "$4" in
      up)
        [[ -s "$STATE/switching" ]]
        [[ "$*" == *"--wait"* && "$*" == *"--force-recreate"* ]]
        for arg in "\${@:5}"; do
          case "$arg" in api|stream|admin|worker|payout) exit 97 ;; esac
        done
        step "up $tag" ;;
      ps) [[ "$5 $6" == "--all --quiet" ]]; printf '%s\\n' api stream worker admin payout ;;
      exec) [[ "$5 $7 $8" == "-T touch /tmp/couli-settled" ]]; step "settled $tag $6" ;;
      *) exit 97 ;;
    esac ;;
  inspect)
    [[ "$2 $3" == "--format {{.RestartCount}}" && $# == 8 ]]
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
  const { status } = run(script, ['new', '--production'], {
    COULI_PROD_PREFLIGHT: join(bin, 'preflight'),
    COULI_PROD_BACKUP: join(bin, 'backup'),
    COULI_PROD_SMOKE: join(bin, 'smoke'),
    STATE: state,
    CANDIDATE: reused ? join(root, 'expected.yaml') : join(prod, 'compose.yaml'),
    REUSED: reused ? 'yes' : 'no',
    PREVIOUS: previous ? 'old' : '',
    FAIL: failure,
  });
  const steps = read(trace).trim().split('\n');
  expect(existsSync(switching)).toBe(false);
  if (failure) {
    expect(status).not.toBe(0);
    expect(existsSync(join(next, 'succeeded'))).toBe(reused);
    if (reused) expect(read(join(next, 'compose.yaml'))).toBe(saved);
    if (reused || failure === 'inspect old' || failure === 'missing env') {
      expect(existsSync(join(next, 'compose.candidate.yaml'))).toBe(false);
    }
    expect(existsSync(current) ? read(current) : '').toBe(previous ? 'old\n' : '');
    if (previous) {
      expect(read(old)).toBe('# previous release\n' + compose);
      expect(read(join(state, 'previous'))).toBe('older\n');
    }
  } else {
    expect(status, steps.join(' ')).toBe(0);
    expect(read(current)).toBe('new\n');
    expect(existsSync(join(next, 'succeeded'))).toBe(true);
    expect(read(join(next, 'compose.yaml'))).toBe(reused ? saved : compose);
    if (previous) expect(read(join(state, 'previous'))).toBe('old\n');
  }
  return steps;
}

it('[AC-B1-26c#10] D9 shipped compose permits a first release', () => {
  expect(deploy('', false)).toEqual([...first, ...switchAndSmoke, ...settled('new')]);
});

it('[AC-B1-26c#11] D9 lock through smoke precede recording the five-process release', () => {
  expect(deploy()).toEqual([...before, ...switchAndSmoke, ...settled('new')]);
});

it.each(['lock', 'preflight', 'tag', ...prepare, 'missing'])(
  '[AC-B1-26c#12] C2/D9 %s failure leaves running processes and records untouched',
  (failure) => {
    const last = failure === 'missing' ? 'config' : failure;
    expect(deploy(failure)).toEqual(before.slice(0, before.indexOf(last) + 1));
  },
);

it.each(['up new', 'restart', 'smoke', 'TERM', 'settled new api'])(
  '[AC-B1-26c#13] D9 %s failure restores the successful tag using its own compose',
  (failure) => {
    const attempted = [...before, 'up new'];
    if (!['up new', 'restart'].includes(failure)) attempted.push('smoke');
    if (failure.startsWith('settled')) attempted.push(failure);
    expect(deploy(failure)).toEqual([...attempted, ...restore]);
  },
);

it.each(['up new', 'smoke', 'TERM'])(
  '[AC-B1-26c#14] D9 first release %s failure stops all processes',
  (failure) => {
    const attempted = failure === 'up new' ? ['up new'] : switchAndSmoke;
    expect(deploy(failure, false)).toEqual([...first, ...attempted, 'stop all']);
  },
);

it.each([true, false])(
  '[AC-B1-26c#31] C3 recover switching before preflight with previous release = %s',
  (previous) => {
    const recovery = previous ? restore : ['stop all'];
    const release = previous ? before : first;
    expect(deploy('', previous, 'interrupted')).toEqual([
      'lock',
      ...recovery,
      ...release.slice(1),
      ...switchAndSmoke,
      ...settled('new'),
    ]);
  },
);

const compareImages = ['lock', 'inspect loaded', 'inspect kept'];

it('[AC-B1-26c#39] C2 missing previous production image blocks tagging and migration', () => {
  expect(deploy('inspect old')).toEqual(['lock', 'preflight', 'inspect old']);
});

it('[AC-B1-26c#32] C2 refuse a released tag now naming a different image', () => {
  expect(deploy('reused tag', true, 'retained')).toEqual(compareImages);
});

it('[AC-B1-26c#33] C4 one service missing APP_ENV blocks the shipped candidate', () => {
  expect(deploy('missing env')).toEqual(['lock']);
});

it('[AC-B1-26c#34] C4 validate the retained compose when returning to a released tag', () => {
  expect(deploy('saved env', true, 'retained')).toEqual(compareImages);
});

it('[AC-B1-26c#38] C2 return to the retained image and compose without retagging', () => {
  expect(deploy('', true, 'retained')).toEqual([
    ...compareImages,
    'preflight',
    'inspect old',
    ...prepare,
    ...switchAndSmoke,
    ...settled('new'),
  ]);
});
