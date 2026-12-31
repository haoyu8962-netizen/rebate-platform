#!/usr/bin/env bash
# Out-of-sandbox verification (规划/11 §2.3 steps 3, 5 and 7, §4.1, §9.3 #6; ADR-0001 §4.2 #9, §7).
#
#   verify-container.sh <id> [--worktree <path>]
#                           [--fast | --red [--base <ref>] | --related [--base <ref>] | --browser
#                            | --tests <path> [<path>…] | --int-shard <i|rest>
#                            | --fast-part <base|spec-i>]
#                           [--dry-run]
#
#   (default)  `pnpm verify` — the task's verification; it alone decides the task. verify/<n>/
#   --fast     `pnpm run verify:fast` — the entry the Claude Opus implementation subagent uses for
#              its own test runs (default split of 2026-10-05, ops/approvals.yaml id 19). No
#              PostgreSQL, no Redis, `--network none`. verify-fast/<n>/; never evidence of
#              verification.
#   --red      the isolated red run of the rule tests Codex wrote (规划/11 §2.3 step 3; CR-12):
#              only the task's new rule-test files (inside its trusted test_paths, changed
#              against --base, default the branch point with origin/main), each run by the
#              trusted Vitest project that takes it (tools/ops/red-plan.ts, red-projects.json;
#              a file no project takes stops the run, CR2-04) with the trusted red reporter
#              (verify-image/red-reporter.mjs, keeps the failure causes, CR2-03); reports go to
#              red/<n>/out/<project>.json and tools/guard/red-check.ts reconciles them with the
#              expected list (exit code = red-check's). The groups whose project needs
#              PostgreSQL run in their own container with the one-shot PostgreSQL and Redis on the
#              internal network; all other groups run in a container with no network and no
#              database URL. A browser rule test (project `browser: true`, spec-browser) needs an
#              image with Playwright's browser: without playwright in the lockfile the run stops.
#              Before anything runs, the trusted test-guard checks the worktree against the same
#              base (CT-06zzzzt): a static finding stops the run (exit 2, guard-git fails on it in
#              CI whatever the ledger declares); add-only findings (changed frozen test assets) are
#              noted on stderr and the run goes on (CI needs them declared in the task's ledger).
#              After red-check (CT-06zzzzzz, D10-2341) the trusted tools/ci/evidence-check.ts
#              --early checks the shape of the frozen-test changes (merge-base(base, S) → S
#              against the ledger's modify_existing at S, S the commit of the snapshot tree the
#              red run used: HEAD, or a commit-tree object on HEAD when the work tree has
#              uncommitted changes): its JSON goes to red/<n>/evidence-shape.json, its stderr to
#              red/<n>/evidence-shape.err, and the log ends with `evidence shape: N problem(s)`
#              (only `evidence shape: not checked (exit X)` when it could not run). It never
#              changes the exit code. --dry-run prints its arguments as `evidence_shape`.
#              Then, only when red-check passed (CT-06zzzzzzzn, D10-3332 ⑥ / D10-3356), the same
#              snapshot is type-checked with `tsc -b test` in a container set up as the offline
#              red group (same image, --network none, same hardening, memory limit, Node heap and
#              time limit): any compiler exit other than 0 fails the red run (exit 1), located
#              errors or not (137 killed, 124 time limit, a global TS5083 alike). The compiler
#              output goes to red/<n>/typecheck.txt and the log; result.json gets typecheck
#              { exit_code (the compiler's), errors: every `path(line,col): error TSnnnn` in order,
#              continuation lines joined to their message } (null when it did not run), and the
#              log ends with one line naming each file and TS code. When red-check rejects the
#              run, or fails to run, nothing is compiled and the exit code stays red-check's.
#   --related  the tests related to the branch's source changes, on the PR head (CT-06zzzzv,
#              FU-RED-RUNS-TEST-GUARD, D10-1292 step 1, round 2 D10-1337; --red is unchanged): the
#              files changed from the branch point with --base (default as for --red) to the
#              snapshot tree that runs (uncommitted and untracked files included), without test
#              files, test/**, ops/**, docs/** and *.md (tools/ops/related-sources.ts, from the
#              trusted root) go to `vitest related <files> --run --passWithNoTests` of the unit
#              project (test/vitest.config.ts; no integration tests), in the same container as
#              --fast (no network, offline install, same limits). The Vitest JSON report stays in
#              related/<n>/out/ (written by untrusted code: only regular files, no links, are
#              read); tools/ops/related-report.ts (trusted) sums it up in related/<n>/related.json
#              (sources, related files, tests, duration, over_cap, the failed tests "file > full
#              name", the files that failed to load, status green | red | no_related_tests, and
#              data_sources, removed_or_renamed, force_all: what vitest related cannot see). No
#              source change: no container, related.json says skipped, exit 0. Exit code 0 green
#              or no related test, 1 red (each red test and load-error file printed on stdout,
#              escaped, at most 200 lines), 2 usage or environment (stop; never a pass).
#              Does not take the verify slot (as --red); never evidence of verification.
#              related.json also records both ends of the diff: fork_point (the merge base) and
#              tree (the snapshot; CT-06zzzzz ⑦).
#   --tests    the named test files or directories, on the PR head (CT-06zzzzz, D10-1319 /
#              D10-1334): every <path> (repository-relative, [A-Za-z0-9_./@-], no `..`, not starting
#              with / or -; 1 to 200 of them, up to the next `--` option) is a file or directory of
#              the snapshot tree (uncommitted and untracked files included; the worktree must be the
#              top of its own git work tree, with a commit) and expands to its *.test.ts / *.test.tsx
#              files (sorted, no duplicates; a path not in the tree or holding none stops the run).
#              The trusted red-plan.ts groups them with verify-image/tests-projects.json (a file no
#              project takes, or a browser project, stops the run: browser tests run with
#              --browser). Same split and isolation as --red: the database groups in one container on
#              the internal network with the one-shot PostgreSQL and Redis (or the host services),
#              TEST_PG_ADMIN_URL and TEST_REDIS_URL only; the others in one with `--network none`
#              and no database URL; both mount only /src, /store and /out and run a trusted inline
#              script (TESTS_SH) instead of the entrypoint: `vitest run --config <config>
#              --reporter=json` per group, one time limit shared by the groups of a container.
#              The list and the plan travel in files only (files.txt, plan.json; each container's
#              part as out/tests-plan.<database|offline>.json, written before it starts), never as
#              one argument or environment string (Linux: 128 KiB each).
#              tools/ops/tests-report.ts (trusted) sums the reports up in tests/<n>/tests.json
#              (with commit, tree and the paths as given). No test-guard, no red-check, no --base,
#              no verify slot, never result.json: never evidence of verification, no gate. Exit code
#              0 green, 1 red (each red test and load-error file printed on stdout, escaped, at most
#              200 lines), 2 usage or environment (stop; never a pass).
#   --browser the browser tests: every browser project of red-projects.json, in its order, in one
#              container with `--network none` (loopback only) and the image's headless Chromium:
#              spec-browser (F1-01j: every test/spec/**/*.browser.test.{ts,tsx}, Vitest browser
#              mode) and build-smoke (F1-01k: builds the H5 entries and the admin console, serves
#              them on 127.0.0.1 and opens each one; every test/spec/**/*.smoke.test.ts).
#              Screenshots and one Vitest JSON report per project are exported to browser/<n>/out/
#              (screenshots/ — the build smoke's are screenshots/smoke-<entry>.png —,
#              <project>.vitest-report.json) for comparison with the design boards; the log counts
#              both kinds. The screenshot comparison report (test/.tmp/visual-baseline/ of the run:
#              summary-*.json, actual and diff images; regular files only, links left out) is
#              exported to browser/<n>/out/visual-baseline/ whatever the results; the log and
#              result.json (visual_baseline { files, summaries }, 0 and 0 without one) count it,
#              never the exit code (D10-3369). Exit code = the first failing project's (every
#              project still runs), or 1 when all passed but no screenshot was exported. The
#              browser's temporary directory is a volume on the host's disk, not the /tmp tmpfs
#              (CT-06browsermem, COULI_BROWSER_TMPDIR: see BROWSER_TMP below; the same for the
#              browser tests of the full pnpm verify). Like
#              --fast an implementer's own check, never evidence of verification
#              (tools/ci/evidence-check.ts accepts verify and red only).
#   --int-shard <i|rest>  one segment of `pnpm test:int` as CI runs it (CT-06zzzzzzza, D10-2443 ②
#              ③): the segments and their commands are those tools/ci/int-shards.ts reads from the
#              trusted root's .github/workflows/ci.yml (verify-int-<i>: shard i/N of
#              @couli/spec-tests; rest: every other package, unsharded) — never the worktree's; a
#              segment not in that list stops the run (exit 2). Runs alone (not with --fast, --red,
#              --related, --browser, --tests or --base). Same container, network, one-shot PostgreSQL
#              and Redis (or host services), PROP_SEED / PROP_RUNS, memory and time limit as the
#              default pnpm verify, and the verify slot as it; inside, a trusted inline script
#              (INT_SHARD_SH) runs that command with Vitest's JSON reporter added after `--` (each
#              package's report lands in out/<package dir>.vitest-report.json). result.json adds
#              segment, command, files and tests (the test files and tests of the reports, summed by
#              the trusted int-shards.ts --sum-reports) and int_files_total (every test:int file of
#              the snapshot, int-shards.ts --count-int-files; the same on every segment of a tree).
#              Exit code = the command's (124 = time limit); a command that exits 0 while a
#              package it ran has no report in out/ (or a report there is not a regular Vitest
#              report) is recorded with exit_code 2 and `error` ("report missing: <package>"), and
#              the script exits 2; a failed command keeps its code, `error` added. Output
#              int-shard/<n>/. Several
#              segments of one tree make one full verify only through
#              tools/ops/verify-sharded-summary.ts.
#   --fast-part <base|spec-i>  one part of verify:fast as CI runs it (CT-06zzzzzzzb, D10-2503 /
#              D10-2504): the parts and their commands are those tools/ci/fast-parts.ts reads from
#              the trusted root's .github/workflows/ci.yml and package.json (base: the verify:fast
#              steps with `pnpm run test` as the verify-unit job runs it, without
#              @couli/spec-tests; spec-i: the verify-spec-<i> shard command) — never the
#              worktree's; the parts together run exactly the tests of verify:fast. A part not in
#              that list stops the run (exit 2). Runs alone (not with --fast, --red, --related,
#              --browser, --tests, --int-shard or --base). Same container, offline install, memory
#              and time limit as --fast, and the verify slot as --int-shard. Its commands run one by
#              one (FAST_STEPS_SH): the first non-zero exit ends the part (as ` && `), the log has a
#              `[step]` line before and after each step (UTC time, command, seconds, exit code).
#              Output fast-part/<n>/ (never verify-fast/); result.json adds fast_part { part,
#              commands } and steps [{ command, started_at, finished_at, exit_code }]. Exit code =
#              the container's (124 = time limit); the steps record only fills `steps`: after an exit
#              0 a record missing, not a regular file, of another shape, short or with a non-zero
#              step gives `error` and exit 2. Several parts of one tree count as verify:fast only
#              through tools/ops/verify-sharded-summary.ts.
#   --dry-run  prints what would run (script, commit, tree, red files, test_guard counts; --related:
#              base and sources; --tests: files and plan; --int-shard: int_shard { segment, command };
#              --fast: steps, the trusted verify:fast split on ` && ` — shown only: the real --fast
#              run is `pnpm run verify:fast` as one command; --fast-part: fast_part { part, commands })
#              as one JSON line and starts nothing; no run directory is created.
#
# There is no host fallback (CR-01; 规划/11 §4.1, §8): every test or task file runs only in this
# container. `--host` is refused; without Docker the script stops (exit 2) and the run goes to CI.
#
# The container has no way out:
#   - per-run `--internal` network (or none); a one-shot PostgreSQL (TEST_PG_ADMIN_URL) and a
#     one-shot Redis (TEST_REDIS_URL) attached ONLY to it, no published port, data on tmpfs;
#   - worktree mounted read-only at /src and copied to a tmpfs before anything runs;
#   - dependencies from an offline pnpm store (volume keyed by the lockfile hash;
#     filled by one networked `pnpm fetch` that sees nothing but the lockfile and
#     pnpm-workspace.yaml);
#   - non-root, read-only root file system, no capabilities, no Docker socket; the red run
#     additionally mounts its own output directory (reports only);
#   - planning text for guards and tools tests comes from a read-only, single-commit
#     snapshot of the planning repository at SPEC_REF, mounted at /spec.
# Exit code = the exit code of the script run (124 = time limit); --red: red-check's, or 1 when
# red-check passed and the type check of the rule tests did not (CT-06zzzzzzzn). Exit code
# 2 = usage or infrastructure error (no result.json is written in that case).
#
# Output: <runs>/<id>/{verify,verify-fast,red,related,browser,int-shard,fast-part}/<n>/log.txt and
#   result.json
#   { mode: container, script: verify|verify:fast|red|related|browser|int-shard|fast-part, exit_code, commit, tree,
#     prop_seed, prop_runs, started_at, finished_at }  — red adds red_tests, expected, reports
#     (path + sha256) and typecheck { exit_code, errors } (null: not run); related writes
#     related.json beside it; browser leaves its screenshots and
#     report in out/ and adds visual_baseline { files, summaries } (out/visual-baseline/).
#     --tests writes <runs>/<id>/tests/<n>/{files.txt,plan.json,log.txt,out/,tests.json} and no
#     result.json.
# `tree` is the git tree of the work tree as verified (uncommitted changes included). The tree
# is exported once into an immutable snapshot and that snapshot is what gets verified, so the
# hash and the exit code always describe the same files; git-ignored paths never reach it.
#
# The image: tools/ops/verify-image/Dockerfile with the pnpm of `packageManager` and the
# Playwright browser of the lockfile's `playwright` version (none: no browser); both versions are
# part of the image tag, so a lockfile that moves either one builds a new image.
#
# This script, the Dockerfile and the entrypoint are gates: run them from the
# trusted root, never from the task worktree (规划/11 §2.4).
#
# Environment: COULI_RUNS, COULI_TRUSTED_ROOT, COULI_SPEC_REPO (conventions C7);
#   COULI_VERIFY_TIMEOUT_SECS (default 3600, at most 3600; CT-06v, CT-06zxf); COULI_VERIFY_PREFIX (default couli-verify;
#   COULI_VERIFY_VITEST_MAX_WORKERS (default 2, an integer 1..32; CT-06zzza): VITEST_MAX_WORKERS of every
#   container that runs tests. turbo runs every package's tests at once and each vitest would start one
#   worker per CPU less one, which starved the AppModule start-up tests past their 5 s on this Mac.
#   prefix of every container, network and volume this script creates);
#   COULI_VERIFY_MEMORY (CT-06zzzzu, FU-VERIFY-CONTAINER-MEMORY, D10-1219): unset or empty, no memory
#   limit (as before); else <1..6 digits, no leading 0><m|g> (e.g. 9g, 512m; anything else: exit 2
#   before any docker call or run directory). Every container that runs tests (the --red groups,
#   --browser, --fast, pnpm verify) starts with `--memory <value> --memory-swap <value>` (no swap);
#   pnpm fetch, PostgreSQL, Redis and the image build get no limit. --dry-run prints it as `memory`.
#   (--related runs in the --fast container and gets the same limit.)
#   PROP_SEED (default 20261001) reaches every run. PROP_RUNS has no default here (D10-499): it is
#   passed only when the caller sets it, and result.json records it as prop_runs (null when unset).
#   Unset, the pure property tests keep the 10000 of @couli/testing (规划/11 §4.2) and the integration
#   tests take the 2000 of their test:int scripts (D10-210, D10-499).
#
# Verify slot (CT-06zzzx, FU-COLIMA-VERIFY-SLOT, D10-950: several verify:fast runs at once in the
# Colima VM ran its root `tsc -b` out of memory, exit 137). --fast and the default pnpm verify run
# one at a time per slot directory (and --int-shard, a part of pnpm verify, with them: CT-06zzzzzzza;
# and --fast-part, a part of verify:fast: CT-06zzzzzzzb);
# --red, --related, --tests, --browser and --dry-run never take or check the slot.
#   COULI_VERIFY_SLOT_DIR          default <runs>/verify-slot (created when missing)
#   COULI_VERIFY_SLOT_WAIT_SECS    the longest wait for the slot, default 1800 (a positive integer);
#                                  past it exit 2 naming the holder, before any container is
#                                  started (only a docker ps may have run, CT-06zzzzb)
#   COULI_VERIFY_SLOT_REPORT_SECS  while waiting, the holder and the time waited are printed at the
#                                  start and every so many seconds, default 60 (a positive integer)
#   COULI_VERIFY_SLOT_ORPHAN_SECS  a lock or takeover gate without an owner file whose directory is
#                                  older than this is an orphan and is removed, default 30 (a positive
#                                  integer; CT-06zzzzb)
#   COULI_VERIFY_SLOT_PS_TIMEOUT_SECS  the longest a docker ps of the stale check may run (it runs
#                                  under the takeover gate), default 10 (a positive integer); one
#                                  that outlives it is killed and counts as failed (CT-06zzzzb)
# The slot is taken before the run directory, the snapshot and the first docker call and released
# however the script ends (see slot_acquire / slot_release below; tools/ops/README.md).
# CT-06zzzzy (D10-1365): the owner file is put in place with ln (never over another run's owner)
# and read back; a run whose owner is not the one read back did not get the slot ("lost the verify
# slot while taking it") and waits again. Before the services and the verify container start, a
# run holding the slot checks once more that the owner token is still its own; when it is not
# ("the verify slot is no longer this run's"), it exits 2 without starting them, no result.json.
#
# Host services (owner 2026-10-08/09: no Docker on the orchestrating Mac; runs go to the AWS test
# machine, and the test database does not run in Docker there — plan A of 2026-10-09). With
# COULI_VERIFY_HOST_SERVICES=1 every run that needs databases (pnpm verify, the integration groups
# of --red and --tests) gets, instead of the PostgreSQL and Redis containers, a fresh one-shot PostgreSQL and
# Redis started from the host's installed binaries and removed after the run:
#   COULI_VERIFY_SVC_USER   unprivileged user the services run as (default couli-svc); it must
#                           have no group but COULI_VERIFY_SVC_GROUP
#   COULI_VERIFY_SVC_GROUP  group of the sockets (default couli-sock); only the run's container
#                           gets it (--group-add)
#   COULI_VERIFY_SVC_ROOT   tmpfs for the instances (default /var/lib/couli-ephemeral, 0700 user)
#   COULI_VERIFY_PG_BIN     PostgreSQL 18 binaries (default /usr/lib/postgresql/18/bin)
#   COULI_VERIFY_REDIS_BIN  directory of redis-server and redis-cli (default /usr/bin)
# The host is prepared once by couli-runs/RUNNER/setup-isolation.sh; this script needs sudo
# (systemd-run, systemctl, nft, install, rm) and flock. What changes in that mode, and nothing else:
#   - before the services start: the nftables table `inet couli_isolation` must reject every packet
#     of the services user (checked, plus a live probe as that user), else exit 2; one run at a
#     time on the whole host (flock on /run/lock/couli-host-services.lock, shared by every lane
#     and every COULI_RUNS; the lock dies with the process); the instance root must be the
#     dedicated tmpfs mount point (owned by the services user, 0700), else exit 2; whatever an
#     earlier killed run left (containers labelled couli.services=host, transient units
#     couli-svc-*, the directories of runs in the registry /run/lock/couli-host-services.runs, the
#     user's processes, /dev/shm, /dev/mqueue and SysV IPC objects) is removed first, or the run
#     stops (exit 2); an unregistered entry in the instance root is never removed (exit 2);
#   - initdb on the tmpfs (superuser postgres, a random password that exists only in this run; it
#     reaches initdb on stdin, never a command line), then postgres (listen_addresses='', unix
#     socket only, 0770 to the socket group) and redis-server (port 0, unix socket only, no RDB or
#     AOF, maxmemory 256mb noeviction as infra/local/compose.yaml / ADR-0001 §4.2 #17; MIGRATE,
#     REPLICAOF, SLAVEOF, MODULE, DEBUG, SAVE, BGSAVE, BGREWRITEAOF, SHUTDOWN, FAILOVER, SYNC,
#     PSYNC disabled, protected settings immutable; CONFIG stays for the rule tests' CONFIG GET),
#     each a transient systemd unit as the services user, sandboxed: own empty network namespace,
#     AF_UNIX only, IPAddressDeny=any, own IPC namespace (RemoveIPC), /tmp, /var/tmp and /dev/shm
#     inside the run directory on the tmpfs, read-only system, no /home, /root, /run, /Users,
#     /var/log, /data or the host services' configuration (Pigsty's passwords), only its own run
#     directory writable, no capabilities, no new privileges, @system-service calls only,
#     MemoryMax=4G, TasksMax=512, own /proc view, RuntimeMaxSec; whatever COPY ... PROGRAM starts
#     runs inside that sandbox too;
#   - the database container runs with `--network none` and gets only the run's socket directory
#     (the two sockets) read-only, the socket group, and a small proxy (node, written by this
#     script, mounted read-only) on 127.0.0.1:5432 / 127.0.0.1:6379 that forwards to the two
#     sockets: TEST_PG_ADMIN_URL is postgres://postgres:<password>@127.0.0.1:5432/postgres and
#     TEST_REDIS_URL redis://127.0.0.1:6379/0 (packages/db/src/pg-url.ts and the test Redis probe
#     take host:port URLs only; pg_dump of db:check connects the same way);
#   - after the run (also on failure, time-out or signal) the units are stopped and the run
#     directory removed, each confirmed: a unit is stopped only when systemd says not-found, or
#     loaded and inactive / failed (no answer, an empty answer or a time-out is not stopped); no
#     process of the services user may be left; the directory must be reported absent (a check
#     that cannot run is not "absent"); no IPC or shared memory may be left. result.json is written
#     only after all that succeeded (a failed clean-up or a service that does not start is an
#     infrastructure error: exit 2, no result.json); the one-shot password is replaced in the log,
#     red-check.json and every regular file under out/ before the result is derived from them
#     (handed to node on stdin, never on a command line; a failure is exit 2); the database
#     container's whole docker run has a host-side hard limit (its own limit plus 15 minutes):
#     past it the containers are removed and the run stops with exit 2, no result;
#   - result.json has "gate" (recorded when the run starts: the trusted root's commit, whether its
#     tracked files equal that commit — an overlaid gate does not —, this script's sha256) and
#     "services": "host-ephemeral".
# Unset, the script behaves exactly as without these lines.
set -euo pipefail

PG_IMAGE='pgvector/pgvector:0.8.6-pg18-trixie'
# Same image as infra/local/compose.yaml and the verify-int job of .github/workflows/ci.yml.
REDIS_IMAGE='redis:7.4.11-alpine'
DEFAULT_PROP_SEED=20261001

log() { printf '%s\n' "$*" >&2; }
die() { log "verify-container: $*"; exit 2; }
usage() { log "usage: verify-container.sh <id> [--worktree <path>] [--fast | --red [--base <ref>] | --related [--base <ref>] | --browser | --tests <path> [<path>...] | --int-shard <i|rest> | --fast-part <base|spec-i>] [--dry-run]"; exit 2; }

sha256_stdin() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum | cut -d' ' -f1
  else shasum -a 256 | cut -d' ' -f1
  fi
}

now_utc() { date -u '+%Y-%m-%dT%H:%M:%SZ'; }

