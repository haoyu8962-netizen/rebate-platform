// Which protected-path hits a pull request may carry (规划/11 §4.4; owner decision 2026-12-25,
// 规划/11 §7.3 row 18: the approval label is gone). The one implementation: the `protected-paths`
// workflow embeds this file verbatim between its BEGIN / END declared-release.mjs marker lines
// (kept identical by `node tools/guard/protected-sync.ts`); guard-git (tools/guard/run.ts) and
// evidence-check (tools/ci/evidence-check.ts) import it from their base checkout. It has no
// imports, no network and no file access: the workflow runs it on the runner's own node, with no
// checkout and no install. Types: declared-release.d.mts.
//
// A hit is released when
//   - the branch is task/<id> and the ledger ops/tasks/<id>.yaml AT THE HEAD declares the path: in
//     `protected_paths` (an exact path, or <dir>/<dir>/** for classes 2 and 3), or, for a modified
//     class 1 file, as the `file` of a modify_existing entry (evidence-check holds the change to
//     the declared blocks). .gitleaks.toml also needs `owner_approval: <id>`, an entry that is already
//     in ops/approvals.yaml AT THE BASE, granted, and has `files: ['.gitleaks.toml']`: loosening the secret scan
//     stays the owner's decision, and a pull request cannot bring its own approval. pnpm-lock.yaml
//     is never released: only a task of type deps may change it (no hit is raised for one);
//   - or, on any branch, its content speaks for itself: ops/approvals.yaml only gains lines at its
//     end; SPEC_REF goes from one commit id to another; or, on fix/migration-<NNNN>-collision, a
//     migration <NNNN>_* is renamed with its content unchanged (evidence-check verifies the rest
//     of that hotfix, ops/approvals.yaml id 32).
// Everything else fails: open a task that names the path. A ledger that is done or void on the base
// declares nothing any more: later work takes a new id, so its declaration is in its own diff.
export const APPROVALS_FILE = 'ops/approvals.yaml';
export const SPEC_REF_FILE = 'SPEC_REF';
export const OWNER_ONLY_FILES = ['.gitleaks.toml'];
export const DEPS_ONLY_FILES = ['pnpm-lock.yaml'];

/** A scalar of the ledger's own block style: quotes and a trailing comment removed. */
function scalar(text) {
  const t = text.trim();
  const quoted = /^'([^']*)'\s*(?:#.*)?$/.exec(t) ?? /^"([^"\\]*)"\s*(?:#.*)?$/.exec(t);
  return quoted ? quoted[1] : t.replace(/\s+#.*$/, '');
}

