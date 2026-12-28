// F1-08czf: publishing a labor agreement through the real console route writes the text file and the
// four legal.labor_agreement.* keys in the publication's own transaction; every refusal and every
// failure on the way leaves all tables as they were.
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { loadConfig } from '../../../../apps/api/src/modules/platform/config/index.ts';
import {
  H5,
  config,
  publish,
  publishOk,
  rejected,
  setup,
  success,
  type Sent,
  type Version,
} from '../agreements-admin/kit.ts';
import {
  KEYS,
  adminApp,
  afterInserts,
  block,
  doc,
  download,
  expectFile,
  expectedValues,
  fileUrl,
  labor,
  laborFile,
  laborHistory,
  laborItems,
  laborValues,
  publishLabor,
  sha256,
  stagingConfig,
  state,
  text,
  useStack,
} from './kit.ts';

const stack = useStack(() => import('@couli/db/testing'));
const LABOR = 'labor_agreement';

it('[AC-F1-08czf-PUBLISH#1] 首发：协议行、文章、正文文件、配置四键及历史、审计各就位，两个摘要各管各的', async () => {
  const { h } = stack;
  const f = await setup(h);
  const row = await publishLabor(f, 1);
  const at = f.clock.now();
  const request = labor(1);
  const file = laborFile(1);
  const digest = sha256(file);
  expect(row).toMatchObject({
    type: LABOR,
    version: 1,
    min_version: 1,
    requires_resign: true,
    article_version: 1,
    text_sha256: sha256(request.body),
  });
  expect(row.text_sha256).not.toBe(digest);
  expect(row.url.startsWith(H5)).toBe(true);
  expect(row.url).toContain('type=labor_agreement&version=1');

  const after = await state(h, f.appId);
  expect(after.articles).toEqual([
    expect.objectContaining({ id: row.article_id, version: 1, body: request.body }),
  ]);
  expect(after.agreements).toEqual([
    expect.objectContaining({
      type: LABOR,
      version: 1,
      min_version: 1,
      requires_resign: true,
      text_sha256: sha256(request.body),
      url: row.url,
      published_at: at,
    }),
  ]);
  expect(after.texts).toEqual([
    { app_id: f.appId, type: LABOR, version: 1, sha256: digest, content: file, created_at: at },
  ]);
  const values = expectedValues(1, 1, file);
  expect(laborValues(after)).toEqual(values);
  expect(after.items.filter((item) => item.key.startsWith('legal.'))).toHaveLength(4);
  for (const item of laborItems(after))
    expect(item).toMatchObject({ version: 1, updated_by: f.actor.username, updated_at: at });
  const history = laborHistory(after);
  expect(after.versions).toHaveLength(4);
  expect(Object.fromEntries(history.map((item) => [item.key, item.value]))).toEqual(values);
  for (const item of history)
    expect(item).toMatchObject({
      version: 1,
      reason: 'agreement_publish',
      updated_by: f.actor.username,
      updated_by_admin_id: f.actor.id,
      created_at: at,
    });
  const audits = after.audits.filter((item) => item.action === 'agreement_publish');
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({
    admin_id: f.actor.id,
    before: null,
    after: {
      type: LABOR,
      version: 1,
      min_version: 1,
      requires_resign: true,
      article_id: row.article_id,
      text_sha256: sha256(request.body),
      app_text_sha256: digest,
    },
  });
});