# True when $1 is $2 or lies below it (both absolute, physical paths).
is_under() {
  [ -n "$2" ] || return 1
  case "$1/" in "$2"/*) return 0 ;; esac
  return 1
}

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
SELF_ROOT="$(cd "$SELF_DIR/../.." && pwd -P)"

ID=''
WORKTREE=''
MODE='container'
SCRIPT='verify'
BASE_ARG=''
DRY_RUN=0
# --tests (CT-06zzzzz): the paths as given, and how many.
TESTS_PATHS=()
TESTS_N=0
TESTS_MAX=200
TESTS_ALONE="--tests runs alone: not with --fast, --red, --related, --browser or --base"
# --int-shard (CT-06zzzzzzza): the segment as given; its command comes from the trusted root.
INT_SHARD=''
INT_SHARD_CMD=''
INT_SHARD_ALONE="--int-shard runs alone: not with --fast, --red, --related, --browser, --tests or --base"
# --fast-part (CT-06zzzzzzzb): the part as given; its commands come from the trusted root.
FAST_PART=''
FAST_PART_ALONE="--fast-part runs alone: not with --fast, --red, --related, --browser, --tests, --int-shard or --base"
set_script() {
  [ "$SCRIPT" != fast-part ] || die "$FAST_PART_ALONE"
  [ "$SCRIPT" != int-shard ] || die "$INT_SHARD_ALONE"
  [ "$SCRIPT" != tests ] || die "$TESTS_ALONE"
  [ "$SCRIPT" = verify ] || die "give at most one of --fast, --red and --browser (or --related)"
  SCRIPT="$1"
}
# A --tests path: repository-relative, only the ASCII bytes [A-Za-z0-9_./@-], no `..`, not starting
# with / or -. The characters are spelled out: a range (A-Z) follows the locale's collation and may
# take non-ASCII letters, a listed character is only itself in every locale. No subprocess: this
# runs once per test file of the snapshot.
tests_path_ok() {
  [ -n "$1" ] && [[ "$1" != *..* ]] || return 1
  case "$1" in /* | -*) return 1 ;; esac
  [[ "$1" =~ ^[ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_./@-]+$ ]]
}
while [ $# -gt 0 ]; do
  case "$1" in
    --tests)
      [ "$SCRIPT" != fast-part ] || die "$FAST_PART_ALONE"
      [ "$SCRIPT" != int-shard ] || die "$INT_SHARD_ALONE"
      [ "$SCRIPT" = verify ] || die "$TESTS_ALONE"
      SCRIPT='tests'
      shift
      # Every argument up to the next `--` option is a path.
      while [ $# -gt 0 ] && [[ "$1" != --* ]]; do
        tests_path_ok "$1" || die "--tests: not a plain repository-relative path ([A-Za-z0-9_./@-], no '..', not starting with / or -): '$1'"
        TESTS_N=$((TESTS_N + 1))
        [ "$TESTS_N" -le "$TESTS_MAX" ] || die "--tests takes at most $TESTS_MAX paths"
        TESTS_PATHS+=("$1")
        shift
      done
      [ "$TESTS_N" -gt 0 ] || die "--tests needs at least one test file or directory (repository-relative)"
      ;;
    --int-shard)
      [ "$SCRIPT" != fast-part ] || die "$FAST_PART_ALONE"
      [ "$SCRIPT" = verify ] || die "$INT_SHARD_ALONE"
      { [ $# -ge 2 ] && [[ "$2" =~ ^([1-9][0-9]{0,3}|rest)$ ]]; } ||
        die "--int-shard needs a segment: a shard number 1..N or rest (tools/ci/int-shards.ts)"
      SCRIPT='int-shard'
      INT_SHARD="$2"
      shift 2
      ;;
    --fast-part)
      [ "$SCRIPT" = verify ] || die "$FAST_PART_ALONE"
      { [ $# -ge 2 ] && [[ "$2" =~ ^(base|spec-[1-9][0-9]{0,3})$ ]]; } ||
        die "--fast-part needs a part: base or spec-<i> (tools/ci/fast-parts.ts)"
      SCRIPT='fast-part'
      FAST_PART="$2"
      shift 2
      ;;
    --fast)
      set_script 'verify:fast'
      shift
      ;;
    --red)
      set_script 'red'
      shift
      ;;
    --browser)
      set_script 'browser'
      shift
      ;;
    --related)
      set_script 'related'
      shift
      ;;
    --base)
      [ $# -ge 2 ] || usage
      BASE_ARG="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --worktree)
      [ $# -ge 2 ] || usage
      WORKTREE="$2"
      shift 2
      ;;
    --host)
      # CR-01: a host run would execute the task's (Codex-written) tests and code on the host.
      die "--host is no longer accepted: tests and task code run only in the isolated container (规划/11 §4.1, §8). Start Docker, or hand the run to CI."
      ;;
    -h | --help) usage ;;
    -*) die "unknown option: $1" ;;
    *)
      [ -z "$ID" ] || usage
      ID="$1"
      shift
      ;;
  esac
done
[ -n "$ID" ] || usage
if ! [[ "$ID" =~ ^[A-Z][A-Z0-9]*-[0-9]+[a-z]*$ ]]; then die "invalid task id: $ID"; fi
if [ -n "$BASE_ARG" ] && [ "$SCRIPT" = tests ]; then die "$TESTS_ALONE"; fi
if [ -n "$BASE_ARG" ] && [ "$SCRIPT" = int-shard ]; then die "$INT_SHARD_ALONE"; fi
if [ -n "$BASE_ARG" ] && [ "$SCRIPT" = fast-part ]; then die "$FAST_PART_ALONE"; fi
if [ -n "$BASE_ARG" ] && [ "$SCRIPT" != red ] && [ "$SCRIPT" != related ]; then die "--base applies to --red and --related only"; fi
if [ -n "$BASE_ARG" ] && ! [[ "$BASE_ARG" =~ ^[A-Za-z0-9][A-Za-z0-9._/@^~-]*$ ]]; then die "invalid --base: $BASE_ARG"; fi

# Same layout rule as tools/lib/paths.ts (findRunsDir, D10-222): the couli-runs directory that
# contains HANDOFF.md, found walking up from the checkout's parent (a couli-runs directory itself,
# or a couli-runs child); COULI_RUNS overrides it; neither is an error, never a guessed path.
FOUND_RUNS=''
dir="$(dirname "$SELF_ROOT")"
while :; do
  if [ "$(basename "$dir")" = couli-runs ] && [ -f "$dir/HANDOFF.md" ]; then FOUND_RUNS="$dir"; break; fi
  if [ -f "$dir/couli-runs/HANDOFF.md" ]; then FOUND_RUNS="$dir/couli-runs"; break; fi
  [ "$(dirname "$dir")" = "$dir" ] && break
  dir="$(dirname "$dir")"
done
if [ -n "$FOUND_RUNS" ]; then PROJECTS="$(dirname "$FOUND_RUNS")"; else PROJECTS="$(dirname "$SELF_ROOT")"; fi
if [ -n "${COULI_RUNS:-}" ]; then
  mkdir -p "$COULI_RUNS"
  RUNS="$(cd "$COULI_RUNS" && pwd -P)"
elif [ -n "$FOUND_RUNS" ]; then
  RUNS="$FOUND_RUNS"
else
  die "no run-state directory for $SELF_ROOT: set COULI_RUNS, or keep the checkout under a couli-runs directory (or next to one) that contains HANDOFF.md"
fi

if [ -n "${COULI_TRUSTED_ROOT:-}" ]; then
  TRUSTED="$(cd "$COULI_TRUSTED_ROOT" && pwd -P)"
elif [ -d "$RUNS/trusted/rebate-platform/tools/guard" ]; then
  TRUSTED="$(cd "$RUNS/trusted/rebate-platform" && pwd -P)"
else
  TRUSTED="$SELF_ROOT"
fi
if [ "$TRUSTED" != "$SELF_ROOT" ]; then
  die "run this script from the trusted root: $TRUSTED/tools/ops/verify-container.sh"
fi
# A task worktree is the Codex sandbox's writable root: it can never be the trusted root, with
# or without COULI_TRUSTED_ROOT (规划/11 §2.4; same rule as tools/lib/paths.ts).
case "$SELF_ROOT/" in
  "$RUNS"/worktrees/?* | */couli-runs/worktrees/?*)
    die "refusing to run from the task worktree $SELF_ROOT: gates are never read from the branch under test (规划/11 §2.4)"
    ;;
esac
IMG_DIR="$SELF_DIR/verify-image"

# --int-shard (CT-06zzzzzzza): the segment's command from the trusted root's ci.yml, read by the
# trusted tools/ci/int-shards.ts (never the worktree's workflow). A segment not in its list stops
# the run; the command must look like what int-shards.ts accepts (plain words, no shell syntax but
# the quotes of the negated filter).
INT_CMD_RE="^pnpm test:int( [A-Za-z0-9_./@=:'!-]+)*\$"
if [ "$SCRIPT" = int-shard ]; then
  int_shards_doc="$(cd "$TRUSTED" && node tools/ci/int-shards.ts --workflow "$TRUSTED/.github/workflows/ci.yml")" ||
    die "cannot read the test:int segments of $TRUSTED/.github/workflows/ci.yml (tools/ci/int-shards.ts)"
  INT_SHARD_CMD="$(node -e '
    const doc = JSON.parse(process.argv[1]);
    const seg = doc.segments.find((s) => s.id === process.argv[2]);
    if (seg === undefined) {
      process.stderr.write(doc.segments.map((s) => s.id).join(", "));
      process.exit(1);
    }
    process.stdout.write(seg.command);
  ' "$int_shards_doc" "$INT_SHARD" 2>&1)" ||
    die "--int-shard $INT_SHARD is not a segment of $TRUSTED/.github/workflows/ci.yml (segments: $INT_SHARD_CMD)"
  [[ "$INT_SHARD_CMD" =~ $INT_CMD_RE ]] || die "unexpected test:int command for segment $INT_SHARD: $INT_SHARD_CMD"
fi

# --fast-part (CT-06zzzzzzzb, D10-2503 / D10-2504): the commands of that part of the trusted ci.yml
# and package.json (tools/ci/fast-parts.ts), run one by one in the container (FAST_STEPS_SH), from
# the trusted root only (never the worktree's files). A part not in its list stops the run; every
# command must be plain words (the quotes and ! of a negated filter aside), checked again inside
# the container. --fast --dry-run only shows the trusted package.json's verify:fast split on &&
# (tools/ci/fast-parts.ts --steps); the real --fast run is the entrypoint's `pnpm run verify:fast`.
FAST_CMD_RE="^[A-Za-z0-9_./@=:,+%'!-]+( [A-Za-z0-9_./@=:,+%'!-]+)*\$"
STEP_CMDS=()
STEP_LINES=''
if { [ "$SCRIPT" = 'verify:fast' ] && [ "$DRY_RUN" = 1 ]; } || [ "$SCRIPT" = fast-part ]; then
  if [ "$SCRIPT" = fast-part ]; then
    fast_doc="$(cd "$TRUSTED" && node tools/ci/fast-parts.ts --workflow "$TRUSTED/.github/workflows/ci.yml" --package-json "$TRUSTED/package.json")" ||
      die "cannot read the verify:fast parts of $TRUSTED/.github/workflows/ci.yml and $TRUSTED/package.json (tools/ci/fast-parts.ts)"
  else
    fast_doc="$(cd "$TRUSTED" && node tools/ci/fast-parts.ts --steps --package-json "$TRUSTED/package.json")" ||
      die "cannot read the verify:fast steps of $TRUSTED/package.json (tools/ci/fast-parts.ts --steps)"
  fi
  STEP_LINES="$(node -e '
    const doc = JSON.parse(process.argv[1]);
    const want = process.argv[2];
    let commands = doc.steps;
    if (want !== "") {
      const part = (doc.parts ?? []).find((p) => p.id === want);
      if (part === undefined) {
        process.stderr.write((doc.parts ?? []).map((p) => p.id).join(", "));
        process.exit(1);
      }
      commands = part.commands;
    }
    const ok = (c) => typeof c === "string" && c !== "" && !/[\r\n]/.test(c);
    if (!Array.isArray(commands) || commands.length === 0 || !commands.every(ok)) {
      process.stderr.write("no commands");
      process.exit(1);
    }
    process.stdout.write(commands.join("\n"));
  ' "$fast_doc" "$FAST_PART" 2>&1)" || {
    if [ "$SCRIPT" = fast-part ]; then
      die "--fast-part $FAST_PART is not a part of $TRUSTED/.github/workflows/ci.yml (parts: $STEP_LINES)"
    fi
    die "no verify:fast steps in $TRUSTED/package.json: $STEP_LINES"
  }
  while IFS= read -r c; do
    [[ "$c" =~ $FAST_CMD_RE ]] || die "unexpected verify:fast command: $c"
    STEP_CMDS+=("$c")
  done <<<"$STEP_LINES"
fi

[ -n "$WORKTREE" ] || WORKTREE="$RUNS/worktrees/$ID"
[ -d "$WORKTREE" ] || die "worktree does not exist: $WORKTREE"
WT="$(cd "$WORKTREE" && pwd -P)"

# /tmp and $TMPDIR are writable roots of the Codex sandbox (规划/11 §0, §2.4):
# a worktree there could have been rewritten by the run we are about to verify.
tmp_phys=''
if [ -n "${TMPDIR:-}" ] && [ -d "${TMPDIR%/}" ]; then tmp_phys="$(cd "${TMPDIR%/}" && pwd -P)"; fi
for bad in /tmp /private/tmp "${TMPDIR:-}" "$tmp_phys"; do
  bad="${bad%/}"
  if is_under "$WT" "$bad"; then die "refusing a worktree under $bad: $WT"; fi
done

# --tests runs the snapshot tree of a git work tree: checked before anything else of the worktree.
if [ "$SCRIPT" = tests ]; then
  tests_top="$(git -C "$WT" rev-parse --show-toplevel 2>/dev/null || true)"
  { [ -n "$tests_top" ] && [ "$(cd "$tests_top" && pwd -P)" = "$WT" ] &&
    git -C "$WT" rev-parse --verify -q 'HEAD^{commit}' >/dev/null 2>&1; } ||
    die "--tests needs a worktree that is the top of its own git work tree, with a commit: $WT"
fi

[ -f "$WT/package.json" ] || die "no package.json in $WT"

# CT-06v (2026-10-19): the default was 1200 and the cap too; with 464 integration test files a full
# verify ran past it (exit 124 in test:browser). The switch may lower or raise the limit up to the
# cap; the host-services limits (svc_run, RuntimeMaxSec) follow TIMEOUT_SECS. CT-06zxf (D10-372,
# 2026-10-27): default 2400 -> 3600 — 164 full verifies on the test machine 10-23..26 passed in
# 29.4-39.8 min, and all 9 exit-124 runs stopped at 40.1-40.5 min, the old default.
MAX_TIMEOUT_SECS=3600
DEFAULT_TIMEOUT_SECS=3600
TIMEOUT_SECS="${COULI_VERIFY_TIMEOUT_SECS:-$DEFAULT_TIMEOUT_SECS}"
if ! [[ "$TIMEOUT_SECS" =~ ^[1-9][0-9]*$ ]]; then die "COULI_VERIFY_TIMEOUT_SECS must be a positive integer"; fi
if [ "$TIMEOUT_SECS" -gt "$MAX_TIMEOUT_SECS" ]; then die "COULI_VERIFY_TIMEOUT_SECS is capped at $MAX_TIMEOUT_SECS"; fi
VITEST_WORKERS="${COULI_VERIFY_VITEST_MAX_WORKERS:-2}"
if ! [[ "$VITEST_WORKERS" =~ ^[1-9][0-9]*$ ]] || [ "$VITEST_WORKERS" -gt 32 ]; then
  die "COULI_VERIFY_VITEST_MAX_WORKERS must be an integer 1..32"
