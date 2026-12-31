// 一次保存连着做的四步，以及每一步没做成时比例到底变没变。只有接口是假的。
import { expect, it, vi } from 'vitest';
import { AdminApiError } from '../../providers/data/index.ts';
import type { DraftRequest } from './answers.ts';
import { saveRatios } from './save.ts';

const BODY = { effective_from: null } as unknown as DraftRequest;
const NO_ANSWER = new AdminApiError({
  kind: 'network',
  code: -1,
  msg: '',
  data: null,
  httpStatus: 0,
});
const refused = (code: number, data: unknown): AdminApiError =>
  new AdminApiError({ kind: 'api', code, msg: '', httpStatus: 400, data });
const conflict = (reason?: string): AdminApiError =>
  refused(20902, { resource: 'commission_rule_version', reason });

/** Each step gives its answers in turn, the last one again and again; an Error is thrown. */
function setup(answers: Readonly<Record<string, readonly unknown[]>> = {}) {
  const calls: string[] = [];
  const all: Record<string, unknown[]> = {
    saveDraft: [{ rule_version_id: 'v-9' }],
    validate: [[]],
    trial: [{ trial_id: 't-1' }],
    publish: [{}],
    deleteDraft: [undefined],
    detail: [{ status: 'published' }],
    ...Object.fromEntries(Object.entries(answers).map(([name, list]) => [name, [...list]])),
  };
  const api = Object.fromEntries(
    Object.keys(all).map((name) => [
      name,
      async (...args: unknown[]) => {
        calls.push(name === 'publish' ? `publish ${String(args[1])}` : name);
        const list = all[name]!;
        const answer = list.length > 1 ? list.shift() : list[0];
        // As the server does it: what is published is neither validated nor deleted any more.
        if (name === 'publish' && !(answer instanceof Error))
          for (const step of ['validate', 'deleteDraft'])
            if (answers[step] === undefined) all[step] = [conflict()];
        if (answer instanceof Error) throw answer;
        return answer;
      },
    ]),
  ) as unknown as Parameters<typeof saveRatios>[0];
  const wait = vi.fn(async () => {});
  return { calls, wait, run: () => saveRatios(api, BODY, wait) };
}

it('[F1-08czn-UNIT#11] 保存成功：四步各一次，等到生效后才算完', async () => {
  const { calls, wait, run } = setup();
  expect(await run()).toMatchObject({ kind: 'saved', version: { status: 'published' } });
  expect(calls).toEqual(['saveDraft', 'validate', 'trial', 'publish t-1', 'validate', 'detail']);
  expect(wait).toHaveBeenCalledExactlyOnceWith(1100);
});

it('[F1-08czn-UNIT#12] 校验不过：不发布，删掉存下的那份，说明问题', async () => {
  const problems = [{ code: 'total_ratio_exceeded', platform: 'jd', order_type: 'self' }];
  const { calls, wait, run } = setup({ validate: [problems] });
  expect(await run()).toEqual({ kind: 'problems', problems });
  expect(calls).toEqual(['saveDraft', 'validate', 'deleteDraft']);
  expect(wait).not.toHaveBeenCalled();
});

it.each(['trial_sample_changed', 'trial_expired'])(
  '[F1-08czn-UNIT#13] 发布时 %s：重新试算再发布，用新的试算号；三次都不行就停',
  async (reason) => {
    const once = setup({
      trial: [{ trial_id: 't-1' }, { trial_id: 't-2' }],
      publish: [conflict(reason), {}],
    });
    expect(await once.run()).toMatchObject({ kind: 'saved', version: { status: 'published' } });
    expect(once.calls.slice(2, 6)).toEqual(['trial', 'publish t-1', 'trial', 'publish t-2']);

    const always = setup({ publish: [conflict(reason)] });
    expect((await always.run()).kind).toBe('failed');
    expect(always.calls.filter((call) => call === 'trial')).toHaveLength(3);
    expect(always.calls.at(-1)).toBe('deleteDraft');
  },
);