it('[AC-F1-08czf-PUBLISH#2] 已有的四键在每次发布时各加一个修订，重签起始版本写成请求值，旧文件行不变', async () => {
  const { h } = stack;
  const f = await setup(h);
  for (const [key, value] of [
    [KEYS.version, 0],
    [KEYS.url, 'https://old.example.test/sample.txt'],
    [KEYS.sha256, 'a'.repeat(64)],
    [KEYS.resign, 9],
  ] as const)
    await config(h, f.appId, key, value, 4, 3);
  await publishLabor(f, 1);
  const first = await state(h, f.appId);
  expect(laborValues(first)).toEqual(expectedValues(1, 1, laborFile(1)));
  expect(laborItems(first).map((item) => [item.version, item.row_version])).toEqual(
    Array.from({ length: 4 }, () => [5, 4]),
  );
  expect(laborHistory(first).map((item) => item.version)).toEqual([5, 5, 5, 5]);

  await publishLabor(f, 2, { min_version: 1 });
  const second = await state(h, f.appId);
  expect(laborValues(second)).toEqual(expectedValues(2, 1, laborFile(2)));
  expect(laborItems(second).map((item) => [item.version, item.row_version])).toEqual(
    Array.from({ length: 4 }, () => [6, 5]),
  );
  const added = laborHistory(second).filter((item) => item.version === 6);
  expect(Object.fromEntries(added.map((item) => [item.key, item.value]))).toEqual(
    expectedValues(2, 1, laborFile(2)),
  );
  expect(laborHistory(second)).toHaveLength(8);
  expect(second.texts).toHaveLength(2);
  expect(second.texts[0]).toEqual(first.texts[0]);
  expect(second.texts[1]).toMatchObject({ version: 2, sha256: sha256(laborFile(2)) });
});

it('[AC-F1-08czf-PUBLISH#3] 网址前缀取 API_PUBLIC_BASE_URL，末尾斜杠去掉、路径保留', async () => {
  const { h } = stack;
  const f = await setup(h);
  for (const [index, [configured, base]] of (
    [
      ['https://api.example.test', 'https://api.example.test'],
      ['https://api.example.test/', 'https://api.example.test'],
      ['https://api.example.test/gateway/', 'https://api.example.test/gateway'],
    ] as const
  ).entries()) {
    const version = index + 1;
    const console_ = await adminApp(h, f, {
      config: loadConfig({ ...h.env, API_PUBLIC_BASE_URL: configured }),
    });
    await success<Version>(await publish(console_, LABOR, labor(version)), 'publish');
    expect(laborValues(await state(h, f.appId))[KEYS.url]).toBe(
      fileUrl(sha256(laborFile(version)), base),
    );
  }
});

it('[AC-F1-08czf-PUBLISH#4] 正文文件是纯文本：标题在前、块按序、列表编号与圆点、嵌套缩进、链接写出地址，没有标签', async () => {
  const { h } = stack;
  const f = await setup(h);
  const item = (value: string, ...nested: ReturnType<typeof block>[]) =>
    block('listItem', [block('paragraph', [text(value)]), ...nested]);
  await publishLabor(f, 1, {
    title: '样例排版',
    body: doc(
      block('heading', [text('样例小节')], { level: 2 }),
      block('paragraph', [
        text('样例甲'),
        text('样例链接', [{ type: 'link', attrs: { href: 'https://example.test/sample?a=1' } }]),
        text('样例乙', [{ type: 'bold' }]),
      ]),
      block(
        'orderedList',
        [item('样例第三项'), item('样例第四项', block('bulletList', [item('样例子项')]))],
        { start: 3 },
      ),
      block('bulletList', [item('样例圆点项')]),
      block('orderedList', [item('样例首项')]),
    ),
  });
  const [stored] = (await state(h, f.appId)).texts;
  const file = stored!.content.toString('utf8');
  expect(Buffer.from(file, 'utf8').equals(stored!.content)).toBe(true);
  expect(file.split('\n').filter((line) => line.trim() !== '')).toEqual([
    '样例排版',
    '样例小节',
    '样例甲样例链接（https://example.test/sample?a=1）样例乙',
    '3. 样例第三项',
    '4. 样例第四项',
    '  • 样例子项',
    '• 样例圆点项',
    '1. 样例首项',
  ]);
  expect(file.startsWith('样例排版\n\n样例小节\n\n样例甲')).toBe(true);
  expect(file).toContain('样例乙\n\n3. 样例第三项');
  expect(file).toContain('• 样例子项\n\n• 样例圆点项\n\n1. 样例首项');
  expect(file).toMatch(/[^\n]\n$/);
  expect(file).not.toMatch(/<\/?[a-z][^>]*>/i);
});