fi
PROP_SEED_VALUE="${PROP_SEED:-$DEFAULT_PROP_SEED}"
if ! [[ "$PROP_SEED_VALUE" =~ ^[0-9]+$ ]]; then die "PROP_SEED must be a non-negative integer"; fi
if [ -n "${PROP_RUNS:-}" ] && ! [[ "$PROP_RUNS" =~ ^[1-9][0-9]*$ ]]; then die "PROP_RUNS must be a positive integer"; fi
PREFIX="${COULI_VERIFY_PREFIX:-couli-verify}"
if ! [[ "$PREFIX" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then die "COULI_VERIFY_PREFIX must match [a-z0-9][a-z0-9-]*"; fi
# CT-06zzzzu (FU-VERIFY-CONTAINER-MEMORY, D10-1219): the memory limit of the containers that run tests,
# set at docker run (the LAN machine's docker update after the start left a gap). Same value for
# --memory-swap: no swap. Unset or empty: no limit, every docker run exactly as before.
VERIFY_MEMORY="${COULI_VERIFY_MEMORY:-}"
MEMORY_ARGS=()
if [ -n "$VERIFY_MEMORY" ]; then
  if ! [[ "$VERIFY_MEMORY" =~ ^[1-9][0-9]{0,5}[mg]$ ]]; then
    die "COULI_VERIFY_MEMORY must be <1..6 digits, no leading 0><m|g> (e.g. 9g, 512m) or empty: '$VERIFY_MEMORY'"
  fi
  MEMORY_ARGS=(--memory "$VERIFY_MEMORY" --memory-swap "$VERIFY_MEMORY")
fi

# The verify slot (header: CT-06zzzx): only the two modes that run verify:fast in the container
# (and --int-shard, a segment of pnpm verify's test:int: CT-06zzzzzzza) take it, and only for a
# real run; their settings are checked here, before anything else runs.
SLOT_NEEDED=0
if [ "$DRY_RUN" = 0 ] && { [ "$SCRIPT" = verify ] || [ "$SCRIPT" = 'verify:fast' ] || [ "$SCRIPT" = int-shard ] || [ "$SCRIPT" = fast-part ]; }; then SLOT_NEEDED=1; fi
if [ "$SLOT_NEEDED" = 1 ]; then
  SLOT_WAIT_SECS="${COULI_VERIFY_SLOT_WAIT_SECS:-1800}"
  SLOT_REPORT_SECS="${COULI_VERIFY_SLOT_REPORT_SECS:-60}"
  SLOT_ORPHAN_SECS="${COULI_VERIFY_SLOT_ORPHAN_SECS:-30}"
  SLOT_PS_TIMEOUT_SECS="${COULI_VERIFY_SLOT_PS_TIMEOUT_SECS:-10}"
  if ! [[ "$SLOT_WAIT_SECS" =~ ^[1-9][0-9]*$ ]]; then die "COULI_VERIFY_SLOT_WAIT_SECS must be a positive integer"; fi
  if ! [[ "$SLOT_REPORT_SECS" =~ ^[1-9][0-9]*$ ]]; then die "COULI_VERIFY_SLOT_REPORT_SECS must be a positive integer"; fi
  if ! [[ "$SLOT_ORPHAN_SECS" =~ ^[1-9][0-9]*$ ]]; then die "COULI_VERIFY_SLOT_ORPHAN_SECS must be a positive integer"; fi
  if ! [[ "$SLOT_PS_TIMEOUT_SECS" =~ ^[1-9][0-9]*$ ]]; then die "COULI_VERIFY_SLOT_PS_TIMEOUT_SECS must be a positive integer"; fi
fi

# Host services (see the header): checked here, used by start_host_services.
HOST_SVC=0
if [ -n "${COULI_VERIFY_HOST_SERVICES:-}" ]; then
  [ "$COULI_VERIFY_HOST_SERVICES" = 1 ] || die "COULI_VERIFY_HOST_SERVICES must be 1 (or unset)"
  HOST_SVC=1
  SVC_USER="${COULI_VERIFY_SVC_USER:-couli-svc}"
  SVC_GROUP="${COULI_VERIFY_SVC_GROUP:-couli-sock}"
  SVC_ROOT="${COULI_VERIFY_SVC_ROOT:-/var/lib/couli-ephemeral}"
  SVC_PG_BIN="${COULI_VERIFY_PG_BIN:-/usr/lib/postgresql/18/bin}"
  SVC_REDIS_BIN="${COULI_VERIFY_REDIS_BIN:-/usr/bin}"
  for v in "$SVC_USER" "$SVC_GROUP"; do
    [[ "$v" =~ ^[a-z_][a-z0-9_-]*$ ]] || die "COULI_VERIFY_SVC_USER / COULI_VERIFY_SVC_GROUP must be plain names: $v"
  done
  for v in "$SVC_ROOT" "$SVC_PG_BIN" "$SVC_REDIS_BIN"; do
    [[ "$v" =~ ^/[A-Za-z0-9._/-]*[A-Za-z0-9._-]$ ]] && [[ "$v" != *..* ]] ||
      die "host service paths must be absolute, plain, without a trailing slash: $v"
  done
  [ "$SVC_ROOT" != / ] || die "COULI_VERIFY_SVC_ROOT must not be /"
  # One lock and one run registry for the whole host (tmpfiles.d of setup-isolation.sh creates
  # both on every boot, as the tmpfs comes back empty). COULI_VERIFY_SVC_LOCK exists for the tool
  # tests only; on the test machine every lane uses the default.
  SVC_LOCK="${COULI_VERIFY_SVC_LOCK:-/run/lock/couli-host-services.lock}"
  [[ "$SVC_LOCK" =~ ^/[A-Za-z0-9._/-]*[A-Za-z0-9._-]$ ]] && [[ "$SVC_LOCK" != *..* ]] ||
    die "COULI_VERIFY_SVC_LOCK must be an absolute, plain path"
  SVC_REGISTRY="${SVC_LOCK%.lock}.runs"
  if [ -n "${COULI_VERIFY_SVC_RUN_LIMIT:-}" ] && ! [[ "$COULI_VERIFY_SVC_RUN_LIMIT" =~ ^[1-9][0-9]*$ ]]; then
    die "COULI_VERIFY_SVC_RUN_LIMIT must be a positive integer"
  fi
fi

# The red run: which rule-test files the task added (inside its trusted test_paths), against the
# base. The same list is what red-check reconciles the reports with (CR-10).
RED_FILES=''
RED_PLAN=''
RED_BROWSER=0
TG_FINDINGS=0
TG_ADD_ONLY=0
# Without --base, --red and --related take the branch point with origin/main (or main).
if { [ "$SCRIPT" = red ] || [ "$SCRIPT" = related ]; } && [ -z "$BASE_ARG" ]; then
  for candidate in origin/main main; do
    if git -C "$WT" rev-parse --verify --quiet "$candidate^{commit}" >/dev/null 2>&1; then
      BASE_ARG="$(git -C "$WT" merge-base HEAD "$candidate" 2>/dev/null || true)"
      [ -z "$BASE_ARG" ] || break
    fi
  done
fi
if [ "$SCRIPT" = red ]; then
  [ -n "$BASE_ARG" ] || die "--red needs a base (no origin/main or main in $WT): pass --base <ref>"
  RED_FILES="$(cd "$TRUSTED" && node tools/guard/red-check.ts --task "$ID" --cwd "$WT" --base "$BASE_ARG" --print-expected)" ||
    die "cannot list the task's rule-test files (trusted ledger, test_paths)"
  [ -n "$RED_FILES" ] || die "task $ID added no rule-test file inside its test_paths (against $BASE_ARG): nothing to run red"
  while IFS= read -r f; do
    [[ "$f" =~ ^[A-Za-z0-9_./@-]+$ ]] && [[ "$f" != *..* ]] || die "unexpected rule-test path: $f"
  done <<<"$RED_FILES"
  # CT-06zzzzt (FU-RED-RUNS-TEST-GUARD, D10-1235): the trusted test-guard against the same base,
  # as guard-git runs it in CI, before the plan, the run directory and any docker call. Its static
  # findings fail guard-git whatever the ledger declares: they stop the run. Add-only violations
  # (changed frozen test assets) pass CI only when the main session declares them in this task's
  # ledger (modify_existing / protected_paths) with the applicable evidence (ops/approvals.yaml
  # ids 303 and 304; no approval label any more): noted, the run goes on.
  # test-guard exits 1 on any finding and still prints its JSON; no JSON = it did not run.
  mkdir -p "$RUNS"
  tg_err="$RUNS/.test-guard-err.$ID.$$"
  tg_rc=0
  tg_out="$(cd "$TRUSTED" && node tools/guard/test-guard.ts --base "$BASE_ARG" --cwd "$WT" --json 2>"$tg_err")" || tg_rc=$?
  tg_stderr="$(head -n 5 "$tg_err" 2>/dev/null || true)"
  rm -f "$tg_err"
  tg_report=''
  if [ "$tg_rc" = 0 ] || [ "$tg_rc" = 1 ]; then
    tg_report="$(node -e '
      const doc = JSON.parse(process.argv[1]);
      if (doc === null || typeof doc !== "object" || !Array.isArray(doc.findings) || !Array.isArray(doc.add_only_violations)) {
        throw new Error("findings / add_only_violations are not arrays");
      }
      const lines = [`${doc.findings.length} ${doc.add_only_violations.length}`];
      for (const f of doc.findings) lines.push(`  ${f.file}:${f.line}: [${f.rule}] ${f.message}`);
      process.stdout.write(lines.join("\n"));
    ' "$tg_out" 2>/dev/null)" || tg_report=''
  fi
  [ -n "$tg_report" ] ||
    die "test-guard (trusted, against $BASE_ARG) did not run (exit $tg_rc, no JSON report); its stderr:
$tg_stderr"
  TG_FINDINGS="$(printf '%s\n' "$tg_report" | head -n 1 | cut -d' ' -f1)"
  TG_ADD_ONLY="$(printf '%s\n' "$tg_report" | head -n 1 | cut -d' ' -f2)"
  if [ "$TG_FINDINGS" != 0 ]; then
    die "test-guard (trusted, against $BASE_ARG): $TG_FINDINGS finding(s); CI's guard-git fails on them and no ledger declaration can let them through: fix them first, then run red again
$(printf '%s\n' "$tg_report" | sed '1d')"
  fi
  if [ "$TG_ADD_ONLY" != 0 ]; then
    log "verify-container: test-guard: $TG_ADD_ONLY add-only finding(s) (changed frozen test assets): CI lets them through only when the main session declares them truthfully in this task's ledger (modify_existing / protected_paths) and provides the applicable evidence"
  fi
  # Which trusted Vitest project runs each file (CR2-04); a file without one stops the run.
  red_list="$RUNS/.red-expected.$ID.$$"
  printf '%s\n' "$RED_FILES" >"$red_list"
  RED_PLAN="$(cd "$TRUSTED" && node tools/ops/red-plan.ts --expected "$red_list" 2>&1)" || {
    rm -f "$red_list"
    die "the red run cannot run every rule-test file: $RED_PLAN"
  }
  rm -f "$red_list"
  RED_BROWSER="$(node -e 'process.stdout.write(JSON.parse(process.argv[1]).groups.some((g) => g.browser) ? "1" : "0")' "$RED_PLAN")"
fi

# --browser: the browser projects of the trusted project table (name, dir and config), in order;
# handed to the entrypoint as BROWSER_PROJECTS ("<name>:<dir>:<config>", space-separated).
BROWSER_PROJECTS=''
if [ "$SCRIPT" = browser ]; then
  browser_projects="$(node -e '
    const doc = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    const found = (doc.projects ?? []).filter((p) => p.browser === true);
    if (found.length === 0) throw new Error("expected at least one browser project, found none");
    for (const p of found) console.log(`${p.name} ${p.dir} ${p.config}`);
  ' "$IMG_DIR/red-projects.json" 2>&1)" || die "no browser project in $IMG_DIR/red-projects.json: $browser_projects"
  while read -r b_name b_dir b_config; do
    for p in "$b_name" "$b_dir" "$b_config"; do
      [[ "$p" =~ ^[A-Za-z0-9_./@-]+$ ]] && [[ "$p" != *..* ]] || die "unexpected browser project entry: $p"
    done
    BROWSER_PROJECTS="${BROWSER_PROJECTS:+$BROWSER_PROJECTS }$b_name:$b_dir:$b_config"
  done <<<"$browser_projects"
fi

tree_of_worktree() { # prints the git tree of the work tree (uncommitted changes included)
  local idx="$1" t
  if [ -n "$head" ]; then GIT_INDEX_FILE="$idx" git -C "$WT" read-tree HEAD; fi
  GIT_INDEX_FILE="$idx" git -C "$WT" add -A . >/dev/null
  t="$(GIT_INDEX_FILE="$idx" git -C "$WT" write-tree)"
  rm -f "$idx" "$idx.lock"
  [[ "$t" =~ ^[0-9a-f]{40,64}$ ]] || die "cannot compute the tree of $WT"
  printf '%s' "$t"
}

RUN="$RUNS/$ID"
top="$(git -C "$WT" rev-parse --show-toplevel 2>/dev/null || true)"
IS_TOP=0
if [ -n "$top" ] && [ "$(cd "$top" && pwd -P)" = "$WT" ]; then IS_TOP=1; fi
head=''
if [ "$IS_TOP" = 1 ]; then head="$(git -C "$WT" rev-parse --verify -q 'HEAD^{commit}' 2>/dev/null || true)"; fi
# CT-06zzzzzz (D10-2341): the arguments of the early evidence shape check of --red (after
# red-check), set by shape_args_for once the snapshot tree is known. --spec is the commit of the
# tree red-check runs on: HEAD when the snapshot tree is HEAD's, otherwise (rule tests not yet
# committed; money-codex r1 S1) a commit object of the snapshot tree on top of HEAD made with
# git commit-tree: no ref moves, the work tree and index are untouched; its dates are HEAD's, so
# --dry-run and the run name the same commit. Empty: not checked (no HEAD, or commit-tree failed).
SHAPE_ARGS=()
SHAPE_SPEC=''
shape_args_for() { # $1: the snapshot tree of this run
  local htree spec when
  SHAPE_ARGS=()
  SHAPE_SPEC=''
  [ "$SCRIPT" = red ] && [ -n "$head" ] || return 0
  spec="$head"
  htree="$(git -C "$WT" rev-parse --verify -q 'HEAD^{tree}' 2>/dev/null || true)"
  if [ "$1" != "$htree" ]; then
    when="$(git -C "$WT" log -1 --format='%ct' "$head" 2>/dev/null || true)"
    spec="$(printf 'verify-container --red snapshot of %s (uncommitted changes)\n' "$ID" |
      GIT_AUTHOR_NAME=verify-container GIT_AUTHOR_EMAIL=verify-container@localhost \
        GIT_COMMITTER_NAME=verify-container GIT_COMMITTER_EMAIL=verify-container@localhost \
        GIT_AUTHOR_DATE="@${when:-0} +0000" GIT_COMMITTER_DATE="@${when:-0} +0000" \
        git -C "$WT" commit-tree "$1" -p "$head" 2>/dev/null || true)"
    [[ "$spec" =~ ^[0-9a-f]{40,64}$ ]] || return 0
    SHAPE_SPEC="$spec"
  fi
  SHAPE_ARGS=(--early --pr "$WT" --task "$ID" --base "$BASE_ARG" --spec "$spec" --json)
}

# --related (CT-06zzzzv): the source files of the tree that will run — the snapshot tree of the
# work tree (tree_of_worktree: uncommitted and untracked files included; result.json records the
# same tree) against the branch point with the base (trusted tools/ops/related-sources.ts,
# read-only git), checked as the red files are; beside them what vitest related cannot see
# (data_sources, removed_or_renamed, force_all: recorded in related.json only; round 2 ④ ⑥).
RELATED_SOURCES=''
RELATED_CLASSES='{"data_sources":[],"removed_or_renamed":[],"force_all":false}'
RELATED_TREE=''
RELATED_FORK='' # --related: the merge base the diff starts at (related-sources.ts fork_point; ⑦)
RUN_NOTE='' # --related: the counts for the closing line (finish)
if [ "$SCRIPT" = related ]; then
  [ -n "$BASE_ARG" ] || die "--related needs a base (no origin/main or main in $WT): pass --base <ref>"
  [ "$IS_TOP" = 1 ] && [ -n "$head" ] || die "--related needs a worktree that is the top of its own git work tree, with a commit: $WT"
  mkdir -p "$RUNS"
  RELATED_TREE="$(tree_of_worktree "$RUNS/.related-index.$ID.$$")"
  related_doc="$(cd "$TRUSTED" && node tools/ops/related-sources.ts --base "$BASE_ARG" --tree "$RELATED_TREE" --cwd "$WT" --json)" ||
    die "cannot list the source files changed against $BASE_ARG (tools/ops/related-sources.ts)"
  RELATED_SOURCES="$(node -e '
    const doc = JSON.parse(process.argv[1]);
    if (!Array.isArray(doc.sources) || !doc.sources.every((s) => typeof s === "string")) throw new Error("sources");
    process.stdout.write(doc.sources.join("\n"));
  ' "$related_doc")" || die "related-sources.ts printed no source list"
  RELATED_CLASSES="$(node -e '
    const doc = JSON.parse(process.argv[1]);
    const list = (v) => Array.isArray(v) && v.every((s) => typeof s === "string");
    if (!list(doc.data_sources) || !list(doc.removed_or_renamed) || typeof doc.force_all !== "boolean") throw new Error("classes");
    const { data_sources, removed_or_renamed, force_all } = doc;
    process.stdout.write(JSON.stringify({ data_sources, removed_or_renamed, force_all }));
  ' "$related_doc")" || die "related-sources.ts printed no data_sources / removed_or_renamed / force_all"
  RELATED_FORK="$(node -e '
    const doc = JSON.parse(process.argv[1]);
    if (typeof doc.fork_point !== "string" || !/^[0-9a-f]{40,64}$/.test(doc.fork_point)) throw new Error("fork_point");
    process.stdout.write(doc.fork_point);
  ' "$related_doc")" || die "related-sources.ts printed no fork_point"
  if [ -n "$RELATED_SOURCES" ]; then
    while IFS= read -r f; do
      [[ "$f" =~ ^[A-Za-z0-9_./@-]+$ ]] && [[ "$f" != *..* ]] || die "unexpected source path: $f"
    done <<<"$RELATED_SOURCES"
  fi
fi

# --tests (CT-06zzzzz): the test files of the snapshot tree under the given paths, and the plan of
# the trusted red-plan.ts with verify-image/tests-projects.json. Before the run directory and any
# docker call: a path not in the tree, one without test files, a file no project takes or a browser
# group stops the run (exit 2). The list and the plan travel in files only (round 2, S2: a plan of a
# few thousand files is larger than one argument or environment string may be — Linux,
# MAX_ARG_STRLEN 128 KiB): TESTS_FILES_TMP and TESTS_PLAN_TMP until the run directory exists (then
# files.txt and plan.json there), removed however the script ends before that.
TESTS_TREE=''
TESTS_FILES_TMP=''
TESTS_PLAN_TMP=''
if [ "$SCRIPT" = tests ]; then
  [ "$IS_TOP" = 1 ] && [ -n "$head" ] || die "--tests needs a worktree that is the top of its own git work tree, with a commit: $WT"
  mkdir -p "$RUNS"
  TESTS_FILES_TMP="$RUNS/.tests-files.$ID.$$"
  TESTS_PLAN_TMP="$RUNS/.tests-plan.$ID.$$"
  tests_err="$RUNS/.tests-plan-err.$ID.$$"
  trap 'rm -f "$TESTS_FILES_TMP" "$TESTS_PLAN_TMP" "$tests_err"' EXIT
  TESTS_TREE="$(tree_of_worktree "$RUNS/.tests-index.$ID.$$")"
  # An array: each name is appended, the names before it are not copied again.
  tests_found=()
  for p in ${TESTS_PATHS[@]+"${TESTS_PATHS[@]}"}; do
    # -z: names as they are (not C-quoted), so that an unusual test file name stops the run instead
    # of being left out.
    in_tree=0
    has_tests=0
    while IFS= read -r -d '' f; do
      in_tree=1
      case "$f" in *.test.ts | *.test.tsx) ;; *) continue ;; esac
      tests_path_ok "$f" || die "--tests: unexpected test file name under $p in the snapshot tree: $(printf '%q' "$f")"
      has_tests=1
      tests_found+=("$f")
    done < <(git -C "$WT" ls-tree -r -z --name-only "$TESTS_TREE" -- "$p")
    [ "$in_tree" = 1 ] || die "--tests: $p is not in the snapshot tree of $WT (tree $TESTS_TREE; git-ignored paths never are)"
    [ "$has_tests" = 1 ] || die "--tests: $p holds no *.test.ts / *.test.tsx file"
  done
  # printf is a shell builtin: the whole list reaches sort on its standard input, not as arguments.
  # Never empty here: every path (at least one) added a file or stopped the run.
  printf '%s\n' "${tests_found[@]}" | LC_ALL=C sort -u >"$TESTS_FILES_TMP"
  tests_found=()
  tests_rc=0
  (cd "$TRUSTED" && node tools/ops/red-plan.ts --expected "$TESTS_FILES_TMP" \
    --projects "$TRUSTED/tools/ops/verify-image/tests-projects.json") >"$TESTS_PLAN_TMP" 2>"$tests_err" || tests_rc=$?
  [ "$tests_rc" = 0 ] ||
    die "--tests cannot run every test file (red-plan.ts exit $tests_rc): $(cat "$TESTS_PLAN_TMP" "$tests_err" 2>/dev/null)"
  tests_browser="$(node -e '
    const fs = require("node:fs");
    const groups = JSON.parse(fs.readFileSync(process.argv[1], "utf8")).groups;
    process.stdout.write(groups.filter((g) => g.browser).map((g) => g.name).join(" "));
  ' "$TESTS_PLAN_TMP")" || die "--tests: red-plan.ts printed no plan"
  [ -z "$tests_browser" ] ||
    die "--tests does not run browser tests (project $tests_browser): browser tests run with --browser"
fi

if [ "$DRY_RUN" = 1 ]; then
  mkdir -p "$RUNS"
  dry_tree='null'
  if [ -n "$RELATED_TREE" ]; then
    dry_tree="\"$RELATED_TREE\""
  elif [ -n "$TESTS_TREE" ]; then
    dry_tree="\"$TESTS_TREE\""
  elif [ "$IS_TOP" = 1 ]; then
    dt="$(tree_of_worktree "$RUNS/.dry-index.$ID.$$")"
    dry_tree="\"$dt\""
    shape_args_for "$dt"
  fi
  INT_SHARD_SEGMENT="$INT_SHARD" INT_SHARD_COMMAND="$INT_SHARD_CMD" FAST_PART_NAME="$FAST_PART" FAST_STEP_LINES="$STEP_LINES" node -e '
    const [script, commit, tree, files, plan, tgFindings, tgAddOnly, memory, base, sources, testsFiles, testsPlan] = process.argv.slice(1);
    const out = { script, commit: commit === "" ? null : commit, tree: JSON.parse(tree), memory: memory === "" ? null : memory };
    if (script === "red") {
      out.red_files = files.split("\n").filter((l) => l !== "");
      out.red_plan = JSON.parse(plan).groups;
      out.test_guard = { findings: Number(tgFindings), add_only_violations: Number(tgAddOnly) };
      // CT-06zzzzzz: the arguments of the evidence shape check (null: no commit to check).
      const shape = process.argv.slice(13);
      out.evidence_shape = shape.length === 0 ? null : shape;
    }
    if (script === "related") {
      out.base = base;
      out.sources = sources.split("\n").filter((l) => l !== "");
    }
    if (script === "tests") {
      // The list and the plan from their files (never as an argument: round 2, S2).
      const fs = require("node:fs");
      out.files = fs.readFileSync(testsFiles, "utf8").split("\n").filter((l) => l !== "");
      out.plan = JSON.parse(fs.readFileSync(testsPlan, "utf8")).groups;
    }
    if (script === "int-shard") {
      // CT-06zzzzzzza: the segment and the trusted CI command it runs (passed in the environment).
      out.int_shard = { segment: process.env.INT_SHARD_SEGMENT, command: process.env.INT_SHARD_COMMAND };
    }
    // CT-06zzzzzzzb: the trusted verify:fast steps (shown only), and the part with its commands.
    const stepLines = (process.env.FAST_STEP_LINES ?? "").split("\n").filter((l) => l !== "");
    if (script === "verify:fast") out.steps = stepLines;
    if (script === "fast-part") out.fast_part = { part: process.env.FAST_PART_NAME, commands: stepLines };
    process.stdout.write(JSON.stringify(out) + "\n");
  ' "$SCRIPT" "$head" "$dry_tree" "$RED_FILES" "$RED_PLAN" "$TG_FINDINGS" "$TG_ADD_ONLY" "$VERIFY_MEMORY" "$BASE_ARG" "$RELATED_SOURCES" "$TESTS_FILES_TMP" "$TESTS_PLAN_TMP" \
    ${SHAPE_ARGS[@]+"${SHAPE_ARGS[@]}"}
  exit 0
fi

