#!/bin/bash
# Fast checks for what this branch changed. In a cloud session the Stop hook
# (.claude/hooks/on-stop.sh) runs this before Claude may stop. Run it yourself at any time:
#
#   bash scripts/check.sh
#
# CI still checks the whole repository on every pull request. Only CI runs what needs a database, a
# browser, a build or a lot of time, and only CI looks at lint in files that did not change, at
# contract compatibility and at the task ledger. So nothing here needs a running service. On the
# owner's Mac use tools/ops/verify-container.sh instead (AGENTS.md §2).
set -u
cd "$(dirname "$0")/.." || exit 1

# Cloud machines start with Node 22 and keep Node 24 in /opt/node24.
[ -x /opt/node24/bin/node ] && PATH="/opt/node24/bin:$PATH"
if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a === 24 && b >= 15 ? 0 : 1)'; then
  echo "This repository needs Node 24.15 or a later 24.x. Found: $(node -v 2>&1)"
  exit 1
fi
export CI=true NO_COLOR=1 NODE_OPTIONS="${NODE_OPTIONS:---max-old-space-size=8192}" PROP_RUNS="${PROP_RUNS:-2000}"

# The full output of every check stays here until the next run (.tmp is git-ignored).
logs=.tmp/check
rm -rf "$logs" && mkdir -p "$logs" || exit 1

# A cloud machine may hold only the session's branch, or only its last commits, and a planning copy
# that is older than SPEC_REF.
main=+refs/heads/main:refs/remotes/origin/main
if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
  git fetch --quiet --unshallow origin "$main"
elif ! git rev-parse --quiet --verify origin/main > /dev/null; then
  git fetch --quiet origin "$main"
fi
[ -n "${COULI_SPEC_REPO:-}" ] || [ ! -d /opt/couli ] || export COULI_SPEC_REPO=/opt/couli
[ ! -d "${COULI_SPEC_REPO:-}" ] || git -C "$COULI_SPEC_REPO" fetch --quiet origin main

# What changed since this branch left main: committed, uncommitted and new files. A copy of the
# index takes them all in, so the real one stays as it is.
if ! base=$(git merge-base origin/main HEAD) ||
  ! cp "$(git rev-parse --git-path index)" "$logs/index" ||
  ! GIT_INDEX_FILE="$logs/index" git add --all ||
  ! tree=$(GIT_INDEX_FILE="$logs/index" git write-tree) ||
  ! git diff --name-only --no-renames -z "$base" "$tree" > "$logs/changed"; then
  echo "Cannot compare this branch with origin/main."
  exit 1
fi
if [ ! -s "$logs/changed" ]; then
  echo "Nothing changed since origin/main."
  exit 0
fi
# Claude also stops after only answering a question. Do not check the same files twice.
now="$base $tree $(git branch --show-current)"
if [ "$(cat .tmp/check.passed 2> /dev/null)" = "$now" ]; then
  echo "These files already passed."
  exit 0
fi

files=() code=() sources=() tests=() ci_only=()
while IFS= read -r -d '' file; do
  name=${file##*/}
  case "$file" in # index.ts and README.md alone say too little
    README.md) name=./README.md ;;
    */*.ts | */*.tsx | */*.js | */*.mjs | */*.cjs | */README.md)
      dir=${file%/*} name=${dir##*/}/$name ;;
  esac
  echo "$name" >> "$logs/names"
  [ -f "$file" ] && [ ! -L "$file" ] || continue # deleted, or a link
  files+=("$file")
  case "$file" in *.ts | *.tsx | *.js | *.mjs | *.cjs) code+=("$file") ;; esac
  case "$file" in
    *.int.test.ts | *.browser.test.ts | *.browser.test.tsx | *.smoke.test.ts) ci_only+=("$file") ;;
    *.config.ts | *.config.js) ci_only+=("$file") ;; # would select every test
    *.test.ts | *.test.tsx) tests+=("$file") ;;
    *.ts | *.tsx | *.js | *.mjs | *.cjs) sources+=("$PWD/$file") ;;
  esac
done < "$logs/changed"
# Vitest finds the tests that import a changed file. These read it or start it by its name.
while IFS= read -r test; do
  tests+=("$test")
done < <(git grep -lF -f "$logs/names" -- '*.test.ts' '*.test.tsx')
touched() { tr '\0' '\n' < "$logs/changed" | grep -E "$1" > /dev/null; }
# This one reads every migration, and names none.
! touched '^db/migrations/' || tests+=(packages/db/src/migrations.test.ts)

# A fresh clone has no dependencies. A changed package.json must still match the lockfile.
if [ ! node_modules/.modules.yaml -nt pnpm-lock.yaml ] ||
  touched '(^|/)package\.json$|^pnpm-workspace\.yaml$'; then
  echo "Installing dependencies"
  if ! pnpm install --frozen-lockfile > "$logs/install" 2>&1; then
    tail -n 30 "$logs/install"
    echo "Failed: pnpm install"
    exit 1
  fi