const image = block('image', undefined, { src: 'https://media.example.test/assets/sample.png' });
const REFUSED_BODIES = [
  ['只有合法主机的图片', doc(image)],
  ['文字之间夹合法主机的图片', doc(block('paragraph', [text('样例')]), image)],
  ['空段落', doc(block('paragraph'))],
  ['只有空白字符', doc(block('paragraph', [text(' \t\u3000')]))],
  ['只有分隔线', doc(block('horizontalRule'))],
] as const;
it.each(REFUSED_BODIES)(
  '[AC-F1-08czf-REFUSE#1] 劳务协议正文「%s」回 20001 且 fields 含 body，首发与次版都什么也不写',
  async (_label, body) => {
    const { h } = stack;
    const f = await setup(h);
    for (const version of [1, 2]) {
      const before = await state(h, f.appId);
      const sent = await publish(f, LABOR, labor(version, { body }));
      await rejected(sent, 'publish', 20001);
      expect(sent.response.json().data['fields']).toEqual(expect.arrayContaining(['body']));
      expect(await state(h, f.appId)).toEqual(before);
      if (version === 1) await publishLabor(f, 1);
    }
  },
);

it('[AC-F1-08czf-REFUSE#2] 同样的正文发布隐私政策照常成功，不产生正文文件', async () => {
  const { h } = stack;
  const f = await setup(h);
  for (const [index, [, body]] of REFUSED_BODIES.entries())
    expect(await publishOk(f, 'privacy', { body, expected_version: index })).toMatchObject({
      version: index + 1,
    });
  const after = await state(h, f.appId);
  expect(after.agreements).toHaveLength(REFUSED_BODIES.length);
  expect(after.texts).toEqual([]);
  expect(laborItems(after)).toEqual([]);
});

it.each([1, 5])(
  '[AC-F1-08czf-REFUSE#3] 配置里的版本号已是 %i、不低于新版本：回 20902，手填的四键与其余各表不变',
  async (configured) => {
    const { h } = stack;
    const f = await setup(h);
    await config(h, f.appId, KEYS.version, configured);
    await config(h, f.appId, KEYS.url, 'https://old.example.test/sample.txt');
    await config(h, f.appId, KEYS.sha256, 'a'.repeat(64));
    await config(h, f.appId, KEYS.resign, 1);
    const before = await state(h, f.appId);
    await rejected(await publish(f, LABOR, labor(1)), 'publish', 20902, { resource: 'agreement' });
    expect(await state(h, f.appId)).toEqual(before);
  },
);

it('[AC-F1-08czf-REFUSE#4] expected_version 偏小或偏大都回 20902，什么也不写', async () => {
  const { h } = stack;
  const f = await setup(h);
  await publishLabor(f, 1);
  const before = await state(h, f.appId);
  for (const expected_version of [0, 2]) {
    await rejected(await publish(f, LABOR, labor(2, { expected_version })), 'publish', 20902, {
      resource: 'agreement',
    });
    expect(await state(h, f.appId)).toEqual(before);
  }
});

it('[AC-F1-08czf-REFUSE#5] staging 没设 API_PUBLIC_BASE_URL：发布劳务协议回 50001 且什么也不写；设了就能发布', async () => {
  const { h } = stack;
  const f = await setup(h);
  const unset = await adminApp(h, f, { config: await stagingConfig(h) });
  const before = await state(h, f.appId);
  await rejected(await publish(unset, LABOR, labor(1)), 'publish', 50001);
  expect(await state(h, f.appId)).toEqual(before);
  // The same environment with the address publishes: only the missing address was refused.
  const configured = await adminApp(h, f, {
    config: await stagingConfig(h, { API_PUBLIC_BASE_URL: 'https://api.example.test' }),
  });
  await success<Version>(await publish(configured, LABOR, labor(1)), 'publish');
  expect(laborValues(await state(h, f.appId))[KEYS.url]).toBe(
    fileUrl(sha256(laborFile(1)), 'https://api.example.test'),
  );
});