# --- the verify slot (CT-06zzzx, FU-COLIMA-VERIFY-SLOT, D10-950) -------------------------------
# One verify:fast at a time on the machine: --fast and the default pnpm verify take the slot here,
# before the run directory, the snapshot and the first docker call, and hold it until the script
# ends. The slot is the directory <slot dir>/slot.lock (mkdir is atomic) with the file `owner`
# (key=value lines: pid, task, mode, started_at, token). A holder whose pid is alive is never
# moved; one whose pid is gone is stale and is removed only under the takeover gate
# <slot dir>/slot.lock.takeover (mkdir, exclusive), and only while its token is still the one
# found stale. Release, too, happens under the gate and only while the token is still this run's.
# CT-06zzzzb (FU-COLIMA-VERIFY-SLOT-REST, the two S2 of #2751):
#   - the verify container of a run carries the label couli.slot-token=<its token>. A holder killed
#     with SIGKILL runs no trap and its container keeps running: before a dead holder's lock is
#     removed, `docker ps` (under the gate) lists the running containers with that token; one
#     listed, or a failing docker ps, means "not stale" and the run keeps waiting (re-checking at
#     most every SLOT_PS_EVERY seconds); the docker ps runs at most SLOT_PS_TIMEOUT_SECS (see
#     slot_bounded), a hung one is killed and counts as failed, so it never holds the gate longer;
#   - a lock without an owner file whose directory mtime is older than SLOT_ORPHAN_SECS is an
#     orphan (interrupted between its mkdir and its owner file): removed under the gate, after
#     checking that it still has no owner file and is still the same directory (inode and mtime);
#   - a takeover gate whose owner pid is gone, or one without an owner file older than
#     SLOT_ORPHAN_SECS, is stale: it is renamed to a name of this run's own, and removed only when
#     the renamed directory is the one found stale (same inode, mtime and owner text); otherwise
#     it is put back (see slot_gate_reap; tools/ops/README.md for the window left).
# CT-06zzzzy (D10-1365):
#   - after the mkdir the owner is written to owner.tmp.<pid> and put in place with ln (a hard
#     link: it fails when an owner exists, so it never replaces another run's, as mv would), the
#     temporary file is removed and the owner read back: its token must be this run's. Otherwise
#     (the temporary file or the ln failed, or another owner is there) this run did not get the
#     slot: it holds nothing (its release leaves the lock alone), says so and waits again;
#   - slot_check, before the services and the verify container of a run holding the slot: the
#     owner token is still this run's, or the run exits 2 without starting them.
SLOT_PS_EVERY=5 # seconds between two docker ps checks of the same stale holder
SLOT_STATE=0 # 0 nothing held, 1 slot.lock created (owner not in place / not read back yet), 2 owner read back as this run's
SLOT_GATE_HELD=0
SLOT_DIR=''
SLOT_LOCK=''
SLOT_GATE=''
SLOT_TOKEN=''
slot_owner() { # prints the owner file of $1 (a lock or gate directory), nothing when it is gone
  cat "$1/owner" 2>/dev/null || true
}
slot_field() { # <owner text> <key>: the value, or nothing
  local line
  while IFS= read -r line; do
    case "$line" in "$2="*)
      printf '%s' "${line#*=}"
      return 0
      ;;
    esac
  done <<<"$1"
  return 0
}
slot_who() { # <owner text> [<its directory>, default the lock]: the holder, for the log
  local pid task
  pid="$(slot_field "$1" pid)"
  task="$(slot_field "$1" task)"
  if [ -z "$pid" ] && [ -z "$task" ]; then
    printf 'an unknown holder (no owner file in %s)' "${2:-$SLOT_LOCK}"
    return 0
  fi
  printf 'task %s (pid %s, %s, since %s)' "${task:-?}" "${pid:-?}" "$(slot_field "$1" mode)" "$(slot_field "$1" started_at)"
}
slot_pid_gone() { # <pid>: true only when that process certainly no longer exists
  [[ "$1" =~ ^[1-9][0-9]*$ ]] || return 1 # no pid (yet): treated as alive
  kill -0 "$1" 2>/dev/null && return 1
  # kill -0 also fails for a live process of another user (EPERM): ps still lists that one.
  ps -p "$1" >/dev/null 2>&1 && return 1
  return 0
}
slot_dir_id() { # <directory>: "<inode>:<mtime in epoch seconds>" of the directory itself; fails when gone
  local id
  id="$(stat -c '%i:%Y' "$1" 2>/dev/null)" || id="$(stat -f '%i:%m' "$1" 2>/dev/null)" || return 1
  [[ "$id" =~ ^[0-9]+:[0-9]+$ ]] || return 1
  printf '%s' "$id"
}
slot_age() { # <id from slot_dir_id>: seconds since that mtime
  printf '%s' "$(($(date +%s) - ${1#*:}))"
}
# <secs> <command...>: runs the command for at most <secs> seconds (macOS has no timeout(1)). The
# command runs as a child in its own process group; past the limit that group is killed (SIGKILL:
# the docker CLI, a Go program, ignores SIGALRM, so alarm before exec would not stop it) and the
# exit code is 124. An INT / TERM / HUP of this helper kills the group too, so nothing is left.
SLOT_TIMED_OUT=124
slot_bounded() {
  perl -e '
    use strict;
    use warnings;
    my $secs = shift @ARGV;
    my $pid = fork();
    defined $pid or exit 126;
    if ($pid == 0) {
      setpgrp(0, 0);
      exec { $ARGV[0] } @ARGV or exit 127;
    }
    my $timed = 0;
    my $cut = sub { kill "KILL", -$pid; kill "KILL", $pid; };
    for my $sig (qw(INT TERM HUP)) {
      $SIG{$sig} = sub { $cut->(); waitpid($pid, 0); exit 128 + ($sig eq "INT" ? 2 : $sig eq "TERM" ? 15 : 1); };
    }
    $SIG{ALRM} = sub { $timed = 1; $cut->(); };
    alarm $secs;
    my $got;
    do { $got = waitpid($pid, 0); } while ($got == -1 && $!{EINTR});
    alarm 0;
    exit 124 if $timed;
    exit(($? & 127) ? 128 + ($? & 127) : $? >> 8);
  ' "$@"
}
slot_containers() { # <token>: "none", "running" (docker ps lists one), "timed out after <n>s" or "failed (exit <n>)"
  local out rc=0
  out="$(slot_bounded "$SLOT_PS_TIMEOUT_SECS" docker ps -q --filter "label=couli.slot-token=$1" 2>/dev/null)" || rc=$?
  if [ "$rc" = "$SLOT_TIMED_OUT" ]; then
    printf 'timed out after %ss (COULI_VERIFY_SLOT_PS_TIMEOUT_SECS)' "$SLOT_PS_TIMEOUT_SECS"
  elif [ "$rc" != 0 ]; then
    printf 'failed (exit %s)' "$rc"
  elif [ -n "$(printf '%s' "$out" | tr -d '[:space:]')" ]; then
    printf running
  else
    printf none
  fi
}
slot_owner_text() {
  printf 'pid=%s\ntask=%s\nmode=%s\nstarted_at=%s\ntoken=%s\n' "$$" "$ID" "$SCRIPT" "$(now_utc)" "$SLOT_TOKEN"
}
slot_gate_take() { # mkdir the takeover gate (exclusive); true when this run now holds it
  mkdir "$SLOT_GATE" 2>/dev/null || return 1
  # Written aside and renamed, as the lock's: a reader sees no owner file or the whole of it.
  if slot_owner_text >"$SLOT_GATE/owner.tmp.$$" 2>/dev/null && mv "$SLOT_GATE/owner.tmp.$$" "$SLOT_GATE/owner" 2>/dev/null; then
    SLOT_GATE_HELD=1
    return 0
  fi
  rm -rf "$SLOT_GATE" 2>/dev/null || true
  return 1
}
slot_gate_drop() { # removes the gate, only when this run made it and it still carries this run's token
  [ "$SLOT_GATE_HELD" = 1 ] || return 0
  SLOT_GATE_HELD=0
  if [ "$(slot_field "$(slot_owner "$SLOT_GATE")" token)" = "$SLOT_TOKEN" ]; then
    rm -rf "$SLOT_GATE" 2>/dev/null || true
  elif [ -d "$SLOT_GATE" ]; then
    log "verify-container: the takeover gate $SLOT_GATE is no longer this run's (now $(slot_who "$(slot_owner "$SLOT_GATE")" "$SLOT_GATE")): left to its holder"
  fi
}
# Called after mkdir of the gate failed. A gate whose owner pid is gone, or one without an owner
# file older than SLOT_ORPHAN_SECS, is stale: it is renamed to a name only this call uses (rename
# is atomic, so exactly one directory moves) and removed only when the moved directory is the one
# found stale (same inode and mtime, same owner text). Anything else moved meanwhile (a gate made
# after the stale one went) is put back when the gate name is free. True when a stale gate was
# removed (the caller tries again at once).
slot_gate_reap() {
  local id id2 gowner gpid age why reap
  id="$(slot_dir_id "$SLOT_GATE")" || return 1
  gowner="$(slot_owner "$SLOT_GATE")"
  id2="$(slot_dir_id "$SLOT_GATE")" || return 1
  [ "$id" = "$id2" ] || return 1 # changed while read: judged on the next round
  if [ -n "$gowner" ]; then
    gpid="$(slot_field "$gowner" pid)"
    slot_pid_gone "$gpid" || return 1
    why="stale takeover gate $SLOT_GATE of $(slot_who "$gowner" "$SLOT_GATE"): pid $gpid no longer exists"
  else
    age="$(slot_age "$id")"
    [ "$age" -ge "$SLOT_ORPHAN_SECS" ] || return 1
    why="orphan takeover gate $SLOT_GATE: no owner file for ${age}s (COULI_VERIFY_SLOT_ORPHAN_SECS=$SLOT_ORPHAN_SECS)"
  fi
  reap="$SLOT_GATE.reap.$$.${RANDOM}${RANDOM}${RANDOM}"
  [ ! -e "$reap" ] || return 1
  mv "$SLOT_GATE" "$reap" 2>/dev/null || return 1 # gone meanwhile: nothing moved
  if [ "$(slot_dir_id "$reap")" = "$id" ] && [ "$(slot_owner "$reap")" = "$gowner" ]; then
    rm -rf "$reap" 2>/dev/null || true
    log "verify-container: removed the $why"
    return 0
  fi
  if [ ! -e "$SLOT_GATE" ] && mv "$reap" "$SLOT_GATE" 2>/dev/null; then
    log "verify-container: the takeover gate changed while it was found stale ($why); the new one is put back"
  else
    log "verify-container: the takeover gate changed while it was found stale ($why); the new one could not be put back and is left at $reap (see tools/ops/README.md)"
  fi
  return 1
}
# Never fails (it runs from the EXIT trap): the exit code stays the run's.
slot_release() {
  if [ "$SLOT_STATE" = 0 ]; then
    slot_gate_drop
    return 0
  fi
  local tries=0 owner tok
  until slot_gate_take; do
    slot_gate_reap && continue
    tries=$((tries + 1))
    if [ "$tries" -ge 50 ]; then
      log "verify-container: the verify slot $SLOT_LOCK is left as it is: the takeover gate $SLOT_GATE stayed held for 5 s by $(slot_who "$(slot_owner "$SLOT_GATE")" "$SLOT_GATE"); it counts as stale once this process has ended"
      SLOT_STATE=0
      return 0
    fi
    sleep 0.1
  done
  # Interrupted while taking the slot: this run's temporary owner file, wherever it is now.
  if [ "$SLOT_STATE" = 1 ]; then rm -f "$SLOT_LOCK/owner.tmp.$$" 2>/dev/null || true; fi
  owner="$(slot_owner "$SLOT_LOCK")"
  tok="$(slot_field "$owner" token)"
  if [ -n "$tok" ] && [ "$tok" = "$SLOT_TOKEN" ]; then
    rm -rf "$SLOT_LOCK" 2>/dev/null || log "verify-container: cannot remove the verify slot $SLOT_LOCK"
  elif [ "$SLOT_STATE" = 1 ] && [ -d "$SLOT_LOCK" ] && [ -z "$owner" ]; then
    # Interrupted between the mkdir and the ln of the owner file: the directory is still this run's.
    rm -rf "$SLOT_LOCK" 2>/dev/null || true
  elif [ -d "$SLOT_LOCK" ]; then
    log "verify-container: the verify slot is no longer this run's (now $(slot_who "$owner")): left to its holder"
  fi
  SLOT_STATE=0
  slot_gate_drop
  return 0
}
slot_acquire() {
  SLOT_DIR="${COULI_VERIFY_SLOT_DIR:-$RUNS/verify-slot}"
  mkdir -p "$SLOT_DIR" || die "cannot create the verify slot directory $SLOT_DIR"
  SLOT_DIR="$(cd "$SLOT_DIR" && pwd -P)"
  SLOT_LOCK="$SLOT_DIR/slot.lock"
  SLOT_GATE="$SLOT_LOCK.takeover"
  SLOT_TOKEN="$(od -An -N16 -tx1 /dev/urandom 2>/dev/null | tr -d ' \n' || true)"
  if ! [[ "$SLOT_TOKEN" =~ ^[0-9a-f]{32}$ ]]; then SLOT_TOKEN="$(date +%s)$$${RANDOM}${RANDOM}${RANDOM}"; fi
  # From here on every ending (exit, failure, INT / TERM / HUP) releases what this run holds;
  # the run's own traps below keep calling slot_release.
  trap slot_release EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  trap 'exit 129' HUP
  local began="$SECONDS" waited=0 next=0 owner pid tok id age seen said_gate='' said_ps=''
  local ps_tok='' ps_at=0 ps_note=''
  while :; do
    if mkdir "$SLOT_LOCK" 2>/dev/null; then
      SLOT_STATE=1
      # Written aside and linked into place: a reader never sees half an owner file, and ln (no
      # -f) fails when an owner is already there, so another run's owner is never replaced (the
      # directory may have been removed as an orphan and taken by another run meanwhile).
      if slot_owner_text >"$SLOT_LOCK/owner.tmp.$$" 2>/dev/null; then
        ln "$SLOT_LOCK/owner.tmp.$$" "$SLOT_LOCK/owner" 2>/dev/null || true
      fi
      rm -f "$SLOT_LOCK/owner.tmp.$$" 2>/dev/null || true
      # Read back: only an owner carrying this run's token makes the slot this run's.
      owner="$(slot_owner "$SLOT_LOCK")"
      if [ "$(slot_field "$owner" token)" = "$SLOT_TOKEN" ]; then
        SLOT_STATE=2
        if [ "$waited" -gt 0 ]; then log "verify-container: took the verify slot after ${waited}s"; fi
        return 0
      fi
      # Not this run's: it holds nothing (the release leaves this lock alone) and waits again,
      # still bounded from the start of the wait.
      SLOT_STATE=0
      log "verify-container: lost the verify slot while taking it (now $(slot_who "$owner")): waiting again"
    fi
    owner="$(slot_owner "$SLOT_LOCK")"
    pid="$(slot_field "$owner" pid)"
    if [ -n "$owner" ] && slot_pid_gone "$pid"; then
      tok="$(slot_field "$owner" token)"
      if [ -z "$tok" ]; then
        if [ -z "$said_gate" ]; then
          said_gate=1
          log "verify-container: stale verify slot of $(slot_who "$owner") without a token: it is not taken over (see tools/ops/README.md); waiting"
        fi
      elif [ -n "$ps_tok" ] && [ "$tok" = "$ps_tok" ] && [ $((SECONDS - ps_at)) -lt "$SLOT_PS_EVERY" ]; then
        : # its container was found running (or docker ps failed) moments ago: checked again later
      elif slot_gate_take; then
        # Under the gate: only the lock that was found stale goes, never one taken meanwhile, and
        # only once no container of its run is running.
        if [ "$(slot_field "$(slot_owner "$SLOT_LOCK")" token)" = "$tok" ]; then
          seen="$(slot_containers "$tok")"
          if [ "$seen" = none ]; then
            log "verify-container: taking over the stale verify slot of $(slot_who "$owner"): pid $pid no longer exists and no container labelled couli.slot-token=$tok is running"
            rm -rf "$SLOT_LOCK" 2>/dev/null || true
            ps_tok=''
            ps_note=''
          else
            ps_tok="$tok"
            ps_at="$SECONDS"
            if [ "$seen" = running ]; then
              ps_note="pid $pid no longer exists but its verify container (label couli.slot-token=$tok) is still running"
            else
              ps_note="pid $pid no longer exists but docker ps for its container (label couli.slot-token=$tok) $seen"
            fi
            if [ "$said_ps" != "$tok:$seen" ]; then
              said_ps="$tok:$seen"
              log "verify-container: the verify slot of $(slot_who "$owner") is not stale: $ps_note; waiting"
            fi
          fi
        fi
        slot_gate_drop
        [ -d "$SLOT_LOCK" ] || continue
      elif slot_gate_reap; then
        continue
      elif [ -z "$said_gate" ]; then
        said_gate=1
        log "verify-container: stale verify slot of $(slot_who "$owner"): the takeover gate $SLOT_GATE is held by $(slot_who "$(slot_owner "$SLOT_GATE")" "$SLOT_GATE"); waiting"
      fi
    elif [ -z "$owner" ] && id="$(slot_dir_id "$SLOT_LOCK")" && age="$(slot_age "$id")" && [ "$age" -ge "$SLOT_ORPHAN_SECS" ]; then
      # No owner file for longer than the limit: interrupted between its mkdir and its owner file.
      if slot_gate_take; then
        # Under the gate: still without an owner file and still the same directory.
        if [ -z "$(slot_owner "$SLOT_LOCK")" ] && [ "$(slot_dir_id "$SLOT_LOCK")" = "$id" ]; then
          log "verify-container: removing the orphan verify slot $SLOT_LOCK: no owner file for ${age}s (COULI_VERIFY_SLOT_ORPHAN_SECS=$SLOT_ORPHAN_SECS)"
          rm -rf "$SLOT_LOCK" 2>/dev/null || true
        fi
        slot_gate_drop
        [ -d "$SLOT_LOCK" ] || continue
      elif slot_gate_reap; then
        continue
      elif [ -z "$said_gate" ]; then
        said_gate=1
        log "verify-container: the verify slot $SLOT_LOCK has had no owner file for ${age}s: the takeover gate $SLOT_GATE is held by $(slot_who "$(slot_owner "$SLOT_GATE")" "$SLOT_GATE"); waiting"
      fi
    fi
    waited=$((SECONDS - began))
    if [ "$waited" -ge "$SLOT_WAIT_SECS" ]; then
      owner="$(slot_owner "$SLOT_LOCK")"
      if [ -d "$SLOT_GATE" ]; then
        die "gave up waiting for the verify slot after ${waited}s (COULI_VERIFY_SLOT_WAIT_SECS=$SLOT_WAIT_SECS): $SLOT_LOCK is held by $(slot_who "$owner"); the takeover gate $SLOT_GATE is held by $(slot_who "$(slot_owner "$SLOT_GATE")" "$SLOT_GATE")"
      fi
      if [ -n "$ps_note" ] && [ "$(slot_field "$owner" token)" = "$ps_tok" ]; then
        die "gave up waiting for the verify slot after ${waited}s (COULI_VERIFY_SLOT_WAIT_SECS=$SLOT_WAIT_SECS): $SLOT_LOCK is held by $(slot_who "$owner"); $ps_note"
      fi
      die "gave up waiting for the verify slot after ${waited}s (COULI_VERIFY_SLOT_WAIT_SECS=$SLOT_WAIT_SECS): $SLOT_LOCK is held by $(slot_who "$owner")"
    fi
    # A lock whose owner file is not written yet is reported only once that lasts.
    if [ "$waited" -ge "$next" ] && { [ -n "$owner" ] || [ "$waited" -ge 2 ]; }; then
      log "verify-container: waiting for the verify slot held by $(slot_who "$owner"): ${waited}s of ${SLOT_WAIT_SECS}s"
      next=$((waited + SLOT_REPORT_SECS))
    fi
    sleep 0.2
  done
}
# CT-06zzzzy: <what is about to start, for the log>. Only for a run that takes the slot (--fast
# and the default pnpm verify; a no-op otherwise): right before its services and its verify
# container start, the owner token must still be this run's. When it is not (another owner, no
# owner file, no lock), the run stops with exit 2 before starting them: no result.json, and the
# release on exit leaves the other holder's lock alone (it checks the token).
slot_check() {
  [ "$SLOT_NEEDED" = 1 ] || return 0
  local owner
  owner="$(slot_owner "$SLOT_LOCK")"
  if [ "$SLOT_STATE" != 2 ] || [ "$(slot_field "$owner" token)" != "$SLOT_TOKEN" ]; then
    die "the verify slot is no longer this run's (now $(slot_who "$owner")): not starting $1"
  fi
}
if [ "$SLOT_NEEDED" = 1 ]; then slot_acquire; fi

# Next free run number; mkdir makes the choice atomic.
case "$SCRIPT" in
  verify) VBASE="$RUN/verify" ;;
  verify:fast) VBASE="$RUN/verify-fast" ;;
  red) VBASE="$RUN/red" ;;
  related) VBASE="$RUN/related" ;;
  browser) VBASE="$RUN/browser" ;;
  tests) VBASE="$RUN/tests" ;;
  int-shard) VBASE="$RUN/int-shard" ;;
  fast-part) VBASE="$RUN/fast-part" ;;
esac
mkdir -p "$VBASE"
N=1
while ! mkdir "$VBASE/$N" 2>/dev/null; do
  N=$((N + 1))
  [ "$N" -le 9999 ] || die "cannot create a run directory under $VBASE"
done
VDIR="$VBASE/$N"
LOG="$VDIR/log.txt"
RESULT="$VDIR/result.json"
: >"$LOG"
# --tests: the expanded list and the plan become files.txt and plan.json of the run.
if [ "$SCRIPT" = tests ]; then
  mv -f "$TESTS_FILES_TMP" "$VDIR/files.txt" || die "cannot write $VDIR/files.txt"
  mv -f "$TESTS_PLAN_TMP" "$VDIR/plan.json" || die "cannot write $VDIR/plan.json"
  rm -f "$tests_err"
fi

# What exactly is being verified. The worktree is exported ONCE into an immutable snapshot
# (SRC); the tree hash is computed from that snapshot and the snapshot — never the live
# worktree — is what the container (or the host run) sees. A worktree changed while the image
# is built or the store is filled therefore cannot make result.json describe one tree and the
# exit code another. git-ignored paths (node_modules, dist, .env*, *.key, coverage, reports …)
# are not part of a git tree and so never reach the verified copy.
# Only a worktree that is the top of its own git work tree gets commit and tree; a plain
# directory (or one nested in another repository) gets null and is copied with the same
# exclusions the image uses.
COMMIT='null'
TREE='null'
SRC="$VDIR/src"
mkdir -p "$SRC"
# The snapshot is removed however the script ends (container mode replaces this trap with
# cleanup(), which removes it as well); the verify slot, if this run holds it, is released.
trap 'rm -rf "$SRC"; slot_release' EXIT
if [ "$IS_TOP" = 1 ]; then
  [ -z "$head" ] || COMMIT="\"$head\""
  # A throwaway index: the real index (the orchestrator's staging area) is not touched.
  tree="$(tree_of_worktree "$VDIR/index.tmp")"
  # --related: the sources were listed against RELATED_TREE; the snapshot must be that tree.
  if [ "$SCRIPT" = related ] && [ "$tree" != "$RELATED_TREE" ]; then
    die "the worktree changed after its source files were listed (tree $RELATED_TREE, now $tree): run --related again"
  fi
  # --tests: the files were expanded and planned in TESTS_TREE; the snapshot must be that tree.
  if [ "$SCRIPT" = tests ] && [ "$tree" != "$TESTS_TREE" ]; then
    die "the worktree changed after its test files were listed (tree $TESTS_TREE, now $tree): run --tests again"
  fi
  TREE="\"$tree\""
  shape_args_for "$tree"
  # Export exactly that tree object (deterministic: the archive is built from the object
  # database, not from the live files; .gitattributes sets no export-ignore).
  git -C "$WT" archive --format=tar "$tree" | tar -C "$SRC" -xf - ||
    die "cannot export tree $tree of $WT"
else
  tar -C "$WT" \
    --exclude=node_modules --exclude=.git --exclude=dist --exclude=.turbo --exclude=.tmp \
    --exclude=coverage --exclude=reports --exclude='*.tsbuildinfo' --exclude='.env' \
    --exclude='.env.*' --exclude='*.key' --exclude='*.pem' --exclude='*.p12' --exclude='*.pfx' \
    --exclude='*.jks' --exclude='*.keystore' \
    -cf - . | tar -C "$SRC" -xf - || die "cannot copy $WT"
  # .env.example is the one environment file that belongs to the repository.
  if [ -f "$WT/.env.example" ]; then cp "$WT/.env.example" "$SRC/.env.example"; fi
fi

STARTED_AT="$(now_utc)"
# Extra result fields of the host-services mode (empty otherwise): the gate's provenance, and
# "services" once start_host_services ran.
RESULT_EXTRA=''
if [ "$HOST_SVC" = 1 ]; then
  # Where this gate comes from, recorded before anything runs: the trusted root's commit, whether
  # its tracked files equal that commit (an overlaid gate does not), and this script's sha256.
  # Evidence takes only results with a clean gate of a known commit; a trusted root that is not a
  # git checkout records commit null, clean false.
  gate_commit=null
  gate_clean=false
  if gate_head="$(git --no-optional-locks -c core.fsmonitor=false -C "$TRUSTED" rev-parse --verify -q 'HEAD^{commit}' 2>/dev/null)" &&
    [[ "$gate_head" =~ ^[0-9a-f]{40,64}$ ]]; then
    gate_commit="\"$gate_head\""
    if git --no-optional-locks -c core.fsmonitor=false -C "$TRUSTED" diff --quiet HEAD -- 2>/dev/null; then gate_clean=true; fi
  fi
  gate_sha="$(sha256_stdin <"$SELF_DIR/verify-container.sh")"
  RESULT_EXTRA=$',\n  "gate": { "commit": '"$gate_commit"', "clean": '"$gate_clean"', "script_sha256": "'"$gate_sha"'" }'
fi

write_result() {
  local tmp="$RESULT.tmp.$$"
  printf '{\n  "mode": "%s",\n  "script": "%s",\n  "exit_code": %s,\n  "commit": %s,\n  "tree": %s,\n  "prop_seed": %s,\n  "prop_runs": %s,\n  "started_at": "%s",\n  "finished_at": "%s"%s\n}\n' \
    "$MODE" "$SCRIPT" "$1" "$COMMIT" "$TREE" "$PROP_SEED_VALUE" "${PROP_RUNS:-null}" "$STARTED_AT" "$(now_utc)" "$RESULT_EXTRA" >"$tmp"
  if [ "$SCRIPT" = red ] && [ -f "$VDIR/red-check.json" ]; then
    # The red tests, the expected files and the exported reports with their sha256 (evidence).
    # CT-06zzzzzzzn: typecheck { exit_code, errors } of the type check of the rule tests (from
    # typecheck.json, written by red_typecheck_record); null when it did not run (red-check
    # rejected the run).
    node -e '
      const fs = require("node:fs");
      const crypto = require("node:crypto");
      const [file, check, outDir, typecheck] = process.argv.slice(1);
      const result = JSON.parse(fs.readFileSync(file, "utf8"));
      const red = JSON.parse(fs.readFileSync(check, "utf8"));
      result.red_tests = red.red ?? [];
      result.expected = red.expected ?? [];
      result.reports = fs.readdirSync(outDir).filter((f) => f.endsWith(".json")).sort().map((f) => ({
        path: `out/${f}`,
        sha256: crypto.createHash("sha256").update(fs.readFileSync(`${outDir}/${f}`)).digest("hex"),
      }));
      result.typecheck = fs.existsSync(typecheck) ? JSON.parse(fs.readFileSync(typecheck, "utf8")) : null;
      fs.writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
    ' "$tmp" "$VDIR/red-check.json" "$VDIR/out" "$VDIR/typecheck.json" || die "cannot record the red run in result.json"
  fi
  if [ "$SCRIPT" = int-shard ]; then int_shard_record "$tmp" "$1"; fi
  if [ "$SCRIPT" = fast-part ]; then fast_steps_record "$tmp" "$1"; fi
  mv "$tmp" "$RESULT"
}

