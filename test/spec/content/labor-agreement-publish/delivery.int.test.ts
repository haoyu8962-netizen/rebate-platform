// F1-08czf: what the apps get after a publication — getLaborAgreement and the public text file —
// read from the real api entry over the database the console entry has just written.
import { expect, it } from 'vitest';
import { envelope } from '../../identity/labor-agreement/kit.ts';
import { publish, setup, success, type Version } from '../agreements-admin/kit.ts';
import {
  FILE_PATH,
  block,
  current,
  doc,
  download,
  expectFile,
  expectedValues,
  fileUrl,
  labor,
  laborFile,
  laborValues,
  member,
  publishLabor,
  sha256,
  sign,
  state,
  text,
  useStack,
} from './kit.ts';

const stack = useStack(() => import('@couli/db/testing'));

it('[AC-F1-08czf-E2E#1] 后台连发三版，App 每次立刻读到新版并按返回网址取到摘要一致的正文；重签按起始版本判定，旧网址仍给旧字节', async () => {
  const { h } = stack;
  const f = await setup(h);
  const user = await member(stack, f.appId);
  // Nothing configured yet. The api clock never moves past a cache lifetime in this test, so a
  // cached answer of this read (or of an older version) would show up below.
  envelope(stack.api, await user.get(), 50001);

  await publishLabor(f, 1);
  const first = await current(stack, user);
  expect(first).toMatchObject({
    version: 1,
    text_url: fileUrl(sha256(laborFile(1))),
    text_sha256: sha256(laborFile(1)),
    need_sign: true,
    signed_version: null,
  });
  const firstFile = await download(stack, first.text_url);
  expectFile(firstFile, laborFile(1));
  expect(sha256(firstFile.rawPayload)).toBe(first.text_sha256);
  await sign(stack, user, first);
  expect(await current(stack, user)).toMatchObject({ need_sign: false, signed_version: 1 });

  // Version 2 keeps signatures from version 1 on.
  await publishLabor(f, 2, { min_version: 1 });
  const second = await current(stack, user);
  expect(second).toMatchObject({ version: 2, need_sign: false, signed_version: 1 });
  expect(second.text_url).not.toBe(first.text_url);
  const secondFile = await download(stack, second.text_url);
  expectFile(secondFile, laborFile(2));
  expect(sha256(secondFile.rawPayload)).toBe(second.text_sha256);
  expectFile(await download(stack, first.text_url), laborFile(1));

  // Version 3 asks for a new signature.
  await publishLabor(f, 3);
  const third = await current(stack, user);
  expect(third).toMatchObject({ version: 3, need_sign: true, signed_version: 1 });
  const thirdFile = await download(stack, third.text_url);
  expect(sha256(thirdFile.rawPayload)).toBe(third.text_sha256);
  stack.api.clock.advanceMs(1_000);
  await sign(stack, user, third);
  expect(await current(stack, user)).toMatchObject({ need_sign: false, signed_version: 3 });
  expectFile(await download(stack, first.text_url), laborFile(1));
  expectFile(await download(stack, second.text_url), laborFile(2));
});

it('[AC-F1-08czf-FILE#1] 不带任何请求头取文件：200、纯文本头、不重定向、字节与库里相同', async () => {
  const { h } = stack;
  const f = await setup(h);
  await publishLabor(f, 1, {
    title: '样例文件头',
    body: doc(block('paragraph', [text('样例 é 😀 &lt; "引号"')])),
  });
  const [stored] = (await state(h, f.appId)).texts;
  const response = await download(stack, `${FILE_PATH}${stored!.sha256}.txt`);
  expectFile(response, stored!.content);
  expect(response.rawPayload.equals(stored!.content)).toBe(true);
  expect(response.rawPayload.toString('utf8')).toBe('样例文件头\n\n样例 é 😀 &lt; "引号"\n');
});

it('[AC-F1-08czf-FILE#2] 没发布过的摘要与格式不对的名字一律 404', async () => {
  const { h } = stack;
  const f = await setup(h);
  await publishLabor(f, 1);
  const digest = sha256(laborFile(1));
  expectFile(await download(stack, `${FILE_PATH}${digest}.txt`), laborFile(1));
  for (const name of [
    `${sha256('样例：从未发布')}.txt`,
    // The stored article body has a digest too, but it is not a file.
    `${sha256(labor(1).body)}.txt`,
    digest,
    `${digest}.html`,
    `${digest}.TXT`,
    `${digest.toUpperCase()}.txt`,
    `${digest.slice(1)}.txt`,
    `${digest}0.txt`,
    `${digest}.txt.txt`,
    `%20${digest}.txt`,
    'index.txt',
    '1.txt',
  ]) {
    const response = await download(stack, `${FILE_PATH}${name}`);
    expect(response.statusCode, name).toBe(404);
    expect(response.rawPayload.includes('样例文字'), name).toBe(false);
  }
});

it('[AC-F1-08czf-APPS#1] 两个 app 互不影响：发布只动自己的数据；内容完全相同时网址相同、都发布成功、都能取到', async () => {
  const { h } = stack;
  const f = await setup(h);
  const other = await setup(h);
  const user = await member(stack, f.appId);
  const otherUser = await member(stack, other.appId);
  await publishLabor(other, 1, { title: '样例另一家' });
  const untouched = await state(h, other.appId);
  const shown = await current(stack, otherUser);

  await publishLabor(f, 1);
  await publishLabor(f, 2);
  expect(await state(h, other.appId)).toEqual(untouched);
  expect(await current(stack, otherUser)).toEqual(shown);

  // The same words as the first app's version 2.
  const own = await state(h, f.appId);
  await success<Version>(await publish(other, 'labor_agreement', labor(2)), 'publish');
  expect(await state(h, f.appId)).toEqual(own);
  const both = [await current(stack, user), await current(stack, otherUser)];
  for (const agreement of both) {
    expect(agreement).toMatchObject({ version: 2, text_url: fileUrl(sha256(laborFile(2))) });
    expectFile(await download(stack, agreement.text_url), laborFile(2));
  }
  expect(laborValues(await state(h, other.appId))).toEqual(expectedValues(2, 2, laborFile(2)));
});