it.each(
  ([0, 1] as const).flatMap((published) =>
    (['agreement_texts', 'config_item_versions', 'audit_logs'] as const).map(
      (table) => [published, table] as const,
    ),
  ),
)(
  '[AC-F1-08czf-ROLLBACK#1] 已发布 %i 版时写完 %s 后出错：全部回滚，新文件取不到，随后可重新发布',
  async (published, target) => {
    const { h } = stack;
    const f = await setup(h);
    if (published === 1) await publishLabor(f, 1);
    const version = published + 1;
    const before = await state(h, f.appId);
    const completed: string[] = [];
    const broken = await adminApp(h, f, {
      dbHandles: afterInserts(h, async (table) => {
        completed.push(table);
        if (table === target) throw new Error('synthetic publication failure');
      }),
    });
    // Unique words: the texts of these tests share one database, and files are found by digest.
    const body = doc(block('paragraph', [text(`样例回滚 ${f.appId}`)]));
    const request = labor(version, { body });
    const file = Buffer.from(`${request.title}\n\n样例回滚 ${f.appId}\n`, 'utf8');
    await rejected(await publish(broken, LABOR, request), 'publish', 50001);
    expect(completed, `the publication reached ${target}`).toContain(target);
    expect(completed).toEqual(expect.arrayContaining(['articles', 'agreements']));
    expect(await state(h, f.appId)).toEqual(before);
    expect((await download(stack, fileUrl(sha256(file)))).statusCode).toBe(404);

    await success<Version>(await publish(f, LABOR, request), 'publish');
    expect(laborValues(await state(h, f.appId))).toEqual(expectedValues(version, version, file));
    expectFile(await download(stack, fileUrl(sha256(file))), file);
  },
);

it.each([0, 1])(
  '[AC-F1-08czf-RACE#1] 已发布 %i 版时两个请求同时发布同一版：恰好一个成功、一个 20902，四键与正文文件都是胜者的',
  async (published) => {
    const { h } = stack;
    const f = await setup(h);
    if (published === 1) await publishLabor(f, 1);
    const version = published + 1;
    const before = await state(h, f.appId);
    const attempt = (name: string) => {
      const words = `样例${name} ${f.appId}`;
      const request = labor(version, { body: doc(block('paragraph', [text(words)])) });
      return { request, file: Buffer.from(`${request.title}\n\n${words}\n`, 'utf8') };
    };
    const first = attempt('甲');
    const second = attempt('乙');
    const race: { second?: Promise<Sent> } = {};
    const paused = await adminApp(h, f, {
      dbHandles: afterInserts(h, async (table) => {
        if (table !== 'articles' || race.second !== undefined) return;
        // The first transaction is open and has written; the second request runs into it.
        race.second = publish(f, LABOR, second.request);
        await delay(300);
      }),
    });
    const firstSent = await publish(paused, LABOR, first.request);
    expect(race.second, 'the second request started inside the first').toBeDefined();
    const outcomes = [
      { sent: firstSent, file: first.file },
      { sent: await race.second!, file: second.file },
    ];
    const winners = outcomes.filter(({ sent }) => sent.response.statusCode === 200);
    const losers = outcomes.filter(({ sent }) => sent.response.statusCode !== 200);
    expect(winners).toHaveLength(1);
    expect(losers).toHaveLength(1);
    expect(await success<Version>(winners[0]!.sent, 'publish')).toMatchObject({ version });
    await rejected(losers[0]!.sent, 'publish', 20902, { resource: 'agreement' });

    const after = await state(h, f.appId);
    const file = winners[0]!.file;
    expect(after.agreements).toHaveLength(version);
    expect(after.articles).toHaveLength(version);
    expect(after.audits).toHaveLength(before.audits.length + 1);
    expect(after.versions).toHaveLength(before.versions.length + 4);
    expect(after.texts).toHaveLength(version);
    expect(after.texts.at(-1)).toMatchObject({ version, sha256: sha256(file), content: file });
    expect(laborValues(after)).toEqual(expectedValues(version, version, file));
    expect((await download(stack, fileUrl(sha256(losers[0]!.file)))).statusCode).toBe(404);
  },
);

it('[AC-F1-08czf-SCOPE#1] 发布另外四类协议不写正文文件，也不动劳务协议的四键与历史', async () => {
  const { h } = stack;
  const f = await setup(h);
  await publishLabor(f, 1);
  const before = await state(h, f.appId);
  for (const type of ['privacy', 'agreement', 'sdk_list', 'collect_list'] as const) {
    expect(await publishOk(f, type)).toMatchObject({ type, version: 1 });
    const after = await state(h, f.appId);
    expect(after.texts).toEqual(before.texts);
    expect(laborItems(after)).toEqual(laborItems(before));
    expect(laborHistory(after)).toEqual(laborHistory(before));
  }
  expect((await state(h, f.appId)).agreements).toHaveLength(5);
});