# --fast-part (CT-06zzzzzzzb), from write_result: <result file> <exit code>. The steps that
# started, from the record FAST_STEPS_SH wrote to out/steps.tsv (one line per step: index, UTC
# start, UTC end, exit code; out/ is writable by the tests' code too, so it is read as
# int-shards.ts reads a report: a regular file, no link, at most 1 MiB, every line of that shape,
# indexes 1, 2, … within the steps). The commands are this script's own (STEP_CMDS), never the
# record's. The record only fills `steps`, it never turns an exit code into 0: a container that
# exited non-zero keeps its exit code (124 = time limit; a record that cannot be read then gives
# `steps: []` and `error`); after an exit 0 a record that is missing, not a regular file, of
# another shape, short of the part's steps or with a non-zero step gives `steps: []`, `error` and
# exit 2. Sets FAST_PART_RC, the exit code finish ends with.
FAST_PART_RC=''
fast_steps_record() {
  FAST_PART_RC="$(FAST_PART_NAME="$FAST_PART" FAST_STEP_LINES="$STEP_LINES" node -e '
    const fs = require("node:fs");
    const [file, record, rc] = process.argv.slice(1);
    const commands = (process.env.FAST_STEP_LINES ?? "").split("\n").filter((l) => l !== "");
    const result = JSON.parse(fs.readFileSync(file, "utf8"));
    const time = "(\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}Z)";
    const shape = new RegExp(`^([1-9][0-9]{0,3})\t${time}\t${time}\t([0-9]{1,3})$`);
    let steps = [];
    let error = "";
    try {
      const st = fs.lstatSync(record);
      if (!st.isFile()) throw new Error("not a regular file");
      if (st.size > 1024 * 1024) throw new Error("larger than 1 MiB");
      const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
      const fd = fs.openSync(record, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
      let text;
      try {
        if (!fs.fstatSync(fd).isFile()) throw new Error("not a regular file");
        text = fs.readFileSync(fd, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
      lines.forEach((line, k) => {
        const m = shape.exec(line);
        if (m === null || Number(m[1]) !== k + 1 || k >= commands.length) {
          throw new Error(`line ${k + 1} is not the record of step ${k + 1} of ${commands.length}`);
        }
        if (k < lines.length - 1 && m[4] !== "0") throw new Error(`a step after the failed step ${k + 1}`);
        steps.push({ command: commands[k], started_at: m[2], finished_at: m[3], exit_code: Number(m[4]) });
      });
      if (Number(rc) === 0) {
        const failed = steps.find((s) => s.exit_code !== 0);
        if (failed !== undefined) throw new Error(`exit 0 but step "${failed.command}" recorded exit ${failed.exit_code}`);
        if (steps.length !== commands.length) {
          throw new Error(`exit 0 but ${steps.length} of ${commands.length} step(s) recorded`);
        }
      }
    } catch (err) {
      steps = [];
      error = `steps record ${record}: ${err instanceof Error ? err.message : String(err)}`;
    }
    // The container exit code stands; only a run that exited 0 without a sound record becomes 2.
    const exit = Number(rc) === 0 && error !== "" ? 2 : Number(rc);
    result.exit_code = exit;
    result.fast_part = { part: process.env.FAST_PART_NAME, commands };
    result.steps = steps;
    if (error !== "") result.error = error;
    fs.writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
    process.stdout.write(String(exit));
  ' "$1" "$VDIR/out/steps.tsv" "$2")" || die "cannot record the steps in result.json"
  [[ "$FAST_PART_RC" =~ ^[0-9]+$ ]] || die "cannot record the steps in result.json"
  if [ "$FAST_PART_RC" != "$2" ]; then
    step "the part exited $2 but its steps record is not sound (error in result.json): exit $FAST_PART_RC"
  fi
}

# --int-shard (CT-06zzzzzzza), from write_result (after the host services are gone and the password
# is out of out/): <result file> <exit code>. The segment, its command, int_files_total (counted on
# the snapshot before the run) and the files and tests of the Vitest reports in out/, summed by the
# trusted int-shards.ts --sum-reports (out/ is written by the tests' code: regular files only),
# which also names the packages the segment ran whose report is not in out/ (--snapshot, --segment:
# @couli/spec-tests for a numbered segment, the other test:int packages for rest). A missing report
# or reports it rejects (not a regular file, not a Vitest report) are recorded in `error`; after a
# run that exited 0 the recorded exit code is 2 (the counts would be short), after a failed run it
# stays the run's own. Sets INT_SHARD_RC, the exit code finish ends with.
INT_SHARD_RC=''
int_shard_record() {
  local counts src=0 error=''
  counts="$( (cd "$TRUSTED" && node tools/ci/int-shards.ts --sum-reports "$VDIR/out" --snapshot "$SRC" --segment "$INT_SHARD") 2>>"$LOG")" || src=$?
  if [ "$src" != 0 ]; then
    error="reports rejected by int-shards.ts --sum-reports (exit $src), see the log"
    counts='{"files":0,"tests":0,"missing":[]}'
  fi
  INT_SHARD_RC="$(INT_SHARD_SEGMENT="$INT_SHARD" INT_SHARD_COMMAND="$INT_SHARD_CMD" node -e '
    const fs = require("node:fs");
    const [file, counts, total, rc, rejected] = process.argv.slice(1);
    const result = JSON.parse(fs.readFileSync(file, "utf8"));
    const { files, tests, missing } = JSON.parse(counts);
    const errors = [];
    if (rejected !== "") errors.push(rejected);
    if (missing.length > 0) errors.push(`report missing: ${missing.join(", ")}`);
    const exit = errors.length > 0 && Number(rc) === 0 ? 2 : Number(rc);
    Object.assign(result, {
      exit_code: exit,
      segment: process.env.INT_SHARD_SEGMENT,
      command: process.env.INT_SHARD_COMMAND,
      files,
      tests,
      int_files_total: Number(total),
    });
    if (errors.length > 0) result.error = errors.join("; ");
    fs.writeFileSync(file, JSON.stringify(result, null, 2) + "\n");
    process.stdout.write(String(exit));
  ' "$1" "$counts" "$INT_FILES_TOTAL" "$2" "$error")" || die "cannot record the test:int segment in result.json"
  [[ "$INT_SHARD_RC" =~ ^[0-9]+$ ]] || die "cannot record the test:int segment in result.json"
  if [ "$INT_SHARD_RC" != "$2" ]; then
    step "the segment exited $2 but its Vitest reports are incomplete (error in result.json): exit $INT_SHARD_RC"
  fi
}

# CT-06zzzzzz (D10-2341): after red-check, the trusted evidence-check --early on the commit of the
# run's snapshot (shape_args_for); its JSON to evidence-shape.json, its stderr to
# evidence-shape.err (never to the log: money-codex r1 S1), one summary line at the end of the log.
# Whatever it says or however it fails, it never changes the exit code of the red run.
# CT-06zzzzzzzn (D10-3356): it runs before the type check of the rule tests, but its lines are only
# kept here (SHAPE_NOTE, SHAPE_LINE) and written by evidence_shape_report after the type check, so
# the log still ends with `evidence shape: …` unless the type check rejected the run (then its
# summary is the last line).
SHAPE_NOTE=''
SHAPE_LINE=''
evidence_shape() {
  local out="$VDIR/evidence-shape.json" err="$VDIR/evidence-shape.err" erc=0 n=''
  SHAPE_NOTE=''
  if [ "${#SHAPE_ARGS[@]}" = 0 ]; then
    : >"$out" || true
    SHAPE_LINE="evidence shape: not checked (no commit to check in $WT)"
    return 0
  fi
  (cd "$TRUSTED" && node tools/ci/evidence-check.ts "${SHAPE_ARGS[@]}") >"$out" 2>"$err" || erc=$?
  [ -s "$err" ] || rm -f "$err"
  if [ "$erc" = 0 ] || [ "$erc" = 1 ]; then
    n="$(node -e '
      const doc = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
      if (!Array.isArray(doc.problems)) throw new Error("no problems list");
      process.stdout.write(String(doc.problems.length));
    ' "$out" 2>/dev/null)" || n=''
  fi
  if [ -n "$n" ]; then
    if [ -n "$SHAPE_SPEC" ]; then
      SHAPE_NOTE="evidence-check --early checked $SHAPE_SPEC, a commit of the snapshot tree on HEAD $head (snapshot: uncommitted changes)"
    fi
    SHAPE_LINE="evidence shape: $n problem(s)"
  else
    : >"$out" || true
    SHAPE_LINE="evidence shape: not checked (exit $erc)"
  fi
}
evidence_shape_report() {
  if [ -n "$SHAPE_NOTE" ]; then
    printf '[verify-container %s] %s\n' "$(now_utc)" "$SHAPE_NOTE" >>"$LOG"
  fi
  if [ -n "$SHAPE_LINE" ]; then step "$SHAPE_LINE"; fi
}

finish() {
  if [ "$SVC_RUN_TIMED_OUT" = 1 ]; then
    die "the container exceeded the host-side limit of ${SVC_RUN_LIMIT}s (no result is written), see $LOG"
  fi
  # Host services: the result exists only once this run's instances are gone.
  if [ "$SVC_ACTIVE" = 1 ]; then
    stop_host_services || die "the host services of this run could not be removed, see $LOG (no result is written)"
  fi
  if [ "$HOST_SVC" = 1 ]; then
    svc_redact || die "cannot remove the one-shot password from the run's log and reports (no result is written)"
  fi
  write_result "$1"
  # --int-shard: the recorded exit code (2 when a run that exited 0 left a report missing).
  if [ -n "$INT_SHARD_RC" ]; then set -- "$INT_SHARD_RC"; fi
  # --fast-part: the recorded exit code (2 when a run that exited 0 left no sound steps record).
  if [ -n "$FAST_PART_RC" ]; then set -- "$FAST_PART_RC"; fi
  # The snapshot is identified by `tree` in result.json; the copy itself is not kept.
  rm -rf "$SRC"
  log "verify-container: $ID run $N ($MODE, $SCRIPT) exit $1${RUN_NOTE:+ ($RUN_NOTE)}; log: $LOG"
  cat "$RESULT"
  exit "$1"
}

# --related: related/<n>/related.json — the base, the commit, both ends of the diff (fork_point, the
# merge base, and tree, the snapshot that ran; CT-06zzzzz ⑦), the related-report summary in the
# file $1 (or, without $1, the record of a run that had no source file to run) and the three lists
# of what vitest related cannot see (RELATED_CLASSES).
related_record() {
  node -e '
    const fs = require("node:fs");
    const [out, summaryFile, base, commit, classes, forkPoint, tree] = process.argv.slice(1);
    const head = { base, commit: commit === "" ? null : commit, fork_point: forkPoint, tree };
    const doc =
      summaryFile === ""
        ? { status: "skipped", reason: "no source change", ...head, sources: [] }
        : { ...head, ...JSON.parse(fs.readFileSync(summaryFile, "utf8")) };
    Object.assign(doc, JSON.parse(classes));
    fs.writeFileSync(`${out}.tmp`, JSON.stringify(doc, null, 2) + "\n");
    fs.renameSync(`${out}.tmp`, out);
  ' "$VDIR/related.json" "${1:-}" "$BASE_ARG" "$head" "$RELATED_CLASSES" "$RELATED_FORK" "$RELATED_TREE"
}
# A small file the container left in out/ (a directory the tests' code can write): read only when
# it is a regular file and not a symbolic link (a FIFO, a device or a link fails), at most 32
# bytes, whitespace removed. Fails otherwise.
related_small() {
  [ ! -L "$1" ] && [ -f "$1" ] || return 1
  head -c 32 "$1" | tr -d '[:space:]'
}
# --related, after its container (exit code $1): the trusted related-report.ts judges Vitest's JSON
# report; related.json and result.json get its verdict (0 green or no_related_tests, 1 red).
# Anything that leaves no trustworthy report (the container failed, the time limit, an out/ file
# that is missing or not a regular file, a report related-report rejects, Vitest failing while its
# report shows nothing red) is an environment error: exit 2, no result.json. Red: the red tests
# ("file > full name") and load-error files are printed on stdout, cleaned by related-report
# (one escaped line each, at most 500 characters, at most 200 lines). The closing line carries
# "<N> file(s), <M> test(s)".
related_judge() {
  local out="$VDIR/out" vrc secs why counts rr=0
  local summary="$VDIR/related-summary.json.tmp" errs="$VDIR/related-report.err.tmp"
  [ "$1" = 0 ] || die "the related run stopped before Vitest had a result (exit $1), see $LOG"
  vrc="$(related_small "$out/vitest.exit")" || die "out/vitest.exit is missing or not a regular file, see $LOG"
  [[ "$vrc" =~ ^[0-9]{1,3}$ ]] || die "the related run left no Vitest exit code, see $LOG"
  [ "$vrc" != 124 ] || die "vitest related ran past the time limit of ${TIMEOUT_SECS}s (no result), see $LOG"
  secs="$(related_small "$out/vitest.seconds")" || die "out/vitest.seconds is missing or not a regular file, see $LOG"
  [[ "$secs" =~ ^[0-9]{1,9}$ ]] || die "the related run left no duration, see $LOG"
  [ ! -L "$out/vitest-report.json" ] && [ -f "$out/vitest-report.json" ] ||
    die "vitest related wrote no report (exit $vrc), or out/vitest-report.json is not a regular file, see $LOG"
  # related-report checks it again (lstat, at most 256 MiB) before it reads it.
  (cd "$TRUSTED" && node tools/ops/related-report.ts --report "$out/vitest-report.json" \
    --sources "$VDIR/sources.txt" --duration "$secs" --root /work/repo) >"$summary" 2>"$errs" || rr=$?
  if [ "$rr" != 0 ] && [ "$rr" != 1 ]; then
    # Its message may quote the report: control characters out, short.
    why="$(head -n 5 "$errs" 2>/dev/null | LC_ALL=C tr -d '\000-\011\013-\037\177' | cut -c1-500 || true)"
    rm -f "$summary" "$errs"
    die "related-report rejected the Vitest report (exit $rr): $why"
  fi
  if [ "$rr" = 0 ] && [ "$vrc" != 0 ]; then
    rm -f "$summary" "$errs"
    die "vitest related exited $vrc but its report has no failed test and no file that failed to load (an unhandled error?), see $LOG"
  fi
  counts="$(node -e '
    const s = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    process.stdout.write(`${s.status}: ${s.related_files} file(s), ${s.tests} test(s)`);
  ' "$summary")" || die "cannot read the related-report summary"
  related_record "$summary" || die "cannot write $VDIR/related.json"
  RUN_NOTE="related $counts"
  step "related tests $counts (related-report exit $rr; $VDIR/related.json)"
  if [ "$rr" = 1 ]; then
    cat "$errs" >>"$LOG"
    log "verify-container: related tests red against $BASE_ARG (see $VDIR/related.json):"
    cat "$errs"
  fi
  rm -f "$summary" "$errs"
  finish "$rr"
}
if [ "$SCRIPT" = related ] && [ -z "$RELATED_SOURCES" ]; then
  # Nothing for vitest related: no image, no store, no container (not even docker version).
  printf '[verify-container %s] %s\n' "$(now_utc)" "no source file changed against $BASE_ARG: nothing to run (skipped)" >>"$LOG"
  related_record || die "cannot write $VDIR/related.json"
  write_result 0
  rm -rf "$SRC"
  log "verify-container: $ID run $N ($MODE, related) exit 0: no source file changed against $BASE_ARG, skipped (0 file(s), 0 test(s)); $VDIR/related.json"
  cat "$RESULT"
  exit 0
fi

# --- container mode ----------------------------------------------------------
[ -f "$SRC/pnpm-lock.yaml" ] || die "no pnpm-lock.yaml in $WT"
[ -f "$SRC/pnpm-workspace.yaml" ] || die "no pnpm-workspace.yaml in $WT"

# The Playwright version of the snapshot's lockfile (a `playwright@<version>:` key; the packages
# and snapshots sections repeat it): the image installs exactly that browser build. `none` when
# the lockfile has no playwright (a branch from before F1-01i): the image has no browser, and
# the runs that need one stop here.
playwright_versions="$(sed -n "s/^  '\{0,1\}playwright@\([^:('][^:(']*\).*:\$/\1/p" "$SRC/pnpm-lock.yaml" | sort -u)"
case "$(printf '%s' "$playwright_versions" | grep -c '' || true)" in
  0) PLAYWRIGHT_VERSION='none' ;;
  1) PLAYWRIGHT_VERSION="$playwright_versions" ;;
  *) die "pnpm-lock.yaml has more than one playwright version: $(printf '%s' "$playwright_versions" | tr '\n' ' ')" ;;
esac
if [ "$PLAYWRIGHT_VERSION" != none ] && ! [[ "$PLAYWRIGHT_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  die "unexpected playwright version in pnpm-lock.yaml: $PLAYWRIGHT_VERSION (the image installs exact releases only)"
fi
if [ "$PLAYWRIGHT_VERSION" = none ]; then
  if [ "$SCRIPT" = browser ]; then
    die "--browser needs playwright in pnpm-lock.yaml: this tree has none, so the verify image is built without a browser"
  fi
  if [ "$RED_BROWSER" = 1 ]; then
    die "the red run has browser rule tests, but pnpm-lock.yaml has no playwright: the verify image is built without a browser"
  fi
fi
docker version --format '{{.Server.Version}}' >/dev/null 2>&1 ||
  die "Docker is not available. Start Docker, or hand the run to CI (there is no host fallback: 规划/11 §4.1, §8)."

PNPM_VERSION="$(sed -n 's/.*"packageManager"[[:space:]]*:[[:space:]]*"pnpm@\([0-9][0-9.]*\)".*/\1/p' "$SRC/package.json" | head -n 1)"
if ! [[ "$PNPM_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  die "package.json must pin \"packageManager\": \"pnpm@<exact version>\""
fi

IMAGE_HASH="$({
  cat "$IMG_DIR/Dockerfile" "$IMG_DIR/entrypoint.sh"
  printf 'pnpm@%s\n' "$PNPM_VERSION"
  printf 'playwright@%s\n' "$PLAYWRIGHT_VERSION"
} | sha256_stdin | cut -c1-16)"
IMAGE="couli-verify:$IMAGE_HASH"
LOCK_HASH="$(sha256_stdin <"$SRC/pnpm-lock.yaml" | cut -c1-16)"
STORE_VOL="$PREFIX-store-$LOCK_HASH"
TAG="$(printf '%s' "$ID" | tr '[:upper:]' '[:lower:]')-$N-$$"
NET="$PREFIX-net-$TAG"
PG_NAME="$PREFIX-pg-$TAG"
REDIS_NAME="$PREFIX-redis-$TAG"
VERIFY_NAME="$PREFIX-run-$TAG"
RED_DB_NAME="$PREFIX-run-db-$TAG"
# CT-06zzzzzzzn: the container of the type check of --red (after red-check).
TYPECHECK_NAME="$PREFIX-run-tsc-$TAG"
FETCH_NAME="$PREFIX-fetch-$TAG"
STORE_LOCK="$RUNS/lock/verify-store-$LOCK_HASH"
LABELS=(--label "couli.verify=1" --label "couli.task=$ID")
# CT-06zzzzb: the verify container (the one that runs verify:fast) of a run that holds the slot
# also carries the slot's token, so a later run can tell that a killed holder's container still
# runs (see slot_acquire). Only that container: it ends by itself (VERIFY_TIMEOUT_SECS).
SLOT_LABEL=()
if [ "$SLOT_STATE" = 2 ]; then SLOT_LABEL=(--label "couli.slot-token=$SLOT_TOKEN"); fi
HARDEN=(--init --read-only --cap-drop ALL --security-opt no-new-privileges --pids-limit 4096)
# 2026-11-01 (CT-06zzw): `tsc -b` inside the container ran out of the default Node heap (about 4 GB),
# the same as CI before CT-06zzv (#2116). Every container of a run gets the same 8 GB upper limit as
# ci.yml; it is only a limit, nothing is reserved. Test content does not change.
NODE_HEAP=(-e 'NODE_OPTIONS=--max-old-space-size=8192')
# 2026-11-03 (CT-06zzza, FU-APPMODULE-STARTUP-TIMEOUT): every container that runs tests caps each vitest
# process at VITEST_WORKERS workers (vitest 5 reads VITEST_MAX_WORKERS; the test scripts pass the
# environment through with --env-mode=loose). Test content and timeouts do not change.
VITEST_ENV=(-e "VITEST_MAX_WORKERS=$VITEST_WORKERS")
TMPFS=(--tmpfs "/work:rw,exec,nosuid,uid=1000,gid=1000,mode=0755" --tmpfs "/tmp:rw,exec,nosuid,uid=1000,gid=1000,mode=1777")
# CT-06browsermem (2026-12-31): the two containers that run the whole browser suite (--browser, and
# pnpm verify with its test:browser). Chromium keeps its shared memory in files of its temporary
# directory (Playwright starts it with --disable-dev-shm-usage) and reserves each one in full when
# it creates it. On the /tmp tmpfs a reserved byte is memory of the container, written or not: the
# renderers of a --browser run held up to 2,400 regions of 2 MiB each at once, all of them still
# zero, and the kernel killed a renderer at the container's 12 GiB limit in every run ("page
# crashed", no failing test). On a file system on disk reserving takes no memory, which is how the
# same tests run in CI. So Chromium, and only Chromium, gets a directory on disk: an anonymous
# volume (removed with the container) at the image's /home/node, which belongs to the user the
# tests run as, so the new volume does too (nothing else uses that directory: HOME is /tmp/home).
# test/vitest.browser.config.ts hands COULI_BROWSER_TMPDIR to the browser as its TMPDIR;
# everything else stays on the tmpfs.
BROWSER_TMP_VOLUME=/home/node
BROWSER_TMP=(-v "$BROWSER_TMP_VOLUME" -e "COULI_BROWSER_TMPDIR=$BROWSER_TMP_VOLUME")

net_created=0
store_locked=0
# Host services of this run that may still exist (stop_host_services clears it).
SVC_ACTIVE=0
EXT_PROXY="$VDIR/services-proxy.cjs"
cleanup() {
  # Signals do not reach processes inside a container: remove them explicitly.
  if [ "$HOST_SVC" = 1 ]; then
    timeout -k 5 120 docker rm -f -v "$VERIFY_NAME" "$RED_DB_NAME" "$TYPECHECK_NAME" "$FETCH_NAME" "$PG_NAME" "$REDIS_NAME" >/dev/null 2>&1 || true
  else
    docker rm -f -v "$VERIFY_NAME" "$RED_DB_NAME" "$TYPECHECK_NAME" "$FETCH_NAME" "$PG_NAME" "$REDIS_NAME" >/dev/null 2>&1 || true
  fi
  if [ "$net_created" -eq 1 ]; then docker network rm "$NET" >/dev/null 2>&1 || true; fi
  if [ "$store_locked" -eq 1 ]; then rmdir "$STORE_LOCK" 2>/dev/null || true; fi
  if [ "$SVC_ACTIVE" = 1 ]; then
    stop_host_services || log "verify-container: the host services of this run could not be removed (the next run removes them or stops), see $LOG"
  fi
  if [ "$HOST_SVC" = 1 ]; then
    rm -f "$EXT_PROXY"
    svc_redact || log "verify-container: could not remove the one-shot password from $VDIR"
  fi
  rm -rf "$SRC"
  # Last: the containers of this run are gone before the next run may start (CT-06zzzx).
  slot_release
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

step() {
  log "verify-container: $*"
  printf '[verify-container %s] %s\n' "$(now_utc)" "$*" >>"$LOG"
}

# The one-shot services of a run that may connect to databases (ADR-0001 §4.2 #9): PostgreSQL
# (random password) and Redis, attached only to the run's --internal network, no published
# port, data on tmpfs. Exports TEST_PG_ADMIN_URL and TEST_REDIS_URL for `docker run -e NAME`.
# Redis runs with the settings of infra/local/compose.yaml: no RDB, no AOF, noeviction with an
# explicit limit (ADR-0001 §4.2 #17). It has no password: the network is internal and holds
# nothing but this run.
pg_ready() {
  # TCP only: the image first runs a temporary server that listens on the socket alone.
  docker exec "$PG_NAME" pg_isready -q -h 127.0.0.1 -U postgres >/dev/null 2>&1
}
redis_ready() {
  # The reply, not the exit code: a LOADING error reply is not ready.
  [ "$(docker exec "$REDIS_NAME" redis-cli ping 2>/dev/null)" = PONG ]
}
wait_ready() { # <container> <readiness check> <label>
  local tries=0
  until "$2"; do
    # A container that has exited will never answer: stop now instead of waiting 60 seconds.
    if [ "$(docker inspect -f '{{.State.Running}}' "$1" 2>/dev/null)" != true ]; then
      docker logs "$1" >>"$LOG" 2>&1 || true
      die "$3 exited before it became ready, see $LOG"
    fi
    tries=$((tries + 1))
    if [ "$tries" -ge 120 ]; then
      docker logs "$1" >>"$LOG" 2>&1 || true
      die "$3 did not become ready within 60 seconds, see $LOG"
    fi
    sleep 0.5
  done
}
start_services() { # <what the services are for, for the log>
  step "creating internal network $NET ($1)"
  docker network create --internal "${LABELS[@]}" "$NET" >/dev/null 2>>"$LOG" ||
    die "cannot create network $NET, see $LOG"
  net_created=1

  step "starting one-shot PostgreSQL ($PG_IMAGE) on $NET only"
  PG_PASSWORD="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  POSTGRES_PASSWORD="$PG_PASSWORD" docker run -d --name "$PG_NAME" "${LABELS[@]}" \
    --network "$NET" --network-alias pg \
    --tmpfs /var/lib/postgresql \
    -e POSTGRES_PASSWORD \
    "$PG_IMAGE" >/dev/null 2>>"$LOG" || die "cannot start PostgreSQL, see $LOG"

  step "starting one-shot Redis ($REDIS_IMAGE) on $NET only"
  docker run -d --name "$REDIS_NAME" "${LABELS[@]}" \
    --network "$NET" --network-alias redis \
    --tmpfs /data \
    "$REDIS_IMAGE" redis-server --save '' --appendonly no \
    --maxmemory 256mb --maxmemory-policy noeviction >/dev/null 2>>"$LOG" ||
    die "cannot start Redis, see $LOG"

  # Both start in parallel; the run begins once both answer.
  wait_ready "$PG_NAME" pg_ready PostgreSQL
  wait_ready "$REDIS_NAME" redis_ready Redis
  export TEST_PG_ADMIN_URL="postgres://postgres:$PG_PASSWORD@pg:5432/postgres"
  export TEST_REDIS_URL='redis://redis:6379/0'
}

# --- host services (header: COULI_VERIFY_HOST_SERVICES) -----------------------------------------
# The database container's network, mounts and command prefix. Empty unless host services are on:
# then `--network none`, the run's socket directory read-only, the socket group, the proxy, and a
# wrapper that starts the proxy and waits for it before it execs the entrypoint.
EXT_RUN=()
EXT_WRAP=()
IFS= read -r -d '' EXT_PROXY_JS <<'JS' || true
'use strict';
// Socket proxy of verify-container.sh (host services): the container has no network, the
// clients take host:port URLs only, so 127.0.0.1:<port> is forwarded to the mounted sockets.
const fs = require('node:fs');
const net = require('node:net');
const routes = JSON.parse(process.env.COULI_SERVICES_ROUTES);
let listening = 0;
for (const [port, path] of routes) {
  const server = net.createServer((client) => {
    const upstream = net.connect({ path });
    client.pipe(upstream);
    upstream.pipe(client);
    client.on('error', () => upstream.destroy());
    upstream.on('error', () => client.destroy());
    client.on('close', () => upstream.end());
    upstream.on('close', () => client.end());
  });
  server.on('error', (error) => {
    process.stderr.write(`[services] cannot listen on 127.0.0.1:${port}: ${error.code}\n`);
    process.exit(2);
  });
  server.listen(port, '127.0.0.1', () => {
    listening += 1;
    if (listening === routes.length) fs.writeFileSync('/tmp/.couli-services-ready', '');
  });
}
JS
IFS= read -r -d '' EXT_WRAP_SH <<'SH' || true
node /couli-services/proxy.cjs &
proxy=$!
tries=0
until [ -e /tmp/.couli-services-ready ]; do
  tries=$((tries + 1))
  if [ "$tries" -gt 200 ] || ! kill -0 "$proxy" 2>/dev/null; then
    echo "[services] the socket proxy did not start" >&2
    exit 2
  fi
  sleep 0.05
done
exec "$@"
SH
# initdb inside the sandboxed unit: the password arrives on stdin (systemd-run --pipe), goes to a
# 0600 file in the run directory for initdb and is removed right after.
IFS= read -r -d '' SVC_INITDB_SH <<'SH' || true
umask 077
cat >"$1/pw" || exit 1
"$2/initdb" -D "$1/pgdata" -U postgres --pwfile="$1/pw" --encoding=UTF8 --locale=en_US.utf8 \
  --auth-local=scram-sha-256 --auth-host=reject
rc=$?
rm -f "$1/pw"
exit "$rc"
SH
SVC_UNIT="couli-svc-$TAG"
SVC_DIR=''
SVC_SOCK=''
if [ "$HOST_SVC" = 1 ]; then
  SVC_DIR="$SVC_ROOT/$TAG"
  SVC_SOCK="$SVC_DIR/sock"
fi
# 1 once this run holds the host-services lock (fd 9): only then do the docker runs close fd 9.
SVC_LOCKED=0
# 1 when a docker run outlived the host-side limit (svc_run): the run then writes no result.
SVC_RUN_TIMED_OUT=0
# Every privileged step has a hard time limit: a hanging sudo, systemctl or rm cannot hold the
# lock forever.
svc_sudo() { # <seconds> <sudo arguments...>
  local secs="$1"
  shift
  timeout -k 5 "$secs" sudo -n "$@"
}
svc_as_user() { # <seconds> <command...>: as the services user (readiness probes)
  local secs="$1"
  shift
  svc_sudo "$secs" -u "$SVC_USER" "$@"
}
svc_docker() { # <seconds> <docker arguments...>: docker calls of the host-services mode
  local secs="$1"
  shift
  timeout -k 5 "$secs" docker "$@"
}
svc_journal() { # <unit>: its last lines into the log (startup failures)
  svc_sudo 20 journalctl -u "$1" -n 40 --no-pager >>"$LOG" 2>&1 || true
}
# Runs the docker run of a container. Without host services the command runs exactly as written at
# the call site. With them (this run holds the host-wide lock): the container does not inherit the
# lock (fd 9), and the whole docker run has a host-side hard limit (the container's own limit plus
# 15 minutes for the offline install), since a docker daemon that never answers, or an install
# that hangs before the container's timeout starts, would otherwise hold the lock for ever. When
# that limit hits: the run's containers are removed (bounded) and the run stops as an
# infrastructure error (exit 2, no result; the EXIT trap removes the services).
svc_run() {
  if [ "$SVC_LOCKED" != 1 ]; then
    "$@"
    return
  fi
  local limit=$((TIMEOUT_SECS + 900)) started rc=0
  # COULI_VERIFY_SVC_RUN_LIMIT (tool tests) can only lower it.
  if [ -n "${COULI_VERIFY_SVC_RUN_LIMIT:-}" ] && [ "$COULI_VERIFY_SVC_RUN_LIMIT" -lt "$limit" ]; then
    limit="$COULI_VERIFY_SVC_RUN_LIMIT"
  fi
  started="$(date +%s)"
  timeout -k 30 "$limit" "$@" 9>&- || rc=$?
  if { [ "$rc" = 124 ] || [ "$rc" = 137 ]; } && [ $(($(date +%s) - started)) -ge "$limit" ]; then
    # The caller's stderr is the log: the reason is recorded here, the run stops in finish (or,
    # for a red group, at its missing report).
    printf '[verify-container %s] %s\n' "$(now_utc)" "the container exceeded the host-side limit of ${limit}s; removing it" >>"$LOG"
    svc_docker 120 rm -f -v "$VERIFY_NAME" "$RED_DB_NAME" "$TYPECHECK_NAME" >/dev/null 2>>"$LOG" ||
      printf '[verify-container %s] %s\n' "$(now_utc)" "docker rm of the timed-out containers failed or timed out" >>"$LOG"
    SVC_RUN_TIMED_OUT=1
    SVC_RUN_LIMIT="$limit"
  fi
  return "$rc"
}
# Host checks run as root through one small script each. Every check ends its output with the line
# "couli-check: ok" only when each command it ran succeeded; the callers require that line, so
# "the query ran and found nothing" is never confused with "the query did not run" (sudo refused,
# time-out, a failing ipcs / pgrep / find).
#   couli-presence <path>        absent | present
#   couli-rootcheck <root>       "<mount target> <fstype>" and "<owner> <octal mode>"
#   couli-procs <user>           "procs: none", or the user's processes
#   couli-residue <user> <mode>  lists (mode list) or removes, then lists (mode clean) the user's
#                                /dev/shm and /dev/mqueue entries and SysV IPC objects;
#                                "residue: none" when there are none
IFS= read -r -d '' SVC_HOST_SH <<'SH' || true
set -u
ok() { echo 'couli-check: ok'; exit 0; }
case "$0" in
  couli-presence)
    if [ -e "$1" ] || [ -L "$1" ]; then echo present; else echo absent; fi
    ok
    ;;
  couli-rootcheck)
    m="$(findmnt -n -r -o TARGET,FSTYPE --mountpoint "$1")" || exit 1
    s="$(stat -c '%U %a' "$1")" || exit 1
    printf '%s\n%s\n' "$m" "$s"
    ok
    ;;
  couli-procs)
    rc=0
    p="$(pgrep -u "$1" -l)" || rc=$?
    case "$rc" in
      0) printf '%s\n' "$p" ;;
      1) echo 'procs: none' ;;
      *) exit 1 ;;
    esac
    ok
    ;;
  couli-residue)
    user="$1"
    list() {
      for d in /dev/shm /dev/mqueue; do
        [ -d "$d" ] || continue
        f="$(find "$d" -mindepth 1 -maxdepth 1 -user "$user" -printf "file $d/%f\n")" || return 1
        [ -z "$f" ] || printf '%s\n' "$f"
      done
      i="$(ipcs -m -q -s)" || return 1
      printf '%s\n' "$i" | awk -v u="$user" '$3 == u { print "ipc " $2 }'
    }
    if [ "$2" = clean ]; then
      for d in /dev/shm /dev/mqueue; do
        if [ -d "$d" ]; then find "$d" -mindepth 1 -maxdepth 1 -user "$user" -exec rm -rf -- {} + || exit 1; fi
      done
      for t in m q s; do
        i="$(ipcs -"$t")" || exit 1
        for id in $(printf '%s\n' "$i" | awk -v u="$user" '$3 == u { print $2 }'); do ipcrm -"$t" "$id" || exit 1; done
      done
    fi
    out="$(list)" || exit 1
    if [ -z "$out" ]; then echo 'residue: none'; else printf '%s\n' "$out"; fi
    ok
    ;;
  *) exit 2 ;;
