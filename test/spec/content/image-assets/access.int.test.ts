import { expect, it } from 'vitest';
import { grant, seed } from '../../admin/accounts/kit.ts';
import { page } from '../../admin/audit-query/kit.ts';
import { expectView, reader, windowAt } from '../../admin/audit-view-funds-auth/kit.ts';
import { signedIn, useHarness } from '../../admin/auth/kit.ts';
import { CLEAN_SVG, ICON_LIMIT, jpeg, padPng, png } from './fixtures.ts';
import {
  ACTION,
  filePart,
  multipart,
  refusedFile,
  rejected,
  setup,
  success,
  upload,
  uploadAudits,
  writesNothing,
} from './kit.ts';

const h = useHarness();
const ICON = png(120, 120);

it('[AC-B1-36b#13] 先过权限再看文件：没有 content.page 传不合格文件得 10403，授权后同一文件才是 20001', async () => {
  const f = await setup(h);
  const member = await seed(h, f.appId);
  await grant(h, member, f.owner, ['content.article']);
  const { admin_token: token } = await signedIn(f, member);
  const bad = jpeg(120, 120);
  const denied = { reason: 'admin_permission_denied' };
  // The holder of content.page succeeds without any step-up token.
  await success(f, await upload(f, 'page_icon', ICON), 'png');
  await writesNothing(h, f, async () => {
    await rejected(await upload(f, 'page_icon', ICON, { token: null }), 10001);
    await rejected(await upload(f, 'page_icon', bad, { token }), 10403, denied);
    await rejected(await upload(f, 'page_icon', ICON, { token }), 10403, denied);
    await rejected(await upload(f, 'page_image', ICON, { token }), 10403, denied);
  });
  await grant(h, member, f.owner, ['content.page']);
  await writesNothing(h, f, async () => {
    await refusedFile(await upload(f, 'page_icon', bad, { token }), 'format');
  });
  await success(f, await upload(f, 'page_icon', ICON, { token }), 'png');
  const uploaders = (await uploadAudits(h, f)).map((row) => row.admin_id);
  expect(uploaders.sort()).toEqual([f.actor.id, member.id].sort());
});

it('[AC-B1-36b#14] purpose 不是两个取值之一 → 20001 [purpose]，什么都没写；两个取值都可传', async () => {
  const f = await setup(h);
  await success(f, await upload(f, 'page_image', ICON), 'png');
  await success(f, await upload(f, 'page_icon', ICON), 'png');
  await writesNothing(h, f, async () => {
    for (const purpose of ['popup', 'page_icons', 'PAGE_ICON', 'page-image']) {
      const response = await upload(f, purpose, ICON);
      await rejected(response, 20001, { fields: ['purpose'] }, purpose);
    }
  });
});

it('[AC-B1-36b#15] 只收一个名为 file 的分段：没有、改名、两个文件、多带字段 → 20001 [file]，什么都没写', async () => {
  const f = await setup(h);
  const body = multipart([filePart(ICON)]);
  await success(f, await upload(f, 'page_icon', ICON, { body }), 'png');
  await writesNothing(h, f, async () => {
    for (const { name, parts } of [
      { name: '没有分段', parts: [] },
      { name: '分段改名', parts: [filePart(ICON, 'image')] },
      { name: '两个文件', parts: [filePart(ICON), filePart(ICON)] },
      { name: '多带字段', parts: [filePart(ICON), { name: 'kind', bytes: Buffer.from('x') }] },
    ]) {
      const response = await upload(f, 'page_icon', ICON, { body: multipart(parts) });
      await rejected(response, 20001, undefined, name);
      expect(response.json().data, name).toMatchObject({ fields: ['file'] });
    }
  });
});

it.each([
  { purpose: 'page_image', ext: 'jpg', bytes: jpeg(750, 300) },
  { purpose: 'page_icon', ext: 'svg', bytes: CLEAN_SVG },
] as const)(
  '[AC-B1-36b#16] $purpose 上传成功写一条 image_asset_upload 日志，对象是返回的摘要，按 content.page 可查',
  async ({ purpose, ext, bytes }) => {
    const f = await setup(h);
    // Later than the sign-in rows, so the window below holds this upload only.
    f.clock.advanceMs(5000);
    const at = f.clock.now();
    const { asset } = await success(f, await upload(f, purpose, bytes), ext);
    const rows = await uploadAudits(h, f);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ app_id: f.appId, admin_id: f.actor.id, at });
    const view = {
      action: ACTION,
      target_type: 'image_asset',
      target_id: asset.sha256,
      permission: 'content.page',
    } as const;
    // The uploader, who holds content.page, finds the record; so does whoever filters by it.
    const own = await page(f, { ...windowAt(at), page_size: 200 });
    expect(own.items).toHaveLength(1);
    expect(own.items[0]).toMatchObject(view);
    await expectView(await reader(h, f.appId), windowAt(at), view);
  },
);

it('[AC-B1-36b#17] 没有 content.page 的人传什么都是 10403：分段、文件、purpose 不合格都一样，授权后才是各自的 20001', async () => {
  const f = await setup(h);
  const member = await seed(h, f.appId);
  await grant(h, member, f.owner, ['content.article']);
  const { admin_token: token } = await signedIn(f, member);
  const requests = [
    { name: '两个文件', purpose: 'page_icon', parts: [filePart(ICON), filePart(ICON)] },
    { name: '没有分段', purpose: 'page_icon', parts: [] },
    { name: '分段改名', purpose: 'page_icon', parts: [filePart(ICON, 'image')] },
    { name: '类型不对', purpose: 'page_icon', parts: [filePart(jpeg(120, 120))] },
    { name: '尺寸不对', purpose: 'page_icon', parts: [filePart(png(121, 120))] },
    { name: '超过大小', purpose: 'page_icon', parts: [filePart(padPng(ICON, ICON_LIMIT + 1))] },
    { name: 'purpose 不合法', purpose: 'popup', parts: [filePart(ICON)] },
  ];
  await writesNothing(h, f, async () => {
    for (const { name, purpose, parts } of requests) {
      const response = await upload(f, purpose, ICON, { token, body: multipart(parts) });
      await rejected(response, 10403, { reason: 'admin_permission_denied' }, name);
    }
  });
  await grant(h, member, f.owner, ['content.page']);
  await writesNothing(h, f, async () => {
    for (const { name, purpose, parts } of requests) {
      const response = await upload(f, purpose, ICON, { token, body: multipart(parts) });
      await rejected(response, 20001, undefined, name);
      const fields = [purpose === 'popup' ? 'purpose' : 'file'];
      expect(response.json().data, name).toMatchObject({ fields });
    }
  });
  await success(f, await upload(f, 'page_icon', ICON, { token }), 'png');
});
