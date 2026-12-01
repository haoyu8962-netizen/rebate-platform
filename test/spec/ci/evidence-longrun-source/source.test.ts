import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { checkEvidence, evidenceProblems } from '../../../../tools/ci/evidence-check.ts';
import { loadProtected } from '../../../../tools/guard/lib/protected.ts';
import { repoRoot } from '../../../../tools/lib/paths.ts';
import {
  fixtureGit as git,
  removeDir,
  scratchDir,
  writeFiles,
} from '../../../../tools/ops/test-helpers.ts';
import { SPEC_REF, TASK, ledger } from '../modify-existing-support/kit.ts';

const SOURCE_SWITCH = 'tools/ci/longrun-source.json';
const ENABLED = '{"required": true}';
const EVIDENCE_PATH = `ops/evidence/${TASK}.json`;
const CI = {
  mode: 'ci',
  passed: true,
  runs: 1,
  job: 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/123/job/456',
  head: 'abcdef0123456789abcdef0123456789abcdef01',
};
const LOCAL = { mode: 'local', passed: true, runs: 1, log: 'couli-runs/fixture/longrun.log' };
const REQUIRED_CHECK = { mode: 'required-check', check: 'longrun-props' };
const dirs: string[] = [];
let prDir: string;
let base: string;
let tree: string;
let trustedOff: string;
let trustedOn: string;

function scratch(name: string): string {
  const dir = scratchDir(`evidence-longrun-${name}`);
  dirs.push(dir);
  return dir;
}

function trustedRoot(name: string, source?: string): string {
  const dir = scratch(name);
  for (const path of ['tools/guard/protected-paths.json', 'ops/risk-map.yaml']) {
    writeFiles(dir, { [path]: readFileSync(join(repoRoot(), path), 'utf8') });
  }
  writeFiles(dir, {
    'tools/guard/legacy-tasks.json': '{"baseline": "fixture", "tasks": []}',
    [`ops/tasks/${TASK}.yaml`]: ledger(null),
    ...(source === undefined ? {} : { [SOURCE_SWITCH]: source }),
  });
  return dir;
}

beforeAll(() => {
  prDir = scratch('pr');
  git(prDir, ['init', '-q', '-b', 'fixture', '--object-format=sha1']);
  writeFiles(prDir, { SPEC_REF: `${SPEC_REF}\n`, 'test/fixture.txt': 'fixture\n' });
  git(prDir, ['add', '-A']);
  git(prDir, ['-c', 'commit.gpgSign=false', 'commit', '-qm', 'base']);
  base = git(prDir, ['rev-parse', 'HEAD']);
  tree = git(prDir, ['rev-parse', 'HEAD:test']);
  trustedOff = trustedRoot('without-switch');
  trustedOn = trustedRoot('with-switch', ENABLED);
});

afterAll(() => {
  for (const dir of dirs) removeDir(dir);
});

function evidence(longrun: unknown) {
  return {
    task: TASK,
    spec_ref: SPEC_REF,
    spec_commit: base,
    runs: [],
    reviews: [
      {
        reviewer: 'codex',
        engine: 'codex',
        model: 'gpt-6-astra',
        verdict: 'pass',
        open_s0_s1: 0,
        checklist_complete: true,
      },
    ],
    trees: { test: tree },
    longrun,
  };
}

function evidenceHead(doc: ReturnType<typeof evidence>, prSource?: string): string {
  git(prDir, ['checkout', '-q', '--detach', base]);
  writeFiles(prDir, {
    [EVIDENCE_PATH]: JSON.stringify(doc),
    ...(prSource === undefined ? {} : { [SOURCE_SWITCH]: prSource }),
  });
  git(prDir, ['add', '-A']);
  git(prDir, ['-c', 'commit.gpgSign=false', 'commit', '-qm', 'evidence']);
  return git(prDir, ['rev-parse', 'HEAD']);
}

function check(head: string, trusted = trustedOn) {
  return checkEvidence({ prDir, base, head, headRef: `task/${TASK}`, trusted });
}

function checkLongrun(longrun: unknown) {
  return check(evidenceHead(evidence(longrun)));
}

const accepted = { ok: true, problems: [] };
const longrunProblem = /^ops\/evidence\/T9-01s\.json: .*longrun/u;
const rejected = {
  ok: false,
  problems: expect.arrayContaining([expect.stringMatching(longrunProblem)]),
};