esac
SH
svc_host() { # <seconds> <check> <args...>: prints the check's answer without the success line;
  # fails unless the check ran completely (exit 0 and the success line last)
  local secs="$1" check="$2" out
  shift 2
  out="$(svc_sudo "$secs" sh -c "$SVC_HOST_SH" "$check" "$@")" || return 1
  case "$out" in
    *$'\n''couli-check: ok') printf '%s\n' "${out%$'\n'couli-check: ok}" ;;
    *) return 1 ;;
  esac
}
svc_absent() { # <path>: true only when the path is certainly gone
  [ "$(svc_host 20 couli-presence "$1" 2>>"$LOG")" = absent ]
}
svc_no_residue() { # <list|clean>: true only when the services user certainly left no IPC / shm
  local out
  out="$(svc_host 60 couli-residue "$SVC_USER" "$1" 2>>"$LOG")" || {
    step "cannot list what $SVC_USER left in /dev/shm, /dev/mqueue and SysV IPC"
    return 1
  }
  [ "$out" = 'residue: none' ] && return 0
  step "$SVC_USER left IPC or shared memory behind: $(printf '%s' "$out" | tr '\n' ' ')"
  return 1
}
# A unit counts as stopped only when systemd answers for it: not loaded, or loaded and inactive /
# failed. No answer, an empty answer, a time-out or any other state is not "stopped".
svc_unit_stopped() { # <unit>
  local out load active
  out="$(svc_sudo 20 systemctl show -p LoadState -p ActiveState "$1" 2>>"$LOG")" || {
    step "cannot ask systemd about $1"
    return 1
  }
  load="$(printf '%s\n' "$out" | sed -n 's/^LoadState=//p')"
  active="$(printf '%s\n' "$out" | sed -n 's/^ActiveState=//p')"
  case "$load/$active" in
    not-found/inactive | loaded/inactive | loaded/failed) return 0 ;;
  esac
  step "unit $1 is not stopped (LoadState=${load:-?} ActiveState=${active:-?})"
  return 1
}
# No process of the services user may be left (one host-services run at a time: any is ours).
svc_no_processes() {
  local out
  out="$(svc_host 20 couli-procs "$SVC_USER" 2>>"$LOG")" || {
    step "cannot list the processes of $SVC_USER"
    return 1
  }
  [ "$out" = 'procs: none' ] && return 0
  step "processes of $SVC_USER are still running: $(printf '%s' "$out" | tr '\n' ' ')"
  return 1
}
# The services user may send nothing anywhere: the nftables rule exists and a live probe as that
# user fails. The user has no group but the socket group (no docker, no adm ...).
svc_check_isolation() {
  local uid rules groups
  uid="$(id -u "$SVC_USER" 2>/dev/null)" || { step "no user $SVC_USER (couli-runs/RUNNER/setup-isolation.sh)"; return 1; }
  groups="$(id -Gn "$SVC_USER" 2>/dev/null)" || return 1
  if [ "$groups" != "$SVC_GROUP" ]; then
    step "$SVC_USER must belong to $SVC_GROUP only, it has: $groups"
    return 1
  fi
  rules="$(svc_sudo 30 nft list chain inet couli_isolation output 2>>"$LOG")" || {
    step "nftables chain inet couli_isolation output is missing (couli-runs/RUNNER/setup-isolation.sh)"
    return 1
  }
  # The rule itself: the uid match, an optional counter, then the verdict (not a word in a comment,
  # not a rule narrowed to some destination).
  if ! printf '%s\n' "$rules" | grep -Eq '^[[:space:]]*type filter hook output priority [^;]+; policy accept;$' ||
    ! printf '%s\n' "$rules" | grep -Eq "^[[:space:]]*meta skuid (\"?$SVC_USER\"?|$uid) (counter packets [0-9]+ bytes [0-9]+ )?(reject|drop)( comment \"[^\"]*\")?\$"; then
    step "nftables chain inet couli_isolation output does not block $SVC_USER (uid $uid)"
    # CT-06zxf (D10-375): the listing as received, for the cause (firewall rules only: the
    # `nft list chain` output, no environment, token or password).
    printf '%s\n' 'nft list chain inet couli_isolation output, as received:' "$rules" >>"$LOG"
    return 1
  fi
  if svc_as_user 10 timeout 3 bash -c ': </dev/tcp/1.1.1.1/443' >/dev/null 2>&1; then
    step "egress probe: $SVC_USER reached 1.1.1.1:443 despite the rule"
    return 1
  fi
}
# The instance root must be the dedicated tmpfs: a mount point of its own, tmpfs, owned by the
# services user, 0700. Anything else (an unmounted directory, a mistyped path) stops the run
# before anything there is created or removed.
svc_check_root() {
  local out
  out="$(svc_host 20 couli-rootcheck "$SVC_ROOT" 2>>"$LOG")" || {
    step "$SVC_ROOT is not a mount point (couli-runs/RUNNER/setup-isolation.sh)"
    return 1
  }
  if [ "$out" != "$SVC_ROOT tmpfs"$'\n'"$SVC_USER 700" ]; then
    step "$SVC_ROOT must be a tmpfs mount point owned by $SVC_USER with mode 0700, found: $(printf '%s' "$out" | tr '\n' ' ')"
    return 1
  fi
}
# Run registry (one tag per line, under the lock): a run is registered before its directory and
# units exist and leaves only after both are certainly gone. Only registered directories are ever
# removed; an unregistered entry in the instance root stops the run.
svc_registered() { [ -f "$SVC_REGISTRY" ] && grep -vx '' "$SVC_REGISTRY" || true; }
svc_unregister() { # <tag>
  local tmp="$SVC_REGISTRY.tmp.$$"
  { grep -vxF -- "$1" "$SVC_REGISTRY" || true; } >"$tmp" && mv "$tmp" "$SVC_REGISTRY"
}
# Removes a registered run completely: its units stopped (and confirmed), no process of the
# services user left, its directory removed (and confirmed absent).
svc_remove_run() { # <tag>
  local tag="$1" u ok=0
  # Not-loaded units make `systemctl stop` fail; the state check below is what decides.
  svc_sudo 90 systemctl stop "couli-svc-$tag-pg.service" "couli-svc-$tag-redis.service" "couli-svc-$tag-initdb.service" >>"$LOG" 2>&1 || true
  for u in pg redis initdb; do
    svc_unit_stopped "couli-svc-$tag-$u.service" || ok=1
  done
  [ "$ok" = 0 ] || return 1
  svc_no_processes || return 1
  if ! svc_sudo 120 rm -rf --one-file-system -- "$SVC_ROOT/$tag" >>"$LOG" 2>&1; then
    step "cannot remove $SVC_ROOT/$tag"
    return 1
  fi
  svc_absent "$SVC_ROOT/$tag" || {
    step "$SVC_ROOT/$tag is not certainly gone"
    return 1
  }
}
# Under the lock nothing else may use host services: what is there was left by a run that was
# killed (SIGKILL leaves its container, units and directory behind) and goes first.
svc_sweep() {
  local ids units left tag
  ids="$(svc_docker 60 ps -aq --filter label=couli.services=host 2>>"$LOG")" || {
    step "docker ps failed or timed out"
    return 1
  }
  if [ -n "$ids" ]; then
    step "removing containers an earlier run left: $(printf '%s' "$ids" | tr '\n' ' ')"
    # shellcheck disable=SC2086 # container ids, one word each
    svc_docker 120 rm -f -v $ids >/dev/null 2>>"$LOG" || {
      step "docker rm of the leftover containers failed or timed out"
      return 1
    }
  fi
  units="$(svc_sudo 30 systemctl list-units --all --plain --no-legend --type=service 'couli-svc-*' 2>>"$LOG" | awk '{print $1}')" || return 1
  if [ -n "$units" ]; then
    step "stopping units an earlier run left: $(printf '%s' "$units" | tr '\n' ' ')"
    # shellcheck disable=SC2086 # unit names, one word each
    svc_sudo 90 systemctl stop $units >>"$LOG" 2>&1 || true
    for u in $units; do svc_unit_stopped "$u" || return 1; done
    # shellcheck disable=SC2086
    svc_sudo 30 systemctl reset-failed $units >/dev/null 2>&1 || true
  fi
  for tag in $(svc_registered); do
    [[ "$tag" =~ ^[a-z0-9-]+$ ]] || {
      step "unexpected entry in $SVC_REGISTRY: $tag"
      return 1
    }
    step "removing what the earlier run $tag left"
    svc_remove_run "$tag" || return 1
    svc_unregister "$tag" || return 1
  done
  left="$(svc_sudo 30 find "$SVC_ROOT" -mindepth 1 -maxdepth 1 -printf '%f\n' 2>>"$LOG")" || return 1
  if [ -n "$left" ]; then
    step "$SVC_ROOT holds entries no registered run owns (not removed): $(printf '%s' "$left" | tr '\n' ' ')"
    return 1
  fi
  svc_no_processes || return 1
  svc_no_residue clean
}
# Stops this run's units and removes its directory; fails unless everything is certainly gone.
stop_host_services() {
  svc_remove_run "$TAG" || return 1
  svc_no_residue list || return 1
  svc_unregister "$TAG" || return 1
  SVC_ACTIVE=0
  step "host services of this run stopped and removed"
}
svc_pg_ready() { svc_as_user 10 "$SVC_PG_BIN/pg_isready" -q -h "$SVC_SOCK" -p 5432 >/dev/null 2>&1; }
svc_redis_ready() { [ "$(svc_as_user 10 "$SVC_REDIS_BIN/redis-cli" -s "$SVC_SOCK/redis.sock" ping 2>/dev/null)" = PONG ]; }
svc_wait() { # <unit suffix> <readiness check> <label>
  local tries=0 state
  until "$2"; do
    state="$(svc_sudo 20 systemctl is-active "$SVC_UNIT-$1.service" 2>/dev/null || true)"
    case "$state" in
      active | activating) ;;
      *)
        svc_journal "$SVC_UNIT-$1.service"
        die "$3 exited before it became ready ($state), see $LOG"
        ;;
    esac
    tries=$((tries + 1))
    if [ "$tries" -ge 120 ]; then
      svc_journal "$SVC_UNIT-$1.service"
      die "$3 did not become ready within 60 seconds, see $LOG"
    fi
    sleep 0.5
  done
}
start_host_services() { # <what the services are for, for the log>
  local p gid
  for p in flock timeout sudo; do
    command -v "$p" >/dev/null 2>&1 || die "host services need $p"
  done
  for p in "$SVC_PG_BIN/initdb" "$SVC_PG_BIN/postgres" "$SVC_PG_BIN/pg_isready" "$SVC_REDIS_BIN/redis-server" "$SVC_REDIS_BIN/redis-cli"; do
    [ -x "$p" ] || die "host services: $p is missing"
  done
  gid="$(getent group "$SVC_GROUP" | cut -d: -f3)"
  [[ "$gid" =~ ^[0-9]+$ ]] || die "host services: no group $SVC_GROUP"

  # One lock for the whole host (every lane, every COULI_RUNS): the container label, the unit
  # prefix and the instance root below are all host-wide, and so is this lock.
  exec 9>>"$SVC_LOCK" || die "cannot open the host-services lock $SVC_LOCK"
  # CT-06zxg (D10-382): the wait follows the time limit like RuntimeMaxSec (× 2 + 1800), taken from
  # the cap MAX_TIMEOUT_SECS, not this run's own TIMEOUT_SECS: the holder may run with a larger
  # limit than the waiter. It covers the worst hold of one full verify (limit + 930 s + preamble and
  # clean-up); a --red run with two service containers can in theory hold longer. Only the wait
  # changes, not the lock.
  local lock_wait=$((MAX_TIMEOUT_SECS * 2 + 1800))
  step "waiting for the host-services lock $SVC_LOCK ($1)"
  flock -w "$lock_wait" 9 || die "another run holds $SVC_LOCK for more than $lock_wait s"
  SVC_LOCKED=1
  svc_check_isolation || die "the host services' isolation is not in place, see $LOG"
  svc_check_root || die "the instance root is not the dedicated tmpfs, see $LOG"
  svc_sweep || die "cannot remove what an earlier run left of the host services, see $LOG"

  printf '%s\n' "$TAG" >>"$SVC_REGISTRY" || die "cannot register this run in $SVC_REGISTRY"
  SVC_ACTIVE=1
  step "starting one-shot PostgreSQL ($SVC_PG_BIN) and Redis ($SVC_REDIS_BIN/redis-server) as $SVC_USER in $SVC_DIR"
  local d
  svc_sudo 30 install -d -o "$SVC_USER" -g "$SVC_GROUP" -m 0700 "$SVC_DIR" >>"$LOG" 2>&1 ||
    die "cannot create $SVC_DIR, see $LOG"
  for d in sock:0750 tmp:0700 vartmp:0700 shm:0700; do
    svc_sudo 30 install -d -o "$SVC_USER" -g "$SVC_GROUP" -m "${d#*:}" "$SVC_DIR/${d%%:*}" >>"$LOG" 2>&1 ||
      die "cannot create $SVC_DIR/${d%%:*}, see $LOG"
  done
  # The sandbox of every unit (initdb, postgres, redis-server and whatever they start): no network,
  # no IPC namespace of the host, /tmp, /var/tmp and /dev/shm inside the run directory on the
  # tmpfs, only that directory writable, the host's service configuration (Pigsty's passwords)
  # hidden, limits on memory and tasks, the system-service system calls only.
  local sandbox=(--quiet --collect "--uid=$SVC_USER" "--gid=$SVC_GROUP"
    -p NoNewPrivileges=yes -p PrivateNetwork=yes -p RestrictAddressFamilies=AF_UNIX -p IPAddressDeny=any
    -p PrivateIPC=yes -p RemoveIPC=yes -p PrivateDevices=yes -p ProtectSystem=strict -p ProtectHome=yes
    -p "ReadWritePaths=$SVC_DIR" -p TemporaryFileSystem=/run:ro
    -p "BindPaths=$SVC_DIR/tmp:/tmp $SVC_DIR/vartmp:/var/tmp $SVC_DIR/shm:/dev/shm"
    -p "InaccessiblePaths=-/Users -/data -/infra -/var/log -/var/lib/grafana -/var/lib/haproxy -/var/lib/docker -/var/lib/cloud -/var/lib/snapd -/var/lib/ubuntu-advantage -/var/lib/amazon -/etc/grafana -/etc/pg_exporter.yml -/etc/pgbouncer_exporter.yml -/etc/alertmanager.yml -/etc/nginx -/etc/postgresql -/etc/patroni -/etc/pgbouncer -/etc/vector -/etc/cloud -/etc/dnsmasq.conf -/etc/sudoers -/etc/sudoers.d"
    -p ProtectProc=invisible -p ProcSubset=pid -p ProtectKernelTunables=yes -p ProtectKernelModules=yes
    -p ProtectKernelLogs=yes -p ProtectControlGroups=yes -p ProtectClock=yes -p ProtectHostname=yes
    -p RestrictNamespaces=yes -p RestrictRealtime=yes -p RestrictSUIDSGID=yes -p LockPersonality=yes
    -p CapabilityBoundingSet= -p SystemCallArchitectures=native
    -p SystemCallFilter=@system-service -p SystemCallErrorNumber=EPERM
    -p MemoryMax=4G -p MemorySwapMax=0 -p TasksMax=512 -p UMask=0007
    -p "WorkingDirectory=$SVC_DIR" -p Environment=TZ=Etc/UTC -p Environment=LANG=en_US.utf8)
  local life=(-p "RuntimeMaxSec=$((TIMEOUT_SECS * 2 + 1800))" -p TimeoutStopSec=20s)

  SVC_PG_PASSWORD="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  printf '%s\n' "$SVC_PG_PASSWORD" | svc_sudo 120 systemd-run "${sandbox[@]}" --unit="$SVC_UNIT-initdb" --wait --pipe \
    -- /bin/sh -c "$SVC_INITDB_SH" sh "$SVC_DIR" "$SVC_PG_BIN" >>"$LOG" 2>&1 ||
    die "initdb of the one-shot PostgreSQL failed, see $LOG"
  svc_sudo 30 systemd-run "${sandbox[@]}" "${life[@]}" --unit="$SVC_UNIT-pg" \
    -- "$SVC_PG_BIN/postgres" -D "$SVC_DIR/pgdata" -c listen_addresses= -c "unix_socket_directories=$SVC_SOCK" \
    -c unix_socket_permissions=0770 -c log_min_error_statement=panic >>"$LOG" 2>&1 ||
    die "cannot start the one-shot PostgreSQL, see $LOG"
  local renamed=() c
  # CONFIG stays: the Redis rule tests read maxmemory-policy with CONFIG GET (as against the CI and
  # container Redis); protected settings (dir, dbfilename ...) cannot be changed at run time.
  for c in MIGRATE REPLICAOF SLAVEOF MODULE DEBUG SAVE BGSAVE BGREWRITEAOF SHUTDOWN FAILOVER SYNC PSYNC; do
    renamed+=(--rename-command "$c" '')
  done
  svc_sudo 30 systemd-run "${sandbox[@]}" "${life[@]}" --unit="$SVC_UNIT-redis" \
    -- "$SVC_REDIS_BIN/redis-server" --port 0 --unixsocket "$SVC_SOCK/redis.sock" --unixsocketperm 770 \
    --save '' --appendonly no --maxmemory 256mb --maxmemory-policy noeviction \
    --dir "$SVC_DIR" --logfile '' --daemonize no --enable-protected-configs no --enable-debug-command no \
    --enable-module-command no "${renamed[@]}" >>"$LOG" 2>&1 ||
    die "cannot start the one-shot Redis, see $LOG"
  svc_wait pg svc_pg_ready PostgreSQL
  svc_wait redis svc_redis_ready Redis
  # What the run gets: MIGRATE (disabled with the others) is unknown, the policy is noeviction.
  case "$(svc_as_user 10 "$SVC_REDIS_BIN/redis-cli" -s "$SVC_SOCK/redis.sock" MIGRATE 127.0.0.1 1 k 0 1 2>&1)" in
    *'unknown command'*) ;;
    *) die "the one-shot Redis still knows MIGRATE: its dangerous commands are not disabled" ;;
  esac
  case "$(svc_as_user 10 "$SVC_REDIS_BIN/redis-cli" -s "$SVC_SOCK/redis.sock" CONFIG GET maxmemory-policy 2>&1)" in
    *noeviction*) ;;
    *) die "the one-shot Redis does not run with maxmemory-policy noeviction" ;;
  esac

  printf '%s' "$EXT_PROXY_JS" >"$EXT_PROXY"
  chmod 0644 "$EXT_PROXY"
  EXT_RUN=(--network none --label couli.services=host --group-add "$gid"
    -v "$SVC_SOCK:/run/couli-services:ro"
    -v "$EXT_PROXY:/couli-services/proxy.cjs:ro"
    -e 'COULI_SERVICES_ROUTES=[[5432,"/run/couli-services/.s.PGSQL.5432"],[6379,"/run/couli-services/redis.sock"]]')
  EXT_WRAP=(bash -c "$EXT_WRAP_SH" couli-services)
  export TEST_PG_ADMIN_URL="postgres://postgres:$SVC_PG_PASSWORD@127.0.0.1:5432/postgres"
  export TEST_REDIS_URL='redis://127.0.0.1:6379/0'
  RESULT_EXTRA="$RESULT_EXTRA"$',\n  "services": "host-ephemeral"'
  step "host services ready: the run gets 127.0.0.1:5432 and 127.0.0.1:6379 through the socket proxy, no network"
}
# What a run writes may quote the one-shot password (a test printing a URL, a red report's failure
# message or test title): the log, red-check.json and every regular file under out/ have it
# replaced before the result (reports' sha256, red_tests) is derived from them, and again when the
# script ends. The password reaches node on stdin, never a command line; symbolic links, FIFOs
# and other special files are skipped, never opened.
svc_redact() {
  [ -n "${SVC_PG_PASSWORD:-}" ] || return 0
  printf '%s' "$SVC_PG_PASSWORD" | node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const secret = fs.readFileSync(0, "utf8");
    if (!/^[0-9a-f]{32}$/.test(secret)) throw new Error("unexpected one-shot password on stdin");
    const visit = (p) => {
      let st;
      try { st = fs.lstatSync(p); } catch (e) { if (e.code === "ENOENT") return; throw e; }
      if (st.isDirectory()) { for (const n of fs.readdirSync(p)) visit(path.join(p, n)); return; }
      if (!st.isFile()) return;
      const text = fs.readFileSync(p, "latin1");
      if (text.includes(secret)) fs.writeFileSync(p, text.split(secret).join("[one-shot password]"), "latin1");
    };
    for (const p of process.argv.slice(1)) visit(p);
  ' "$LOG" "$VDIR/red-check.json" "$VDIR/out" 2>>"$LOG"
}

