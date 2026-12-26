import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ENTRIES } from '../staging/kit.ts';
import { marker, nodeFixture, prod, put, read } from './kit.ts';

const prepare = ['backup', 'migrate', 'seed', 'config'];
const before = ['lock', 'preflight', 'tag', ...prepare];
const kept = ['lock', 'preflight', ...prepare];
const switchAndSmoke = ['up new', 'smoke'];
const settled = (tag: string) => ENTRIES.map((name) => `settled ${tag} ${name}`);
const restore = ['up old', ...settled('old')];
const verified = [...switchAndSmoke, ...settled('new')];
const released = [...verified, 'record'];
const image = 'sha256:' + 'a'.repeat(64);
const replacement = 'sha256:' + 'b'.repeat(64);

type Start = 'clean' | 'interrupted' | 'retained' | 'running' | 'swap';

function deploy(failure = '', previous = true, stateAtStart: Start = 'clean') {
  const { root, state, etc, bin, trace, stub, run } = nodeFixture();
  const current = join(state, 'current');
  const switching = join(state, 'switching');
  const running = stateAtStart === 'running';
  const previousTag = running ? 'new' : previous ? 'old' : '';
  const old = join(state, `releases/${previousTag}/compose.yaml`);
  const next = join(state, 'releases/new');
  const compose = read(join(prod, 'compose.yaml'));
  const reused = stateAtStart === 'retained' || failure === 'reused tag';
  const invalid = compose.replace(/^\s*APP_ENV: prod$/m, '');
  const saved = '# retained release\n' + (failure === 'saved env' ? invalid : compose);
  const previousCompose = '# previous release\n' + compose.replace('30s', '45s');
  let script = 'deploy.sh';
  if (failure === 'missing env' || failure === 'defaults') {
    expect(invalid).not.toBe(compose);
    script = join(root, 'deploy.sh');
    put(script, read(join(prod, 'deploy.sh')));
    const defaults = 'x-defaults:\n  api:\n    environment:\n      APP_ENV: prod\n';
    put(join(root, 'compose.yaml'), (failure === 'defaults' ? defaults : '') + invalid);
  }
  if (stateAtStart === 'interrupted') put(switching, 'aborted\n');
  if (reused) {
    put(join(next, 'succeeded'), '');
    put(join(next, 'compose.yaml'), saved);
    put(join(root, 'expected.yaml'), saved);
  }
  put(join(etc, 'migrator.env'), `MIGRATOR_DATABASE_URL=${marker}\n`);
  if (previous) {
    put(current, previousTag + '\n');
    put(old, previousCompose);
    put(join(root, 'previous.yaml'), previousCompose);
    put(join(state, 'releases', previousTag, 'succeeded'), '');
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
  stub(
    'preflight',
    `${hook}
[[ "$*" == new && ! -e "$STATE/switching" ]]
[[ "$COULI_PROD_IMAGE" == "$IMAGE" ]]
if [[ "$START" == swap ]]; then echo "$REPLACEMENT" > "$HOME/shared"; fi
step preflight`,
  );
  stub('backup', hook + '[[ "$*" == incr ]]; step backup');
  // Let the actual rename take effect before delivering a post-record signal.
  stub(
    'mv',
    `${hook}
if [[ "\${!#}" != "$RECORD" ]]; then exec /usr/bin/mv "$@"; fi
step record
/usr/bin/mv "$@"
if [[ "$FAIL" == "TERM after record" ]]; then
  grep -aq '/deploy.sh' "/proc/$PPID/cmdline"
  kill -TERM "$PPID"
  echo "sent TERM" >> "$TRACE"
fi`,
  );
  stub(
    'smoke',
    `${hook}
[[ "$*" == new ]]
[[ "$(cat "$STATE/switching")" == new ]]
if [[ "$REUSED" == no ]]; then [[ ! -e "$STATE/releases/new/succeeded" ]]; fi
[[ "$(cat "$STATE/current" 2>/dev/null || true)" == "$PREVIOUS" ]]
if [[ "$PREVIOUS" == new ]]; then
  cmp -s "$STATE/releases/new/compose.yaml" "$HOME/previous.yaml"
fi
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
    if [[ "\${!#}" != couli-prod-api:old ]] && grep -qsx aborted "$STATE/switching"; then
      step "candidate before recovery"
    fi
    case "\${!#}" in
      couli-prod-api:old)
        [[ "$FAIL" != "inspect old" ]]
        echo previous ;;
      couli-api:new)
        [[ "$FAIL" != "not loaded" ]]
        cat "$HOME/shared" ;;
      couli-prod-api:new)
        [[ "$REUSED" == yes || -e "$HOME/tagged" ]]
        if [[ "$FAIL" == "reused tag" ]]; then echo "$REPLACEMENT"; else echo "$IMAGE"; fi ;;
      *) exit 97 ;;
    esac ;;
  tag)
    [[ $# == 3 && "$2" == "$IMAGE" && "$3" == couli-prod-api:new ]]
    # Reapplying the identical binding to a retained image changes no state.
    if [[ "$REUSED" == no ]]; then step tag; touch "$HOME/tagged"; fi ;;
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
    if [[ "$tag" == "$PREVIOUS" && "$3" == "$STATE/releases/$PREVIOUS/compose.yaml" ]]; then
      cmp -s "$3" "$HOME/previous.yaml"
      tag=old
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
      exec)
        [[ "$5 $7 $8" == "-T touch /tmp/couli-settled" ]]
        step "settled $tag $6"
        if [[ "$FAIL" == "TERM before record" && "$tag $6" == "new payout" ]]; then
          grep -aq '/deploy.sh' "/proc/$PPID/cmdline"
          kill -TERM "$PPID"
          echo "sent TERM" >> "$TRACE"
        fi ;;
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
  put(join(root, 'shared'), image + '\n');
  const { status } = run(script, ['new', '--production'], {
    COULI_PROD_PREFLIGHT: join(bin, 'preflight'),
    COULI_PROD_BACKUP: join(bin, 'backup'),
    COULI_PROD_SMOKE: join(bin, 'smoke'),
    STATE: state,
    CANDIDATE: reused ? join(root, 'expected.yaml') : join(prod, 'compose.yaml'),
    REUSED: reused || running ? 'yes' : 'no',
    PREVIOUS: previousTag,
    START: stateAtStart,
    IMAGE: image,
    REPLACEMENT: replacement,
    RECORD: running ? old : current,
    FAIL: failure,
  });
  const steps = read(trace).trim().split('\n');
  expect(existsSync(switching)).toBe(false);
  if (stateAtStart === 'swap') expect(read(join(root, 'shared'))).toBe(replacement + '\n');
  if (failure && failure !== 'TERM after record') {
    expect(status).not.toBe(0);
    expect(existsSync(join(next, 'succeeded'))).toBe(reused || running);
    if (reused) expect(read(join(next, 'compose.yaml'))).toBe(saved);
    if (reused || ['inspect old', 'missing env', 'defaults', 'not loaded'].includes(failure)) {
      expect(existsSync(join(next, 'compose.candidate.yaml'))).toBe(false);
    }
    expect(existsSync(current) ? read(current) : '').toBe(previous ? previousTag + '\n' : '');
    if (previous) {
      expect(read(old)).toBe(previousCompose);
      expect(read(join(state, 'previous'))).toBe('older\n');
    }
  } else {
    if (!failure) expect(status, steps.join(' ')).toBe(0);
    expect(read(current)).toBe('new\n');
    expect(existsSync(join(next, 'succeeded'))).toBe(true);
    expect(read(join(next, 'compose.yaml'))).toBe(reused ? saved : compose);
    if (previous) expect(read(join(state, 'previous'))).toBe(running ? 'older\n' : 'old\n');
  }
  return steps;
}

it('[AC-B1-26c#10] D9 shipped compose permits a first release', () => {
  expect(deploy('', false)).toEqual([...before, ...released]);
});

it('[AC-B1-26c#11] D9 lock through smoke precede recording the five-process release', () => {
  expect(deploy()).toEqual([...before, ...released]);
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
    expect(deploy(failure, false)).toEqual([...before, ...attempted, 'stop all']);
  },
);

it.each([true, false])(
  '[AC-B1-26c#31] C3 recover switching before preflight with previous release = %s',
  (previous) => {
    const recovery = previous ? restore : ['stop all'];
    expect(deploy('', previous, 'interrupted')).toEqual([
      'lock',
      ...recovery,
      ...before.slice(1),
      ...released,
    ]);
  },
);

it('[AC-B1-26c#39] C2 missing previous production image blocks tagging and migration', () => {
  expect([['lock'], ['lock', 'preflight']]).toContainEqual(deploy('inspect old'));
});

it('[AC-B1-26c#32] C2 refuse a released tag now naming a different image', () => {
  expect(deploy('reused tag', true, 'retained')).toEqual(['lock']);
});

it('[AC-B1-26c#33] C4 one service missing APP_ENV blocks the shipped candidate', () => {
  expect(deploy('missing env')).toEqual(['lock']);
});

it('[AC-B1-26c#34] C4 validate the retained compose when returning to a released tag', () => {
  expect(deploy('saved env', true, 'retained')).toEqual(['lock']);
});

it('[AC-B1-26c#38] C2 return to the retained image and compose without replacing either', () => {
  expect(deploy('', true, 'retained')).toEqual([...kept, ...released]);
});

it.each(['reused tag', 'not loaded', 'missing env'])(
  '[AC-B1-26c#41] C9 recover the last release before refusing the candidate for %s',
  (failure) => {
    expect(deploy(failure, true, 'interrupted')).toEqual(['lock', ...restore]);
  },
);

it('[AC-B1-26c#42] C9 stop an interrupted first release even if the next image is absent', () => {
  expect(deploy('not loaded', false, 'interrupted')).toEqual(['lock', 'stop all']);
});

it('[AC-B1-26c#43] C10 use the preflight image ID when staging swaps the shared tag', () => {
  expect(deploy('', true, 'swap')).toEqual([...before, ...released]);
});

it.each(['TERM before record', 'record'])(
  '[AC-B1-26c#44] C11 after all five settle, %s failure still rolls back',
  (failure) => {
    const attempted = failure === 'record' ? released : [...verified, 'sent TERM'];
    expect(deploy(failure)).toEqual([...before, ...attempted, ...restore]);
    expect(deploy(failure, false)).toEqual([...before, ...attempted, 'stop all']);
  },
);

it.each(['clean', 'running'] as const)(
  '[AC-B1-26c#45] C11 TERM after recording preserves the release and history for %s',
  (start) => {
    const steps = start === 'running' ? kept : before;
    expect(deploy('TERM after record', true, start)).toEqual([...steps, ...released, 'sent TERM']);
  },
);

it.each(['smoke', 'record'])(
  '[AC-B1-26c#46] C12 same-tag %s failure restores the last good compose',
  (failure) => {
    const attempted = failure === 'record' ? released : switchAndSmoke;
    expect(deploy(failure, true, 'running')).toEqual([...kept, ...attempted, ...restore]);
  },
);

it('[AC-B1-26c#47] C13 APP_ENV under x-defaults cannot replace a service setting', () => {
  expect(deploy('defaults')).toEqual(['lock']);
});