/** The indented lines under the top-level key `key:` of a ledger, comments and blanks left out. */
function blockOf(text, key) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.replace(/\s+(?:#.*)?$/, '') === key + ':');
  if (start < 0) return [];
  const out = [];
  for (const line of lines.slice(start + 1)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (!/^\s/.test(line)) break;
    out.push(line);
  }
  return out;
}

/** Why an entry of `protected_paths` is refused, or null: an exact path or <dir>/<dir>/**. */
export function protectedEntryProblem(entry) {
  const dir = entry.endsWith('/**') ? entry.slice(0, -3) : null;
  const literal = dir ?? entry;
  if (literal === '' || /[*?{}[\]!\\]/.test(literal)) {
    return 'must be an exact path or a directory followed by /**';
  }
  if (
    literal.startsWith('/') ||
    literal.split('/').some((s) => s === '' || s === '.' || s === '..')
  ) {
    return 'must be a repository-relative path';
  }
  if (dir !== null && !dir.includes('/')) {
    return 'is too wide: name a directory at least two levels deep, or the files';
  }
  return null;
}

/** What a ledger declares; `text` null (no ledger) declares nothing. */
export function declarationsOf(text) {
  if (text === null) return { id: null, status: null, paths: [], frozen: [], ownerApproval: null };
  const lines = text.split(/\r?\n/);
  const top = (key) => {
    const line = lines.find((l) => l.startsWith(key + ':'));
    return line === undefined ? null : scalar(line.slice(key.length + 1));
  };
  const approval = top('owner_approval');
  return {
    id: top('id'),
    status: top('status'),
    paths: blockOf(text, 'protected_paths')
      .map((l) => /^\s+-\s+(.+)$/.exec(l))
      .filter((m) => m !== null)
      .map((m) => scalar(m[1])),
    frozen: blockOf(text, 'modify_existing')
      .map((l) => /^\s+(?:-\s+)?file:\s+(.+)$/.exec(l))
      .filter((m) => m !== null)
      .map((m) => scalar(m[1])),
    ownerApproval: approval !== null && /^[1-9][0-9]*$/.test(approval) ? Number(approval) : null,
  };
}

/** Whether ops/approvals.yaml `text` holds one entry `id`, granted, whose own `files` list has `path`. */
export function approvalNames(text, id, path) {
  if (typeof text !== 'string' || id === null) return false;
  const own = text
    .split(/^(?= {2}- id: )/m)
    .filter((e) => /^ {2}- id: [0-9]+\s*\n/.test(e) && Number(e.slice(8).split('\n')[0]) === id);
  if (own.length !== 1 || !/^ {4}granted: true\s*$/m.test(own[0])) return false;
  const files = own[0].match(/^ {4}files: .*$/gm) ?? [];
  return files.length === 1 && files[0].trim() === "files: ['" + path + "']";
}

/** Whether `after` is `before` with new entries (`  - id: <n>`) added at its end, nothing else. */
export function onlyAppends(before, after) {
  if (typeof before !== 'string' || typeof after !== 'string') return false;
  const kept = before.replace(/\n*$/, '\n');
  if (before.trim() === '' || !after.startsWith(kept)) return false;
  // The first added line starts an entry, or the lines would extend the last one.
  const added = after.slice(kept.length).split(/\r?\n/);
  return /^ {2}- id: [0-9]+\s*$/.test(added.find((l) => !/^\s*(?:#.*)?$/.test(l)) ?? '');
}

/** Whether both sides are one full commit id. */
export function movesSpecRef(before, after) {
  const id = /^[0-9a-f]{40}\n?$/;
  return (
    typeof before === 'string' && typeof after === 'string' && id.test(before) && id.test(after)
  );
}

/**
 * Judges every hit. `hits`: { path, cls, status, to?, before?, after?, identical? } — `status` is
 * GitHub's word (added / modified / removed / renamed / ...), `before` / `after` the contents of
 * ops/approvals.yaml and SPEC_REF, `to` and `identical` those of a rename. `approvals`:
 * ops/approvals.yaml at the base (read for OWNER_ONLY_FILES); `baseLedger`: the ledger there, null
 * when it is new. Returns one
 * { path, cls, released, reason } per hit, in order.
 */
export function judgeHits({ branch, sameRepo, ledger, baseLedger, approvals, hits }) {
  const task = /^task\/([A-Za-z0-9._-]+)$/.exec(branch ?? '');
  const collision = /^fix\/migration-([0-9]{4})-collision$/.exec(branch ?? '');
  const declared = declarationsOf(ledger);
  const closed = ['done', 'void'].includes(declarationsOf(baseLedger).status);
  const file = task === null ? null : 'ops/tasks/' + task[1] + '.yaml';
  return hits.map((hit) => {
    const say = (released, reason) => ({ path: hit.path, cls: hit.cls, released, reason });
    if (!sameRepo) return say(false, 'a pull request from a fork may not touch protected paths');
    if (
      hit.path === APPROVALS_FILE &&
      hit.status === 'modified' &&
      onlyAppends(hit.before, hit.after)
    ) {
      return say(true, 'only adds entries at the end');
    }
    if (
      hit.path === SPEC_REF_FILE &&
      hit.status === 'modified' &&
      movesSpecRef(hit.before, hit.after)
    ) {
      return say(true, 'moves SPEC_REF from one commit id to another');
    }
    if (
      collision !== null &&
      hit.cls === 1 &&
      hit.status === 'renamed' &&
      hit.identical === true &&
      hit.path.startsWith('db/migrations/' + collision[1] + '_') &&
      typeof hit.to === 'string' &&
      /^db\/migrations\/[0-9]{4}_[^/]+\.sql$/.test(hit.to)
    ) {
      return say(true, 'a pure rename of a colliding migration');
    }
    if (task === null) {
      return say(false, 'open a task/<id> branch whose ledger declares it in protected_paths');
    }
    if (ledger === null) return say(false, file + ' does not exist at the head');
    if (declared.id !== task[1]) return say(false, file + ' does not carry the id ' + task[1]);
    if (closed) {
      return say(false, file + ' is done or void on the base: take a new task id');
    }
    if (DEPS_ONLY_FILES.includes(hit.path)) {
      return say(false, 'only a task of type deps may change it, whatever the ledger declares');
    }
    const exact = declared.paths.some((p) => p === hit.path && protectedEntryProblem(p) === null);
    const under = declared.paths.some(
      (p) =>
        p.endsWith('/**') &&
        protectedEntryProblem(p) === null &&
        hit.path.startsWith(p.slice(0, -2)),
    );
    const frozen = hit.cls === 1 && hit.status === 'modified' && declared.frozen.includes(hit.path);
    if (!exact && !frozen && !(under && hit.cls !== 1)) {
      return say(
        false,
        under
          ? file + ' declares only its directory: a frozen test asset is declared by its exact path'
          : 'not declared in ' + file + ' (protected_paths, or modify_existing for a frozen test)',
      );
    }
    if (
      OWNER_ONLY_FILES.includes(hit.path.toLowerCase()) &&
      !approvalNames(approvals, declared.ownerApproval, hit.path)
    ) {
      return say(
        false,
        file +
          ' needs owner_approval: the id of a granted ops/approvals.yaml entry on the base with files: [this file]',
      );
    }
    return say(
      true,
      frozen && !exact ? 'declared in modify_existing' : 'declared in protected_paths',
    );
  });
}