it('[AC-CT-06zzzzzzzu#1] ci 接受完整作业来源和可选备注，缺 job 拒绝', () => {
  expect(checkLongrun({ tree, ...CI })).toMatchObject(accepted);
  expect(checkLongrun({ tree, ...CI, note: 'CI 已完成' })).toMatchObject(accepted);
  expect(checkLongrun({ tree, ...CI, job: undefined })).toMatchObject(rejected);
});

it('[AC-CT-06zzzzzzzu#2] local 接受完整日志来源及可选字段，缺 log 拒绝', () => {
  expect(checkLongrun({ tree, ...LOCAL })).toMatchObject(accepted);
  const details = { seed: -7, files: 2, tests: 3, note: '测试机已完成' };
  expect(checkLongrun({ tree, ...LOCAL, ...details })).toMatchObject(accepted);
  expect(checkLongrun({ tree, ...LOCAL, log: undefined })).toMatchObject(rejected);
});

it('[AC-CT-06zzzzzzzu#3] required-check 接受 longrun-props 和可选备注', () => {
  expect(checkLongrun({ tree, ...REQUIRED_CHECK })).toMatchObject(accepted);
  expect(checkLongrun({ tree, ...REQUIRED_CHECK, note: '待跑' })).toMatchObject(accepted);
});