if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  step "building image $IMAGE (pnpm $PNPM_VERSION, playwright $PLAYWRIGHT_VERSION)"
  docker build -t "$IMAGE" --build-arg "PNPM_VERSION=$PNPM_VERSION" \
    --build-arg "PLAYWRIGHT_VERSION=$PLAYWRIGHT_VERSION" --label "couli.verify=1" "$IMG_DIR" >>"$LOG" 2>&1 ||
    die "image build failed, see $LOG"
fi

store_ready() {
  docker volume inspect "$STORE_VOL" >/dev/null 2>&1 &&
    docker run --rm --network none -v "$STORE_VOL:/store:ro" "$IMAGE" test -f /store/.couli-fetch-ok >/dev/null 2>&1
}

if ! store_ready; then
  # One fetch per lockfile at a time; a second run waits for the first.
  mkdir -p "$RUNS/lock"
  waited=0
  while ! mkdir "$STORE_LOCK" 2>/dev/null; do
    [ "$waited" -lt 900 ] || die "another run holds $STORE_LOCK for more than 15 minutes"
    sleep 5
    waited=$((waited + 5))
  done
  store_locked=1
  if ! store_ready; then
    step "filling offline store $STORE_VOL (networked pnpm fetch; sees only the lockfile and pnpm-workspace.yaml)"
    docker volume create --label "couli.verify=1" "$STORE_VOL" >/dev/null
    docker run --rm --name "$FETCH_NAME" "${LABELS[@]}" "${HARDEN[@]}" "${TMPFS[@]}" \
      -v "$SRC/pnpm-lock.yaml:/in/pnpm-lock.yaml:ro" \
      -v "$SRC/pnpm-workspace.yaml:/in/pnpm-workspace.yaml:ro" \
      -v "$STORE_VOL:/store" \
      "$IMAGE" couli-verify-entrypoint fetch >>"$LOG" 2>&1 </dev/null ||
      die "pnpm fetch failed, see $LOG"
  fi
  rmdir "$STORE_LOCK" 2>/dev/null || true
  store_locked=0
fi

# Planning text at SPEC_REF for guards and tools tests: a single-commit bare
# snapshot, so the container sees neither the planning work tree nor its config.
SPEC_ARGS=()
if [ -f "$SRC/SPEC_REF" ]; then
  spec_ref="$(tr -d '[:space:]' <"$SRC/SPEC_REF")"
  spec_repo="${COULI_SPEC_REPO:-$PROJECTS/couli}"
  if [[ "$spec_ref" =~ ^[0-9a-f]{40}$ ]] && git -C "$spec_repo" cat-file -e "$spec_ref^{commit}" 2>/dev/null; then
    snap="$RUNS/spec-snapshots/$spec_ref.git"
    if [ ! -f "$snap/.couli-snapshot-ok" ]; then
      step "creating planning snapshot for SPEC_REF $spec_ref"
      rm -rf "$snap.tmp.$$"
      mkdir -p "$RUNS/spec-snapshots"
      git init -q --bare "$snap.tmp.$$" >>"$LOG" 2>&1
      git -C "$snap.tmp.$$" -c protocol.file.allow=always fetch -q --depth 1 "file://$(cd "$spec_repo" && pwd -P)" "$spec_ref" >>"$LOG" 2>&1 ||
        die "cannot snapshot the planning repository at $spec_ref, see $LOG"
      touch "$snap.tmp.$$/.couli-snapshot-ok"
      # A concurrent run may have finished the same snapshot first: keep theirs.
      if [ -e "$snap" ]; then rm -rf "$snap.tmp.$$"; else mv "$snap.tmp.$$" "$snap"; fi
    fi
    # The snapshot has no history, so "SPEC_REF is on the planning main" (规划/11 §5.3)
    # is checked here, against the real repository; only then does the snapshot get an
    # origin/main for the spec-ref guard inside the container to compare with.
    if ! git -C "$snap" rev-parse -q --verify refs/remotes/origin/main >/dev/null 2>&1; then
      if git -C "$spec_repo" merge-base --is-ancestor "$spec_ref" origin/main 2>/dev/null; then
        git -C "$snap" update-ref refs/remotes/origin/main "$spec_ref"
      else
        step "SPEC_REF $spec_ref is not on origin/main of $spec_repo: the spec-ref guard will fail"
      fi
    fi
    SPEC_ARGS=(-v "$snap:/spec:ro" -e COULI_SPEC_REPO=/spec)
  else
    step "SPEC_REF is not a commit of $spec_repo: /spec is not mounted"
  fi
fi

# The containers of --red and --tests (CT-06zzzzz: the same split and isolation). The groups of a
# plan (tools/ops/red-plan.ts) are split by the project's `database` flag into at most two
# containers (Codex review of F1-01j, S1): the groups that need PostgreSQL run in one with the
# one-shot PostgreSQL and Redis on the internal network; every other group (unit, browser) runs in
# another with no network at all and no database URL — also when the same run has both kinds.
# --red runs the entrypoint's red command with the trusted red reporter (and /spec when SPEC_REF
# resolves) and gets its plan as RED_PLAN; --tests runs the trusted inline TESTS_SH, mounts nothing
# but /src, /store and /out, and gets its plan as a file the host wrote in out/ before the
# container starts (round 2, S2: no plan in an argument or environment string — Linux limits one
# to 128 KiB; TESTS_SH reads it before any test code runs).
if [ "$SCRIPT" = red ] || [ "$SCRIPT" = tests ]; then
  # <1: groups with a database, 0: the others> <plan file> [<output file>]: the plan of those
  # groups, printed or (with an output file) written there, read-only; nothing when there is none.
  red_part() {
    node -e '
      const fs = require("node:fs");
      const [planFile, which, outFile] = process.argv.slice(1);
      const want = which === "1";
      const groups = JSON.parse(fs.readFileSync(planFile, "utf8")).groups.filter((g) => g.database === want);
      if (groups.length > 0) {
        const text = JSON.stringify({ groups });
        if (outFile === undefined) process.stdout.write(text);
        else fs.writeFileSync(outFile, text + "\n", { flag: "wx", mode: 0o444 });
      }
    ' "$2" "$1" ${3+"$3"}
  }
  # <container name> <plan: --red the plan itself, --tests its file in out/> <1: database network,
  # 0: no network>
  red_container() {
    local env=("${NODE_HEAP[@]}" "${VITEST_ENV[@]}" -e "PROP_SEED=$PROP_SEED_VALUE" -e "VERIFY_TIMEOUT_SECS=$TIMEOUT_SECS")
    [ "$SCRIPT" = tests ] || env+=(-e RED_PLAN)
    local plan_env="$2"
    [ -z "${PROP_RUNS:-}" ] || env+=(-e "PROP_RUNS=$PROP_RUNS")
    local net=(--network none)
    local wrap=()
    if [ "$3" = 1 ]; then
      net=(--network "$NET")
      env+=(-e TEST_PG_ADMIN_URL -e TEST_REDIS_URL)
      if [ "$HOST_SVC" = 1 ]; then
        net=("${EXT_RUN[@]}")
        wrap=("${EXT_WRAP[@]}")
      fi
    fi
    # --red: the red reporter (before the tmpfs) and /spec (after it), then the entrypoint.
    local reporter=(-v "$IMG_DIR/red-reporter.mjs:/red/red-reporter.mjs:ro")
    local spec=(${SPEC_ARGS[@]+"${SPEC_ARGS[@]}"})
    local cmd=(couli-verify-entrypoint red)
    if [ "$SCRIPT" = tests ]; then
      reporter=()
      spec=()
      plan_env=''
      cmd=(bash -c "$TESTS_SH" couli-tests "/out/${2##*/}")
    fi
    local red_rc=0
    RED_PLAN="$plan_env" svc_run docker run --rm --name "$1" "${LABELS[@]}" "${HARDEN[@]}" ${MEMORY_ARGS[@]+"${MEMORY_ARGS[@]}"} "${TMPFS[@]}" \
      "${net[@]}" \
      -v "$SRC:/src:ro" \
      -v "$STORE_VOL:/store:ro" \
      -v "$VDIR/out:/out" \
      ${reporter[@]+"${reporter[@]}"} \
      --tmpfs "/store/v10/projects:rw,nosuid,uid=1000,gid=1000,mode=0755" \
      ${spec[@]+"${spec[@]}"} \
      "${env[@]}" \
      "$IMAGE" ${wrap[@]+"${wrap[@]}"} "${cmd[@]}" >>"$LOG" 2>&1 </dev/null || red_rc=$?
    if [ "$SCRIPT" = tests ]; then
      [ "$red_rc" = 0 ] || die "the test run stopped before Vitest had a result (exit $red_rc), see $LOG"
    fi
    [ "$red_rc" = 0 ] || die "the red run did not produce its reports (exit $red_rc), see $LOG"
  }
fi

# CT-06zzzzzzzn (FU-SPEC-HANDBACK-TSC + FU-RED-TYPECHECK-NEW-SPEC, D10-3332 ⑥ / D10-3356): --red
# only. Vitest strips types, so a rule test with a TypeScript error can run red, be handed back and
# only fail `pnpm run typecheck` later. After red-check passed (and after the evidence shape check),
# the same snapshot (/src) is type-checked with `tsc -b test` in a container set up as the red run's
# offline group: the same image, `--network none`, the same hardening, memory limit and Node heap,
# its own copy and offline install (as the entrypoint's prepare_repo; *.tsbuildinfo excluded, so
# nothing is skipped), then the compiler under the same time limit as each red container
# (VERIFY_TIMEOUT_SECS, default and at most 3600 s; the install is outside it, as in the
# entrypoint). `pnpm run typecheck` (tsc -b, the test project included) took 219–231 s on the test
# machine (couli-ci2, 2026-11-27), so 3600 s leaves about 15 times that. Only the compiler writes
# to stdout (the host keeps it in typecheck.txt); the rest goes to stderr (the log). The exit code
# is the compiler's (124: time limit; 137: killed, e.g. by the memory limit; an install that fails
# exits with its own code and says so on stderr).
IFS= read -r -d '' TYPECHECK_SH <<'SH' || true
set -euo pipefail
limit="${VERIFY_TIMEOUT_SECS:?VERIFY_TIMEOUT_SECS is required}"
mkdir -p "$HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"
mkdir -p /work/repo
tar -C /src \
  --exclude=node_modules --exclude=.git --exclude=dist --exclude=.turbo --exclude=.tmp \
  --exclude='*.tsbuildinfo' \
  -cf - . | tar -C /work/repo -xf -
cd /work/repo
echo "[typecheck] pnpm install --offline --frozen-lockfile" >&2
irc=0
pnpm install --offline --frozen-lockfile --store-dir /store >&2 || irc=$?
if [ "$irc" -ne 0 ]; then
  echo "[typecheck] the offline install failed (exit ${irc}): the compiler did not run" >&2
  exit "$irc"
fi
echo "[typecheck] tsc --build --pretty false test (limit ${limit}s)" >&2
started=$(date +%s)
rc=0
timeout --signal=TERM --kill-after=10 "$limit" ./node_modules/.bin/tsc -b --pretty false test || rc=$?
elapsed=$(( $(date +%s) - started ))
# `timeout` reports 137 when the compiler ignored TERM and had to be killed.
if [ "$rc" -eq 137 ] && [ "$elapsed" -ge "$limit" ]; then rc=124; fi
echo "[typecheck] tsc exited ${rc} after ${elapsed}s" >&2
exit "$rc"
SH

# <compiler output> <exit code> <typecheck.json>: writes { exit_code, errors } (errors: every
# located diagnostic `path(line,col): error TSnnnn: message` in order, { file, line, col, code,
# message }; indented continuation lines join the message of the diagnostic above, never a new
# entry; a path under /work/repo/ is made repository-relative) and prints three lines: `ok` or
# `fail`, the number of located errors, then the log line. Any exit code other than 0 fails the
# run, located errors or not (rule test review r1 S1); so does exit 0 with a located error (fail
# closed). The output is
# written by the compiler over untrusted files: control characters never reach the log line.
red_typecheck_record() {
  node -e '
    const fs = require("node:fs");
    const [textFile, rcText, outFile] = process.argv.slice(1);
    const exitCode = Number(rcText);
    if (!Number.isInteger(exitCode)) throw new Error("bad exit code " + rcText);
    const text = fs.existsSync(textFile) ? fs.readFileSync(textFile, "utf8") : "";
    const located = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
    const globalRe = /^error (TS\d+): /;
    const errors = [];
    const globals = [];
    let last = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\x1b\[[0-9;]*m/g, "");
      const m = located.exec(line);
      if (m) {
        let file = m[1].replace(/\\/g, "/");
        if (file.startsWith("/work/repo/")) file = file.slice("/work/repo/".length);
        last = { file, line: Number(m[2]), col: Number(m[3]), code: m[4], message: m[5] };
        errors.push(last);
      } else if (last !== null && /^\s+\S/.test(line)) {
        last.message += "\n" + line.trim();
      } else {
        last = null;
        const g = globalRe.exec(line);
        if (g && !globals.includes(g[1])) globals.push(g[1]);
      }
    }
    fs.writeFileSync(outFile, JSON.stringify({ exit_code: exitCode, errors }, null, 2) + "\n");
    const clean = (s) => s.replace(/[\x00-\x1f\x7f]/g, "?");
    if (exitCode === 0 && errors.length === 0) {
      process.stdout.write("ok\n0\ntype check (tsc -b test): passed (exit 0)\n");
      process.exit(0);
    }
    const head = `red run rejected: the rule tests do not type-check (tsc -b test exit ${exitCode}`;
    let tail;
    if (errors.length > 0) {
      const shown = errors.slice(0, 20).map((e) => `${clean(e.file)}(${e.line},${e.col}) ${e.code}`);
      const more = errors.length > shown.length ? `; … ${errors.length - shown.length} more in result.json` : "";
      tail = `, ${errors.length} error(s)): ${shown.join("; ")}${more}`;
    } else {
      const why = exitCode === 124 ? "the time limit" : exitCode === 137 ? "killed, e.g. by the memory limit" : "no file location";
      const g = globals.length > 0 ? `; global: ${globals.join(", ")}` : "";
      tail = `, no located error: ${why}${g}; see the compiler output above)`;
    }
    process.stdout.write(`fail\n${errors.length}\n${head}${tail}\n`);
  ' "$1" "$2" "$3"
}

# --red, once red-check passed: the type check above; its output into the log, typecheck.json for
# result.json, one line with its outcome. Sets TC_OK (1 passed, 0 rejected) and TC_SUMMARY.
TC_OK=1
TC_SUMMARY=''
red_typecheck() {
  local out="$VDIR/typecheck.txt" tc_rc=0 record count
  step "type-checking the rule tests (tsc -b test) in $IMAGE, no network (limit ${TIMEOUT_SECS}s)"
  svc_run docker run --rm --name "$TYPECHECK_NAME" "${LABELS[@]}" "${HARDEN[@]}" ${MEMORY_ARGS[@]+"${MEMORY_ARGS[@]}"} "${TMPFS[@]}" \
    --network none \
    -v "$SRC:/src:ro" \
    -v "$STORE_VOL:/store:ro" \
    --tmpfs "/store/v10/projects:rw,nosuid,uid=1000,gid=1000,mode=0755" \
    "${NODE_HEAP[@]}" -e "VERIFY_TIMEOUT_SECS=$TIMEOUT_SECS" \
    "$IMAGE" bash -c "$TYPECHECK_SH" couli-typecheck >"$out" 2>>"$LOG" </dev/null || tc_rc=$?
  if [ "$SVC_RUN_TIMED_OUT" = 1 ]; then
    die "the type-check container exceeded the host-side limit of ${SVC_RUN_LIMIT}s (no result is written), see $LOG"
  fi
  cat "$out" >>"$LOG" 2>/dev/null || true
  record="$(red_typecheck_record "$out" "$tc_rc" "$VDIR/typecheck.json" 2>>"$LOG")" ||
    die "cannot record the type check of the rule tests (exit $tc_rc), see $LOG"
  count="$(printf '%s\n' "$record" | sed -n '2p')"
  TC_SUMMARY="$(printf '%s\n' "$record" | sed -n '3p')"
  [[ "$count" =~ ^[0-9]+$ ]] && [ -n "$TC_SUMMARY" ] ||
    die "cannot record the type check of the rule tests (exit $tc_rc), see $LOG"
  case "$(printf '%s\n' "$record" | sed -n '1p')" in
    ok) TC_OK=1 ;;
    fail) TC_OK=0 ;;
    *) die "cannot record the type check of the rule tests (exit $tc_rc), see $LOG" ;;
  esac
  if [ "$TC_OK" = 1 ]; then
    step "$TC_SUMMARY"
  else
    step "type check (tsc -b test): exit $tc_rc, $count located error(s)"
  fi
}

if [ "$SCRIPT" = red ]; then
  # Groups of the plan (tools/ops/red-plan.ts) in at most two containers (red_part, red_container
  # above): the integration groups with the one-shot services, the others with no network.
  printf '%s\n' "$RED_FILES" >"$VDIR/expected.txt"
  printf '%s\n' "$RED_PLAN" >"$VDIR/plan.json"
  mkdir -p "$VDIR/out"
  chmod 0777 "$VDIR/out"
  red_db_plan="$(red_part 1 "$VDIR/plan.json")"
  red_offline_plan="$(red_part 0 "$VDIR/plan.json")"
  if [ -n "$red_db_plan" ]; then
    if [ "$HOST_SVC" = 1 ]; then
      start_host_services 'integration rule tests'
      step "running the task's integration rule tests (red run) in $IMAGE, no network, host services (limit ${TIMEOUT_SECS}s)"
    else
      start_services 'integration rule tests'
      step "running the task's integration rule tests (red run) in $IMAGE on $NET (limit ${TIMEOUT_SECS}s)"
    fi
    red_container "$RED_DB_NAME" "$red_db_plan" 1
  fi
  if [ -n "$red_offline_plan" ]; then
    step "running the task's other rule tests (red run) in $IMAGE, no network (limit ${TIMEOUT_SECS}s)"
    red_container "$VERIFY_NAME" "$red_offline_plan" 0
  fi
  # Every group must have written its report (the red reporter, with failure causes).
  reports=''
  for name in $(node -e 'for (const g of JSON.parse(process.argv[1]).groups) console.log(g.name)' "$RED_PLAN"); do
    [ -f "$VDIR/out/$name.json" ] || die "the red run wrote no report for $name, see $LOG"
    reports="${reports:+$reports,}$VDIR/out/$name.json"
  done
  [ -n "$reports" ] || die "the red run wrote no report, see $LOG"
  rc=0
  # CT-06p: the base and the snapshot tree let red-check hold the rule-test files that existed at
  # the base to their new and changed tests only (the expected list above is unchanged). Without a
  # tree (a plain directory) every test of every expected file must be red, as before.
  red_base=()
  if [ -n "${tree:-}" ]; then red_base=(--cwd "$WT" --base "$BASE_ARG" --head-tree "$tree"); fi
  (cd "$TRUSTED" && node tools/guard/red-check.ts --task "$ID" --report "$reports" \
    --expected-list "$VDIR/expected.txt" ${red_base[@]+"${red_base[@]}"} --root /work/repo --json) \
    >"$VDIR/red-check.json" 2>>"$LOG" || rc=$?
  [ "$rc" = 0 ] || [ "$rc" = 1 ] || die "red-check failed to run (exit $rc), see $LOG"
  evidence_shape
  # CT-06zzzzzzzn: the type check only when red-check passed; otherwise the exit code stays
  # red-check's and nothing is compiled. The host services (integration groups) are done by now:
  # stopped first, so they are not idle through the compile and nothing is logged after its line.
  if [ "$rc" = 0 ]; then
    if [ "$SVC_ACTIVE" = 1 ]; then
      stop_host_services || die "the host services of this run could not be removed, see $LOG (no result is written)"
    fi
    red_typecheck
  else
    step "type check (tsc -b test): not run (red-check did not pass)"
  fi
  evidence_shape_report
  # A rejected type check fails the red run (exit 1, as a red-check rejection); its summary, naming
  # the files and TS codes, is the last line of the log.
  if [ "$rc" = 0 ] && [ "$TC_OK" != 1 ]; then
    step "$TC_SUMMARY"
    rc=1
  fi
  finish "$rc"
fi