fi

failed=()
run() { # run <name> <command...>: the other checks still run after a failure
  local name=$1 start=$SECONDS code
  shift
  "$@" > "$logs/$name" 2>&1
  code=$?
  if [ $code -eq 0 ]; then
    echo "ok    $name ($((SECONDS - start))s)"
  elif [ $code -eq 124 ] && ! grep '^ ❯ ' "$logs/$name" > /dev/null; then # no failed test file yet
    echo "part  $name (out of time after $((SECONDS - start))s, CI runs the rest)"
  else
    echo "FAIL  $name ($((SECONDS - start))s)"
    failed+=("$name")
  fi
}

# What CI's guard-git job looks at: files outside the task, migration numbers, rules for new tests.
# The owner can allow a protected file or an edited test with a label, so those do not fail here.
by_label='^protected-paths: .*: class [0-9] \(|^test-guard: .*: \[add-only\] '
guard_git() {
  local all=$logs/guard-git.all branch
  branch=$(git branch --show-current)
  case "$branch" in task/*) set -- --task "${branch#task/}" ;; esac
  # The rules and the task's own entry come from main, so a branch cannot widen them for itself.
  mkdir "$logs/main" && git archive origin/main tools/guard ops | tar -x -C "$logs/main"
  COULI_TRUSTED_ROOT=$PWD/$logs/main \
    node tools/guard/run.ts git --base origin/main "$@" > "$all" 2>&1 && return
  ! grep -vE "$by_label|: notice: |^(PASS|SKIP) |^FAIL (protected-paths|test-guard) |^guard git: " "$all" &&
    grep '^guard git: ' "$all"
}

[ ${#files[@]} -eq 0 ] || run format pnpm exec prettier --check --ignore-unknown -- "${files[@]}"
[ ${#code[@]} -eq 0 ] || run lint pnpm exec eslint --max-warnings 0 --no-warn-ignored -- "${code[@]}"
run guard node tools/guard/run.ts static --allow-missing-spec
grep '^SKIP ' "$logs/guard" # needs the planning copy
run guard-git guard_git
if touched '^(contracts|specs|packages/contracts-ts)/'; then run contracts pnpm contracts:check; fi
if touched '^specs/client/'; then run vectors node tools/ci/client-vectors.ts --check; fi
if touched '^(db/|\.squawk\.toml$)'; then run migrations pnpm lint:migrations; fi
if touched '^(apps|packages|test|tools|contracts|infra)/.*\.([cm]?[jt]s|tsx|json)$|^[^/]+\.([cm]?[jt]s|json|yaml)$'; then
  run imports pnpm depcruise
  run types pnpm typecheck
fi
# First the tests that changed or that name a changed file, then all that import one. After a change
# in packages/ that can be an hour of tests, so all tests together get ten minutes, and CI runs the
# rest.
command -v timeout > /dev/null || timeout() { shift && "$@"; } # a Mac has none
end=$((SECONDS + 600))
run_tests() { # run_tests <name> <folder> <vitest arguments...>
  run "$1 in ${2/\//-}" timeout $((end > SECONDS ? end - SECONDS : 1)) \
    pnpm -C "$2" exec vitest "${@:3}" --run --passWithNoTests
}
for dir in test packages/* tools apps/*; do
  [ -f "$dir/vitest.config.ts" ] || continue
  mine=()
  for test in ${tests[@]+"${tests[@]}"}; do
    case "$test" in "$dir"/*) mine+=("$PWD/$test") ;; esac
  done
  [ ${#mine[@]} -eq 0 ] || run_tests tests "$dir" run "${mine[@]}"
done
for dir in packages/* tools apps/* test; do
  [ ${#sources[@]} -gt 0 ] && [ -f "$dir/vitest.config.ts" ] || continue
  # A folder is only affected by its own files and by the packages. test/ reads everything.
  [ "$dir" = test ] || touched "^($dir|packages)/" || continue
  run_tests "related tests" "$dir" related "${sources[@]}"
done

if [ ${#ci_only[@]} -gt 0 ]; then
  echo "Only CI can check what these do:"
  printf '  %s\n' "${ci_only[@]}"
fi
if grep -E "$by_label" "$logs/guard-git.all" > "$logs/by-label"; then
  echo "The owner has to allow these with a label on the pull request:"
  sed 's/^[a-z-]*: /  /' "$logs/by-label"
fi
if [ ${#failed[@]} -gt 0 ]; then
  # The Stop hook shows Claude only the end of this, so the first failure, often the cause, is last.
  for ((i = ${#failed[@]} - 1; i >= 0; i--)); do
    name=${failed[i]}
    printf '\n== %s (full output: %s)\n' "$name" "$logs/$name"
    tail -n 30 "$logs/$name"
  done
  printf '\nFailed:'
  printf ' [%s]' "${failed[@]}"
  echo
  exit 1
fi
echo "$now" > .tmp/check.passed
echo "Passed for ${#files[@]} changed files. CI still checks the whole repository."