it.each([
  ['换仓库', 'https://github.com/haoyu8962-netizen/other/actions/runs/1/job/2'],
  ['换所有者', 'https://github.com/another-owner/rebate-platform/actions/runs/1/job/2'],
  ['换主机', 'https://example.test/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2'],
  ['查询串', 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2?x=1'],
  ['尾部空格', 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2 '],
  ['尾部换行', 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2\n'],
  ['尾斜杠', 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2/'],
  [
    '前置网址',
    'https://example.test/?u=https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/123/job/456',
  ],
  ['前置空格', ' https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2'],
  ['HTTP 协议', 'http://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2'],
  ['域名中的点被替换', 'https://githubxcom/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2'],
  ['空运行号', 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs//job/2'],
  ['空作业号', 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/'],
  ['非法作业号', 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/a'],
  ['非法运行号', 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/a/job/2'],
  ['数组', ['https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2']],
])('[AC-CT-06zzzzzzzu#4] ci 拒绝不匹配的作业链接 %s', (_case, job) => {
  expect(checkLongrun({ tree, ...CI, job })).toMatchObject(rejected);
});

it.each([
  ['ci', 'head 长度不足', 'head', 'abcdef0123456789abcdef0123456789abcdef0'],
  ['ci', 'head 为 41 位', 'head', 'abcdef0123456789abcdef0123456789abcdef012'],
  [
    'ci',
    'head 为 64 位',
    'head',
    'abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789',
  ],
  ['ci', 'head 含大写', 'head', 'ABCDEF0123456789abcdef0123456789abcdef01'],
  ['ci', 'head 含非十六进制字符', 'head', 'zbcdef0123456789abcdef0123456789abcdef01'],
  ['ci', 'head 带尾部换行', 'head', 'abcdef0123456789abcdef0123456789abcdef01\n'],
  ['ci', '带 seed', 'seed', 7],
  ['ci', '带 log', 'log', 'couli-runs/fixture/longrun.log'],
  ['ci', '带 check', 'check', 'longrun-props'],
  ['ci', '带 files', 'files', 2],
  ['ci', '带 tests', 'tests', 3],
  ['ci', '带多余字段', 'extra', true],
  [
    'local',
    '带 job',
    'job',
    'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/1/job/2',
  ],
  ['local', '带 head', 'head', 'abcdef0123456789abcdef0123456789abcdef01'],
  ['local', '带 check', 'check', 'longrun-props'],
  ['local', 'seed 为小数', 'seed', 1.5],
  ['local', 'seed 为字符串', 'seed', '7'],
  ['local', '带多余字段', 'extra', true],
])('[AC-CT-06zzzzzzzu#5] %s 拒绝无效字段 %s', (mode, _case, field, value) => {
  const source = mode === 'ci' ? CI : LOCAL;
  expect(checkLongrun({ tree, ...source, [field]: value })).toMatchObject(rejected);
});

it.each([
  ['绝对路径', '/couli-runs/fixture/longrun.log'],
  ['父目录片段', 'couli-runs/../longrun.log'],
  ['连续两点', 'couli-runs/fixture/long..run.log'],
  ['反斜杠', 'couli-runs/fixture\\longrun.log'],
  ['空格', 'couli-runs/fixture/long run.log'],
  ['制表符', 'couli-runs/fixture/long\trun.log'],
  ['尾部换行', 'couli-runs/a/longrun.log\n'],
  ['相似目录前缀', 'couli-runs-old/longrun.log'],
  ['仅目录名', 'couli-runs'],
  ['前缀不符', 'other/fixture/longrun.log'],
  ['数组', ['couli-runs/fixture/longrun.log']],
])('[AC-CT-06zzzzzzzu#6] local 拒绝日志路径 %s', (_case, log) => {
  expect(checkLongrun({ tree, ...LOCAL, log })).toMatchObject(rejected);
});

it.each([
  ['ci', 'head'],
  ['ci', 'runs'],
  ['local', 'runs'],
])('[AC-CT-06zzzzzzzu#7] %s 缺 %s 时拒绝', (mode, field) => {
  const source = mode === 'ci' ? CI : LOCAL;
  expect(checkLongrun({ tree, ...source, [field]: undefined })).toMatchObject(rejected);
});

it.each([0, -1, 1.5, '1'])('[AC-CT-06zzzzzzzu#8] ci 与 local 拒绝非法 runs %s', (runs) => {
  expect(checkLongrun({ tree, ...CI, runs })).toMatchObject(rejected);
  expect(checkLongrun({ tree, ...LOCAL, runs })).toMatchObject(rejected);
});

it.each([
  ['ci', 'job'],
  ['local', 'log'],
])('[AC-CT-06zzzzzzzu#9] %s 同时要求通过结果和来源字段 %s', (mode, sourceField) => {
  const source = mode === 'ci' ? CI : LOCAL;
  expect(checkLongrun({ tree, ...source, passed: false })).toMatchObject(rejected);
  expect(checkLongrun({ tree, ...source, passed: undefined })).toMatchObject(rejected);
  expect(checkLongrun({ tree, ...source, passed: 'true' })).toMatchObject(rejected);
  expect(checkLongrun({ tree, ...source, [sourceField]: undefined })).toMatchObject(rejected);
});

it.each([
  ['passed', true],
  ['passed', false],
  ['runs', 1],
  ['seed', 7],
  ['job', 'https://github.com/haoyu8962-netizen/rebate-platform/actions/runs/123/job/456'],
  ['head', 'abcdef0123456789abcdef0123456789abcdef01'],
  ['log', 'couli-runs/fixture/longrun.log'],
  ['files', 2],
  ['tests', 3],
  ['extra', true],
  ['check', 'verify-int'],
])('[AC-CT-06zzzzzzzu#10] required-check 拒绝字段 %s 的值 %s', (field, value) => {
  expect(checkLongrun({ tree, ...REQUIRED_CHECK, [field]: value })).toMatchObject(rejected);
  expect(checkLongrun({ tree, ...REQUIRED_CHECK, [field]: null })).toMatchObject(rejected);
  expect(checkLongrun({ tree, ...REQUIRED_CHECK })).toMatchObject(accepted);
});

it('[AC-CT-06zzzzzzzu#11] required-check 必须声明 check', () => {
  expect(checkLongrun({ tree, mode: 'required-check' })).toMatchObject(rejected);
  expect(checkLongrun({ tree, ...REQUIRED_CHECK })).toMatchObject(accepted);
});

it.each([
  ['github-actions', 'github-actions'],
  ['空字符串', ''],
  ['大小写不符', 'CI'],
  ['未知名称', 'remote'],
  ['数字', 1],
  ['null', null],
])('[AC-CT-06zzzzzzzu#12] 拒绝非法 mode %s', (_case, mode) => {
  expect(checkLongrun({ tree, ...CI, mode })).toMatchObject(rejected);
});

it('[AC-CT-06zzzzzzzu#13] mode 必填', () => {
  expect(checkLongrun({ tree, ...CI, mode: undefined })).toMatchObject(rejected);
});

it.each([
  ['null', null],
  ['数组', []],
  ['字符串', 'ci'],
])('[AC-CT-06zzzzzzzu#14] longrun 必须是对象，拒绝 %s', (_case, value) => {
  expect(checkLongrun(value)).toMatchObject(rejected);
  expect(checkLongrun({ tree, passed: true })).toMatchObject(rejected);
});

it.each(['ci', 'local', 'required-check'] as const)(
  '[AC-CT-06zzzzzzzu#15] %s 的 tree 必填且须对应 trees 中的哈希',
  (mode) => {
    const sources = { ci: CI, local: LOCAL, 'required-check': REQUIRED_CHECK };
    const source = sources[mode];
    expect(checkLongrun(source)).toMatchObject(rejected);
    expect(checkLongrun({ ...source, tree: base })).toMatchObject(rejected);
    expect(checkLongrun({ tree, ...source })).toMatchObject(accepted);
    expect(checkLongrun({ tree, passed: true })).toMatchObject(rejected);
  },
);

it('[AC-CT-06zzzzzzzu#16] 缺可信开关时沿用旧规则', () => {
  const legacyHead = evidenceHead(evidence({ tree, passed: true }));
  const requiredHead = evidenceHead(evidence({ tree, ...REQUIRED_CHECK }));
  expect(check(legacyHead, trustedOff)).toMatchObject(accepted);
  expect(check(requiredHead, trustedOff)).toMatchObject(rejected);
  expect(check(legacyHead, trustedOn)).toMatchObject(rejected);
});

it('[AC-CT-06zzzzzzzu#17] PR 自带开关无法开启或关闭校验', () => {
  const doc = evidence({ tree, passed: true });
  const disabled = '{"required": false}';
  const ciHead = evidenceHead(evidence({ tree, ...CI }), disabled);
  expect(check(ciHead, trustedOn)).toMatchObject(accepted);
  const prDisabled = evidenceHead(doc, disabled);
  expect(check(prDisabled, trustedOn)).toMatchObject(rejected);
  const prEnabled = evidenceHead(doc, ENABLED);
  expect(check(prEnabled, trustedOff)).toMatchObject(accepted);
  expect(check(prEnabled, trustedOn)).toMatchObject(rejected);
});

function refusedWithBadSwitch(head: string, trusted: string): boolean {
  try {
    return !check(head, trusted).ok;
  } catch {
    return true;
  }
}

it.each([
  ['非法 JSON', '{'],
  ['数组', '[{"required": true}]'],
  ['null', 'null'],
  ['布尔值', 'true'],
  ['缺 required', '{}'],
  ['required 为 false', '{"required": false}'],
  ['required 为字符串', '{"required": "true"}'],
])('[AC-CT-06zzzzzzzu#18] 可信开关无效时拒绝两种证据 %s', (_case, content) => {
  const trusted = trustedRoot('bad-switch', content);
  const legacyHead = evidenceHead(evidence({ tree, passed: true }));
  const ciHead = evidenceHead(evidence({ tree, ...CI }));
  const legacyRefused = refusedWithBadSwitch(legacyHead, trusted);
  const ciRefused = refusedWithBadSwitch(ciHead, trusted);
  expect([legacyRefused, ciRefused]).toEqual([true, true]);
});

it('[AC-CT-06zzzzzzzu#19] 直接调用 evidenceProblems 时沿用旧规则', () => {
  const legacyDoc = evidence({ tree, passed: true });
  const legacyHead = evidenceHead(legacyDoc, ENABLED);
  const requiredDoc = evidence({ tree, ...REQUIRED_CHECK });
  const requiredHead = evidenceHead(requiredDoc, ENABLED);
  const ctx = {
    prDir,
    task: TASK,
    cfg: loadProtected(trustedOn),
    red: { required: false, expected: [] },
  };
  expect(evidenceProblems(legacyDoc, { ...ctx, head: legacyHead })).toEqual([]);
  expect(evidenceProblems(requiredDoc, { ...ctx, head: requiredHead })).toEqual(
    expect.arrayContaining([expect.stringContaining('longrun')]),
  );
  expect(check(legacyHead, trustedOn)).toMatchObject(rejected);
  expect(check(requiredHead, trustedOn)).toMatchObject(accepted);
});

it('[AC-CT-06zzzzzzzu#20] 仓库根的可信开关要求核验 longrun 来源', () => {
  const path = join(repoRoot(), SOURCE_SWITCH);
  expect(existsSync(path)).toBe(true);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ required: true });
});