it.each([
  ['试算', { trial: [conflict('base_version_changed')] }],
  ['发布', { publish: [conflict('base_version_changed')] }],
])('[F1-08czn-UNIT#14] %s时发现别人刚改过：不覆盖，删掉存下的那份', async (_step, answers) => {
  const { calls, run } = setup(answers);
  expect(await run()).toEqual({ kind: 'outdated' });
  expect(calls.at(-1)).toBe('deleteDraft');
});

it('[F1-08czn-UNIT#15] 发布没有回应、但那份删得掉：肯定没发布，只发过一次', async () => {
  const { calls, run } = setup({ publish: [NO_ANSWER] });
  expect(await run()).toEqual({ kind: 'failed', cause: NO_ANSWER });
  expect(calls.filter((call) => call.startsWith('publish'))).toHaveLength(1);
});

it('[F1-08czn-UNIT#16] 发布没有回应、那份已经发布：算保存成功，同样等到生效', async () => {
  const { wait, run } = setup({
    validate: [[], conflict()],
    publish: [NO_ANSWER],
    deleteDraft: [conflict()],
  });
  expect(await run()).toMatchObject({ kind: 'saved', version: { status: 'published' } });
  expect(wait).toHaveBeenCalledOnce();
});

it.each([
  ['读不到', { detail: [NO_ANSWER] }],
  ['读到还是草稿', { detail: [{ status: 'draft' }] }],
])(
  '[F1-08czn-UNIT#17] 发布和删除都没有回应、%s：结果未知，不说成功也不说没保存',
  async (_c, more) => {
    const { run } = setup({ publish: [NO_ANSWER], deleteDraft: [NO_ANSWER], ...more });
    expect(await run()).toEqual({ kind: 'unknown' });
  },
);

it('[F1-08czn-UNIT#18] 第一步就没成：不往下做；没有权限单独说明', async () => {
  const offline = setup({ saveDraft: [NO_ANSWER] });
  expect(await offline.run()).toEqual({ kind: 'failed', cause: NO_ANSWER });
  expect(offline.calls).toEqual(['saveDraft']);
  const denied = setup({ saveDraft: [refused(10403, null)] });
  expect(await denied.run()).toEqual({ kind: 'forbidden' });
});

it('[F1-08czn-UNIT#19] 没保存成、清理也失败：结论不变', async () => {
  const cause = refused(50001, null);
  const { run } = setup({ trial: [cause], deleteDraft: [NO_ANSWER] });
  expect(await run()).toEqual({ kind: 'failed', cause });
});

it('[F1-08czn-UNIT#20] 发布了但生效前被别人撤销：不说已保存；核实不了就说结果未知', async () => {
  const revoked = setup({ detail: [{ status: 'revoked' }] });
  expect(await revoked.run()).toEqual({ kind: 'withdrawn' });
  // Waits for a revocation under way (a refused validation) before it reads how the version stands.
  expect(revoked.calls.slice(-2)).toEqual(['validate', 'detail']);
  const silent = setup({ detail: [NO_ANSWER] });
  expect(await silent.run()).toEqual({ kind: 'unknown' });
  // These did not wait for a revocation under way: what is read then may still change.
  for (const cause of [NO_ANSWER, refused(10403, null), refused(20902, { resource: 'other' })]) {
    const unsure = setup({ validate: [[], cause] });
    expect(await unsure.run()).toEqual({ kind: 'unknown' });
    expect(unsure.calls).not.toContain('detail');
  }
});

it('[F1-08czn-UNIT#40] 发布没有回应、那份已经被别人撤销：说被撤销，不说结果未知', async () => {
  const { run } = setup({
    validate: [[], conflict()],
    publish: [NO_ANSWER],
    deleteDraft: [conflict()],
    detail: [{ status: 'revoked' }],
  });
  expect(await run()).toEqual({ kind: 'withdrawn' });
});

it('[F1-08czn-UNIT#44] 发布和删除都没有回应、那份其实已经删掉：肯定没发布', async () => {
  const gone = refused(20001, { fields: ['rule_version_id'] });
  const { run } = setup({ publish: [NO_ANSWER], deleteDraft: [NO_ANSWER], detail: [gone] });
  expect(await run()).toEqual({ kind: 'failed', cause: NO_ANSWER });
});