# --tests inside its containers (CT-06zzzzz): first the plan file the host wrote in /out ($1; round
# 2, S2: never an argument or environment string), read whole and checked before anything else
# (plain names and relative paths, test files only); then the same copy and offline install as the
# entrypoint's prepare_repo, then per group `vitest run --config <config> --reporter=json` on the group's files in
# /work/repo/<dir>, the JSON report to /out/<group>.vitest-report.json, Vitest's exit code to
# /out/<group>.exit and its duration to /out/<group>.seconds. The groups of one container share one
# time limit (what is left of VERIFY_TIMEOUT_SECS); past it a group records 124. The test outcome
# is not this script's exit code; any other failure exits non-zero. The host judges the reports.
IFS= read -r -d '' TESTS_SH <<'SH' || true
set -euo pipefail
limit="${VERIFY_TIMEOUT_SECS:?VERIFY_TIMEOUT_SECS is required}"
mkdir -p "$HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"
[ -d /out ] && [ -w /out ] || { echo "[tests] /out is not mounted writable" >&2; exit 2; }
plain() { # a repository-relative path without `..`, not starting with / or -
  [[ "$1" =~ ^[A-Za-z0-9_./@-]+$ ]] && [[ "$1" != *..* ]] && [[ "$1" != /* ]] && [[ "$1" != -* ]]
}
plan_file="${1:-}"
[[ "$plan_file" =~ ^/out/tests-plan\.[a-z]+\.json$ ]] && [ -f "$plan_file" ] && [ ! -L "$plan_file" ] ||
  { echo "[tests] no plan file in /out" >&2; exit 2; }
plan_lines="$(node -e '
  const plan = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  const ok = (s) => typeof s === "string" && /^[A-Za-z0-9_.\/@-]+$/.test(s) && !s.includes("..");
  if (!Array.isArray(plan.groups) || plan.groups.length === 0) throw new Error("no groups");
  for (const g of plan.groups) {
    if (!Array.isArray(g.files) || g.files.length === 0) throw new Error("no files");
    if (![g.name, g.dir, g.config, ...g.files].every(ok)) throw new Error("bad plan entry");
    console.log([g.name, g.dir, g.config, ...g.files].join(" "));
  }
' "$plan_file")" || { echo "[tests] the plan file $plan_file is invalid" >&2; exit 2; }
while read -r -a words; do
  [ "${#words[@]}" -ge 4 ] || { echo "[tests] a plan group without files" >&2; exit 2; }
  [[ "${words[0]}" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { echo "[tests] not a plain group name: ${words[0]}" >&2; exit 2; }
  for w in "${words[@]:1}"; do
    plain "$w" || { echo "[tests] not a plain relative path: $w" >&2; exit 2; }
  done
  for f in "${words[@]:3}"; do
    [[ "$f" =~ \.test\.tsx?$ ]] || { echo "[tests] not a test file: $f" >&2; exit 2; }
  done
done <<<"$plan_lines"
mkdir -p /work/repo
tar -C /src \
  --exclude=node_modules --exclude=.git --exclude=dist --exclude=.turbo --exclude=.tmp \
  --exclude='*.tsbuildinfo' \
  -cf - . | tar -C /work/repo -xf -
cd /work/repo
echo "[tests] pnpm install --offline --frozen-lockfile"
pnpm install --offline --frozen-lockfile --store-dir /store
started=$(date +%s)
while read -r -a words; do
  name="${words[0]}"
  dir="${words[1]}"
  config="${words[2]}"
  files=("${words[@]:3}")
  left=$(( limit - ($(date +%s) - started) ))
  g_started=$(date +%s)
  rc=0
  if [ "$left" -le 0 ]; then
    echo "[tests] ${name}: no time left (limit ${limit}s)"
    rc=124
  else
    echo "[tests] ${name}: vitest run --config ${config} in ${dir} (${left}s left): ${files[*]}"
    (cd "/work/repo/$dir" && timeout --signal=TERM --kill-after=10 "$left" pnpm exec vitest run \
      --config "$config" --reporter=json --outputFile="/out/${name}.vitest-report.json" \
      "${files[@]}" </dev/null) || rc=$?
  fi
  elapsed=$(( $(date +%s) - g_started ))
  if [ "$rc" -eq 137 ] && [ "$elapsed" -ge "$left" ]; then rc=124; fi
  echo "$rc" >"/out/${name}.exit"
  echo "$elapsed" >"/out/${name}.seconds"
  echo "[tests] ${name} exited ${rc} after ${elapsed}s (the report decides red or green)"
done <<<"$plan_lines"
SH

# --tests, after its containers: the host services go first (their password is replaced in the
# log and out/), then the trusted tests-report.ts judges what the containers left in out/. Exit 2
# (an untrustworthy out/ file, the time limit, Vitest failing with nothing red in its report) stops
# the run without tests.json; 0 / 1 write tests.json (the summary with commit, tree and the paths
# as given; written aside and renamed) and end with the closing line. Red: the red tests and the
# load-error files, cleaned by tests-report, on stdout and in the log. Never result.json.
tests_judge() {
  local summary="$VDIR/tests-summary.json.tmp" errs="$VDIR/tests-report.err.tmp" rr=0 why counts
  local json="$VDIR/tests.json"
  if [ "$SVC_ACTIVE" = 1 ]; then
    stop_host_services || die "the host services of this run could not be removed, see $LOG (no tests.json is written)"
  fi
  if [ "$HOST_SVC" = 1 ]; then
    svc_redact || die "cannot remove the one-shot password from the run's log and reports (no tests.json is written)"
  fi
  (cd "$TRUSTED" && node tools/ops/tests-report.ts --plan "$VDIR/plan.json" --out "$VDIR/out" \
    --root /work/repo) >"$summary" 2>"$errs" || rr=$?
  if [ "$rr" != 0 ] && [ "$rr" != 1 ]; then
    # Its message may quote what the tests wrote: control characters out, short.
    why="$(head -n 5 "$errs" 2>/dev/null | LC_ALL=C tr -d '\000-\011\013-\037\177' | cut -c1-500 || true)"
    rm -f "$summary" "$errs"
    die "tests-report rejected what the test run left in out/ (exit $rr): $why"
  fi
  counts="$(node -e '
    const fs = require("node:fs");
    const [summaryFile, out, commit, tree, ...paths] = process.argv.slice(1);
    const s = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
    const doc = { ...s, commit, tree, paths };
    fs.writeFileSync(`${out}.tmp`, JSON.stringify(doc, null, 2) + "\n");
    fs.renameSync(`${out}.tmp`, out);
    process.stdout.write(`${s.status}: ${s.files} file(s), ${s.tests} test(s)`);
  ' "$summary" "$json" "$head" "$TESTS_TREE" ${TESTS_PATHS[@]+"${TESTS_PATHS[@]}"})" ||
    die "cannot write $json"
  step "tests $counts (tests-report exit $rr; $json)"
  if [ "$rr" = 1 ]; then
    cat "$errs" >>"$LOG"
    log "verify-container: tests red (see $json):"
    cat "$errs"
  fi
  rm -f "$summary" "$errs"
  rm -rf "$SRC"
  log "verify-container: $ID run $N ($MODE, tests) exit $rr ($counts); log: $LOG; summary: $json"
  exit "$rr"
}

if [ "$SCRIPT" = tests ]; then
  # The plan of the trusted red-plan.ts (tests-projects.json) in at most two containers (red_part,
  # red_container above). The containers (uid 1000) write out/ as "other": 1733 as for --related.
  # files.txt and plan.json are in VDIR since it was made. Each container's part of the plan goes
  # to a read-only file in out/ before any container starts (group names are plain words, so
  # these names are not those of a group's files).
  mkdir -p "$VDIR/out"
  chmod 1733 "$VDIR/out"
  tests_db_plan="$VDIR/out/tests-plan.database.json"
  tests_offline_plan="$VDIR/out/tests-plan.offline.json"
  red_part 1 "$VDIR/plan.json" "$tests_db_plan" || die "cannot write $tests_db_plan"
  red_part 0 "$VDIR/plan.json" "$tests_offline_plan" || die "cannot write $tests_offline_plan"
  [ -f "$tests_db_plan" ] || tests_db_plan=''
  [ -f "$tests_offline_plan" ] || tests_offline_plan=''
  if [ -n "$tests_db_plan" ]; then
    if [ "$HOST_SVC" = 1 ]; then
      start_host_services 'integration tests (--tests)'
      step "running the integration test groups (--tests) in $IMAGE, no network, host services (limit ${TIMEOUT_SECS}s)"
    else
      start_services 'integration tests (--tests)'
      step "running the integration test groups (--tests) in $IMAGE on $NET (limit ${TIMEOUT_SECS}s)"
    fi
    red_container "$RED_DB_NAME" "$tests_db_plan" 1
  fi
  if [ -n "$tests_offline_plan" ]; then
    step "running the other test groups (--tests) in $IMAGE, no network (limit ${TIMEOUT_SECS}s)"
    red_container "$VERIFY_NAME" "$tests_offline_plan" 0
  fi
  tests_judge
fi

if [ "$SCRIPT" = browser ]; then
  # The browser projects only, no network at all: Vitest serves the browser tests and Chromium
  # loads them on the container's loopback; the build smoke serves its builds there too. The
  # output directory takes the screenshots and the reports.
  # The container runs as uid 1000 (node), which is not the owner of the directory on a Linux
  # host: it needs write and search permission as "other". 1733 gives it exactly that (no
  # listing, and the sticky bit keeps it from removing what it did not create); the owner keeps
  # full access to read the results.
  mkdir -p "$VDIR/out"
  chmod 1733 "$VDIR/out"
  step "running the browser tests ($BROWSER_PROJECTS) in $IMAGE (no network, limit ${TIMEOUT_SECS}s)"
  BROWSER_ENV=("${NODE_HEAP[@]}" "${VITEST_ENV[@]}" -e "PROP_SEED=$PROP_SEED_VALUE" -e "VERIFY_TIMEOUT_SECS=$TIMEOUT_SECS"
    -e "BROWSER_PROJECTS=$BROWSER_PROJECTS")
  [ -z "${PROP_RUNS:-}" ] || BROWSER_ENV+=(-e "PROP_RUNS=$PROP_RUNS")
  rc=0
  docker run --rm --name "$VERIFY_NAME" "${LABELS[@]}" "${HARDEN[@]}" ${MEMORY_ARGS[@]+"${MEMORY_ARGS[@]}"} "${TMPFS[@]}" \
    --network none \
    -v "$SRC:/src:ro" \
    -v "$STORE_VOL:/store:ro" \
    -v "$VDIR/out:/out" \
    "${BROWSER_TMP[@]}" \
    --tmpfs "/store/v10/projects:rw,nosuid,uid=1000,gid=1000,mode=0755" \
    "${BROWSER_ENV[@]}" \
    "$IMAGE" couli-verify-entrypoint browser >>"$LOG" 2>&1 </dev/null || rc=$?
  # The run exists to export screenshots for the design comparison: a green run that exported
  # none (no test called page.screenshot, or the export directory was not used) fails.
  shots="$( (find "$VDIR/out/screenshots" -type f -name '*.png' 2>/dev/null || true) | wc -l | tr -d ' ')"
  # The build smoke writes smoke-<entry>.png at the top of the directory; Vitest browser mode
  # writes below a directory per test file.
  smoke_shots="$( (find "$VDIR/out/screenshots" -maxdepth 1 -type f -name 'smoke-*.png' 2>/dev/null || true) | wc -l | tr -d ' ')"
  step "browser tests exited $rc; screenshots exported: $shots (browser tests $((shots - smoke_shots)), build smoke $smoke_shots; $VDIR/out/screenshots)"
  # D10-3369: the screenshot comparison report the entrypoint exported (test/.tmp/visual-baseline/
  # of the run: summary-<name>.json at its top, actual and diff images below) is counted for the
  # log and result.json only; it never changes the exit code. No directory (or a link): 0 and 0.
  # The log line carries no other number than the two counts (the rule tests read them from it).
  vb_dir="$VDIR/out/visual-baseline"
  vb_files=0
  vb_summaries=0
  if [ -d "$vb_dir" ] && [ ! -L "$vb_dir" ]; then
    vb_files="$( (find "$vb_dir" -type f 2>/dev/null || true) | wc -l | tr -d ' ')"
    vb_summaries="$( (find "$vb_dir" -maxdepth 1 -type f -name 'summary-*.json' 2>/dev/null || true) | wc -l | tr -d ' ')"
  fi
  step "visual-baseline exported: $vb_files files, $vb_summaries summaries (out/visual-baseline)"
  RESULT_EXTRA+=$',\n  "visual_baseline": { "files": '"$vb_files"', "summaries": '"$vb_summaries"' }'
  if [ "$rc" = 0 ] && [ "$shots" = 0 ]; then
    step "no screenshot was exported to out/screenshots: the browser run counts as failed (exit 1)"
    log "verify-container: no screenshot was exported to $VDIR/out/screenshots"
    rc=1
  fi
  finish "$rc"
fi

# --related inside the --fast container (CT-06zzzzv): the same copy and offline install as the
# entrypoint's prepare_repo, then `vitest related` of the unit project in test/ on the source files
# given as arguments (checked again here), its JSON report to /out/vitest-report.json. The test
# outcome is not this script's exit code: Vitest's exit code goes to /out/vitest.exit and its
# duration to /out/vitest.seconds; the host judges the report. Any other failure exits non-zero.
IFS= read -r -d '' RELATED_SH <<'SH' || true
set -euo pipefail
limit="${VERIFY_TIMEOUT_SECS:?VERIFY_TIMEOUT_SECS is required}"
mkdir -p "$HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"
[ -d /out ] && [ -w /out ] || { echo "[related] /out is not mounted writable" >&2; exit 2; }
files=()
for f in "$@"; do
  if ! [[ "$f" =~ ^[A-Za-z0-9_./@-]+$ ]] || [[ "$f" == *..* ]] || [[ "$f" == /* ]]; then
    echo "[related] not a plain relative path: $f" >&2
    exit 2
  fi
  files+=("../$f")
done
[ "${#files[@]}" -gt 0 ] || { echo "[related] no source file given" >&2; exit 2; }
mkdir -p /work/repo
tar -C /src \
  --exclude=node_modules --exclude=.git --exclude=dist --exclude=.turbo --exclude=.tmp \
  --exclude='*.tsbuildinfo' \
  -cf - . | tar -C /work/repo -xf -
cd /work/repo
echo "[related] pnpm install --offline --frozen-lockfile"
pnpm install --offline --frozen-lockfile --store-dir /store
cd /work/repo/test
echo "[related] vitest related --config vitest.config.ts (limit ${limit}s): $*"
started=$(date +%s)
rc=0
timeout --signal=TERM --kill-after=10 "$limit" pnpm exec vitest related "${files[@]}" \
  --config vitest.config.ts --run --passWithNoTests \
  --reporter=json --outputFile=/out/vitest-report.json || rc=$?
elapsed=$(( $(date +%s) - started ))
if [ "$rc" -eq 137 ] && [ "$elapsed" -ge "$limit" ]; then rc=124; fi
echo "$rc" >/out/vitest.exit
echo "$elapsed" >/out/vitest.seconds
echo "[related] vitest related exited ${rc} after ${elapsed}s (the report decides red or green)"
SH

# --fast-part inside the --fast container (CT-06zzzzzzzb, D10-2503): the commands ($@,
# the trusted steps, checked again here) one by one after the same copy and offline install as
# the entrypoint's prepare_repo, under one VERIFY_TIMEOUT_SECS for all of them (as the entrypoint's
# limit on `pnpm run verify:fast`). The first step that exits non-zero ends the run with its exit
# code and no later step starts (the same as ` && `); past the limit the exit code is 124. Each
# step gets a line before and after it in the log ("[step] <UTC> start <i>/<n>: <command>",
# "[step] <UTC> end <i>/<n>: exit <code> after <s>s: <command>") and a line in /out/steps.tsv
# (index, UTC start, UTC end, exit code) that the host reads back (fast_steps_record); the exit
# code of the part stays the container's.
IFS= read -r -d '' FAST_STEPS_SH <<'SH' || true
set -euo pipefail
limit="${VERIFY_TIMEOUT_SECS:?VERIFY_TIMEOUT_SECS is required}"
mkdir -p "$HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"
[ -d /out ] && [ -w /out ] || { echo "[step] /out is not mounted writable" >&2; exit 2; }
[ "$#" -gt 0 ] || { echo "[step] no step given" >&2; exit 2; }
re="^[A-Za-z0-9_./@=:,+%'!-]+( [A-Za-z0-9_./@=:,+%'!-]+)*\$"
for cmd in "$@"; do
  [[ "$cmd" =~ $re ]] || { echo "[step] unexpected command: $cmd" >&2; exit 2; }
done
record=/out/steps.tsv
: >"$record"
utc() { date -u '+%Y-%m-%dT%H:%M:%SZ'; }
mkdir -p /work/repo
tar -C /src \
  --exclude=node_modules --exclude=.git --exclude=dist --exclude=.turbo --exclude=.tmp \
  --exclude='*.tsbuildinfo' \
  -cf - . | tar -C /work/repo -xf -
cd /work/repo
echo "[step] pnpm install --offline --frozen-lockfile"
pnpm install --offline --frozen-lockfile --store-dir /store
total=$#
started=$(date +%s)
deadline=$((started + limit))
rc=0
i=0
for cmd in "$@"; do
  i=$((i + 1))
  left=$((deadline - $(date +%s)))
  if [ "$left" -le 0 ]; then
    echo "[step] $(utc) no time left for step ${i}/${total} (limit ${limit}s): ${cmd}"
    rc=124
    break
  fi
  s_at="$(utc)"
  s=$(date +%s)
  echo "[step] ${s_at} start ${i}/${total}: ${cmd}"
  s_rc=0
  timeout --signal=TERM --kill-after=10 "$left" bash -c "$cmd" </dev/null || s_rc=$?
  e=$(date +%s)
  f_at="$(utc)"
  # `timeout` reports 137 when the command ignored TERM and had to be killed.
  if [ "$s_rc" -eq 137 ] && [ $((e - s)) -ge "$left" ]; then s_rc=124; fi
  printf '%s\t%s\t%s\t%s\n' "$i" "$s_at" "$f_at" "$s_rc" >>"$record"
  echo "[step] ${f_at} end ${i}/${total}: exit ${s_rc} after $((e - s))s: ${cmd}"
  if [ "$s_rc" -ne 0 ]; then
    rc="$s_rc"
    break
  fi
done
echo "[step] exited ${rc} after $(( $(date +%s) - started ))s"
exit "$rc"
SH

if [ "$SCRIPT" = 'verify:fast' ] || [ "$SCRIPT" = related ] || [ "$SCRIPT" = fast-part ]; then
  # verify:fast connects to no database and no network (规划/11 §4.1): no PostgreSQL, no
  # Redis, no network at all. --related runs in the same container (CT-06zzzzv), with its output
  # directory and its own command instead of the entrypoint. --fast-part (CT-06zzzzzzzb) runs
  # FAST_STEPS_SH, which records the steps in out/.
  FAST_ENV=("${NODE_HEAP[@]}" "${VITEST_ENV[@]}" -e "PROP_SEED=$PROP_SEED_VALUE" -e "VERIFY_TIMEOUT_SECS=$TIMEOUT_SECS")
  FAST_OUT=()
  if [ "$SCRIPT" = related ]; then
    # As for --browser: the container (uid 1000) writes as "other", the owner reads the results.
    mkdir -p "$VDIR/out"
    chmod 1733 "$VDIR/out"
    printf '%s\n' "$RELATED_SOURCES" >"$VDIR/sources.txt"
    FAST_OUT=(-v "$VDIR/out:/out")
    FAST_CMD=(bash -c "$RELATED_SH" couli-related)
    while IFS= read -r f; do FAST_CMD+=("$f"); done <<<"$RELATED_SOURCES"
    step "running vitest related (test/vitest.config.ts) on $(printf '%s\n' "$RELATED_SOURCES" | grep -c '') source file(s) against $BASE_ARG in $IMAGE (no network, limit ${TIMEOUT_SECS}s)"
  elif [ "$SCRIPT" = fast-part ]; then
    mkdir -p "$VDIR/out"
    chmod 1733 "$VDIR/out"
    FAST_OUT=(-v "$VDIR/out:/out")
    FAST_CMD=(bash -c "$FAST_STEPS_SH" couli-fast-steps "${STEP_CMDS[@]}")
    step "running verify:fast part $FAST_PART (${#STEP_CMDS[@]} step(s) of the trusted ci.yml) in $IMAGE (no network, limit ${TIMEOUT_SECS}s)"
  else
    FAST_ENV+=(-e "VERIFY_SCRIPT=verify:fast")
    FAST_CMD=(couli-verify-entrypoint verify)
    step "running pnpm run verify:fast in $IMAGE (no network, limit ${TIMEOUT_SECS}s)"
  fi
  [ -z "${PROP_RUNS:-}" ] || FAST_ENV+=(-e "PROP_RUNS=$PROP_RUNS")
  slot_check 'the verify container'
  rc=0
  docker run --rm --name "$VERIFY_NAME" "${LABELS[@]}" ${SLOT_LABEL[@]+"${SLOT_LABEL[@]}"} "${HARDEN[@]}" ${MEMORY_ARGS[@]+"${MEMORY_ARGS[@]}"} "${TMPFS[@]}" \
    --network none \
    -v "$SRC:/src:ro" \
    -v "$STORE_VOL:/store:ro" \
    ${FAST_OUT[@]+"${FAST_OUT[@]}"} \
    --tmpfs "/store/v10/projects:rw,nosuid,uid=1000,gid=1000,mode=0755" \
    ${SPEC_ARGS[@]+"${SPEC_ARGS[@]}"} \
    "${FAST_ENV[@]}" \
    "$IMAGE" "${FAST_CMD[@]}" >>"$LOG" 2>&1 </dev/null || rc=$?
  if [ "$SCRIPT" = related ]; then related_judge "$rc"; fi
  finish "$rc"
fi

# --int-shard inside its container (CT-06zzzzzzza): the command ($1, from the trusted root's ci.yml,
# checked again here) after the same copy and offline install as the entrypoint's prepare_repo,
# under VERIFY_TIMEOUT_SECS, with Vitest's JSON reporter added after `--` (relative outputFile:
# each package writes its report in its own directory). Every report is then copied to
# /out/<package dir, / as ->.vitest-report.json. Exit code = the command's (124 = time limit); the
# host (int_shard_record) turns an exit 0 with a package's report missing from /out into exit 2.
IFS= read -r -d '' INT_SHARD_SH <<'SH' || true
set -euo pipefail
limit="${VERIFY_TIMEOUT_SECS:?VERIFY_TIMEOUT_SECS is required}"
mkdir -p "$HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_CONFIG_HOME" "$XDG_DATA_HOME"
[ -d /out ] && [ -w /out ] || { echo "[int-shard] /out is not mounted writable" >&2; exit 2; }
cmd="${1:-}"
re="^pnpm test:int( [A-Za-z0-9_./@=:'!-]+)*\$"
[[ "$cmd" =~ $re ]] || { echo "[int-shard] unexpected command: $cmd" >&2; exit 2; }
report='.int-shard.vitest-report.json'
reporter="--reporter=default --reporter=json --outputFile.json=$report"
case " $cmd " in
  *" -- "*) full="$cmd $reporter" ;;
  *) full="$cmd -- $reporter" ;;
esac
mkdir -p /work/repo
tar -C /src \
  --exclude=node_modules --exclude=.git --exclude=dist --exclude=.turbo --exclude=.tmp \
  --exclude='*.tsbuildinfo' \
  -cf - . | tar -C /work/repo -xf -
cd /work/repo
echo "[int-shard] pnpm install --offline --frozen-lockfile"
pnpm install --offline --frozen-lockfile --store-dir /store
echo "[int-shard] ${full} (limit ${limit}s)"
started=$(date +%s)
rc=0
timeout --signal=TERM --kill-after=10 "$limit" bash -c "$full" </dev/null || rc=$?
elapsed=$(( $(date +%s) - started ))
if [ "$rc" -eq 137 ] && [ "$elapsed" -ge "$limit" ]; then rc=124; fi
while IFS= read -r f; do
  dir="${f#./}"
  dir="${dir%/$report}"
  # A failed copy leaves the report missing in /out: the host records that (exit 2 after exit 0).
  cp "$f" "/out/$(printf '%s' "$dir" | tr '/' '-').vitest-report.json" ||
    echo "[int-shard] cannot copy $f to /out" >&2
done < <(find . -name node_modules -prune -o -type f -name "$report" -print 2>/dev/null || true)
echo "[int-shard] exited ${rc} after ${elapsed}s"
exit "$rc"
SH

if [ "$SCRIPT" = int-shard ]; then
  # The number of test:int files of the snapshot, counted by trusted code before anything runs.
  INT_FILES_TOTAL="$(cd "$TRUSTED" && node tools/ci/int-shards.ts --count-int-files "$SRC" | node -e '
    const doc = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (!Number.isInteger(doc.int_files_total) || doc.int_files_total < 0) throw new Error("int_files_total");
    process.stdout.write(String(doc.int_files_total));
  ')" || die "cannot count the test:int files of the snapshot (tools/ci/int-shards.ts --count-int-files)"
  # The container (uid 1000) writes out/ as "other" (as for --browser).
  mkdir -p "$VDIR/out"
  chmod 1733 "$VDIR/out"
  INT_NET=(--network "$NET")
  slot_check 'the services'
  if [ "$HOST_SVC" = 1 ]; then
    start_host_services "test:int segment $INT_SHARD"
    INT_NET=("${EXT_RUN[@]}")
  else
    start_services "test:int segment $INT_SHARD"
  fi
  step "running test:int segment $INT_SHARD ($INT_SHARD_CMD; $INT_FILES_TOTAL test:int file(s) in the tree) in $IMAGE (limit ${TIMEOUT_SECS}s)"
  INT_ENV=("${NODE_HEAP[@]}" "${VITEST_ENV[@]}" -e TEST_PG_ADMIN_URL -e TEST_REDIS_URL
    -e "PROP_SEED=$PROP_SEED_VALUE" -e "VERIFY_TIMEOUT_SECS=$TIMEOUT_SECS")
  [ -z "${PROP_RUNS:-}" ] || INT_ENV+=(-e "PROP_RUNS=$PROP_RUNS")
  slot_check 'the verify container'
  rc=0
  svc_run docker run --rm --name "$VERIFY_NAME" "${LABELS[@]}" ${SLOT_LABEL[@]+"${SLOT_LABEL[@]}"} "${HARDEN[@]}" ${MEMORY_ARGS[@]+"${MEMORY_ARGS[@]}"} "${TMPFS[@]}" \
    "${INT_NET[@]}" \
    -v "$SRC:/src:ro" \
    -v "$STORE_VOL:/store:ro" \
    -v "$VDIR/out:/out" \
    --tmpfs "/store/v10/projects:rw,nosuid,uid=1000,gid=1000,mode=0755" \
    ${SPEC_ARGS[@]+"${SPEC_ARGS[@]}"} \
    "${INT_ENV[@]}" \
    "$IMAGE" ${EXT_WRAP[@]+"${EXT_WRAP[@]}"} bash -c "$INT_SHARD_SH" couli-int-shard "$INT_SHARD_CMD" >>"$LOG" 2>&1 </dev/null || rc=$?
  finish "$rc"
fi

VERIFY_NET=(--network "$NET")
slot_check 'the services'
if [ "$HOST_SVC" = 1 ]; then
  start_host_services 'pnpm verify'
  VERIFY_NET=("${EXT_RUN[@]}")
else
  start_services 'pnpm verify'
fi

step "running pnpm verify in $IMAGE (limit ${TIMEOUT_SECS}s)"
ENV_ARGS=("${NODE_HEAP[@]}" "${VITEST_ENV[@]}" -e TEST_PG_ADMIN_URL -e TEST_REDIS_URL
  -e "PROP_SEED=$PROP_SEED_VALUE" -e "VERIFY_TIMEOUT_SECS=$TIMEOUT_SECS")
[ -z "${PROP_RUNS:-}" ] || ENV_ARGS+=(-e "PROP_RUNS=$PROP_RUNS")
slot_check 'the verify container'
rc=0
svc_run docker run --rm --name "$VERIFY_NAME" "${LABELS[@]}" ${SLOT_LABEL[@]+"${SLOT_LABEL[@]}"} "${HARDEN[@]}" ${MEMORY_ARGS[@]+"${MEMORY_ARGS[@]}"} "${TMPFS[@]}" \
  "${VERIFY_NET[@]}" \
  -v "$SRC:/src:ro" \
  -v "$STORE_VOL:/store:ro" \
  "${BROWSER_TMP[@]}" \
  --tmpfs "/store/v10/projects:rw,nosuid,uid=1000,gid=1000,mode=0755" \
  ${SPEC_ARGS[@]+"${SPEC_ARGS[@]}"} \
  "${ENV_ARGS[@]}" \
  "$IMAGE" ${EXT_WRAP[@]+"${EXT_WRAP[@]}"} couli-verify-entrypoint verify >>"$LOG" 2>&1 </dev/null || rc=$?

finish "$rc"
