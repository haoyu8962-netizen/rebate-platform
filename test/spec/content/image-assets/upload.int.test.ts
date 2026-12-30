import { expect, it, vi } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import {
  CLEAN_SVG,
  headerPng,
  ICON_LIMIT,
  IMAGE_LIMIT,
  jpeg,
  OTHER_TYPES,
  padJpeg,
  padPng,
  png,
  withThumbnail,
} from './fixtures.ts';
import {
  digest,
  expectUploadLogs,
  MEDIA_BASE,
  refusedFile,
  rejected,
  setup,
  snapshot,
  state,
  success,
  upload,
  uploadAudits,
  writesNothing,
} from './kit.ts';

const h = useHarness();

it.each([
  { purpose: 'page_image', ext: 'png', width: 750, height: 300, bytes: png(750, 300) },
  { purpose: 'page_image', ext: 'jpg', width: 750, height: 300, bytes: jpeg(750, 300) },
  { purpose: 'page_icon', ext: 'png', width: 120, height: 120, bytes: png(120, 120) },
] as const)(
  '[AC-B1-36b#3] $purpose 传 $ext：返回地址、摘要、字节数与像素宽高，原样存下；重传同址，不动页面',
  async ({ purpose, ext, width, height, bytes }) => {
    const f = await setup(h);
    const before = await snapshot(h, f.appId);
    const first = await success(f, await upload(f, purpose, bytes), ext);
    expect(first.asset).toEqual({
      url: `${MEDIA_BASE}${digest(bytes)}.${ext}`,
      sha256: digest(bytes),
      bytes: bytes.length,
      width,
      height,
    });
    expect(first.stored.equals(bytes)).toBe(true);
    await expectUploadLogs(h, f, [digest(bytes)]);
    const second = await success(f, await upload(f, purpose, bytes), ext);
    expect(second.asset).toEqual(first.asset);
    // The same person uploading the same picture again is logged again.
    await expectUploadLogs(h, f, [digest(bytes), digest(bytes)]);
    const after = await snapshot(h, f.appId);
    expect(after.pages).toEqual(before.pages);
    expect(after.versions).toEqual(before.versions);
  },
);

it('[AC-B1-36b#4] 类型只看文件内容：改名、改声明类型的 PNG 仍是 png，JPEG 仍是 jpg', async () => {
  const f = await setup(h);
  const asJpeg = { filename: 'picture.jpg', mimetype: 'image/jpeg' };
  const asPng = { filename: 'picture.png', mimetype: 'image/png' };
  await success(f, await upload(f, 'page_image', png(30, 20), asJpeg), 'png');
  await success(f, await upload(f, 'page_icon', png(120, 120), asJpeg), 'png');
  const { asset } = await success(f, await upload(f, 'page_image', jpeg(30, 20), asPng), 'jpg');
  expect(asset).toMatchObject({ width: 30, height: 20 });
});

it.each([
  {
    purpose: 'page_image',
    allowed: png(120, 120),
    refused: [...OTHER_TYPES, { name: 'SVG', bytes: CLEAN_SVG }],
  },
  {
    purpose: 'page_icon',
    allowed: png(120, 120),
    refused: [...OTHER_TYPES, { name: 'JPEG', bytes: jpeg(120, 120) }],
  },
] as const)(
  '[AC-B1-36b#5] $purpose 不收的类型冒充 PNG 上传 → 20001 [file] format，不存文件、不写日志',
  async ({ purpose, allowed, refused }) => {
    const f = await setup(h);
    const disguise = { filename: 'picture.png', mimetype: 'image/png' };
    await success(f, await upload(f, purpose, allowed, disguise), 'png');
    await writesNothing(h, f, async () => {
      for (const { name, bytes } of refused) {
        await refusedFile(await upload(f, purpose, bytes, disguise), 'format', name);
      }
    });
  },
);

it.each([
  { purpose: 'page_image', ext: 'png', limit: IMAGE_LIMIT, pad: padPng, source: png(750, 300) },
  { purpose: 'page_image', ext: 'jpg', limit: IMAGE_LIMIT, pad: padJpeg, source: jpeg(750, 300) },
  { purpose: 'page_icon', ext: 'png', limit: ICON_LIMIT, pad: padPng, source: png(120, 120) },
] as const)(
  '[AC-B1-36b#6] $purpose 的 $ext 正好 $limit 字节可传，多一字节 → too_large 且什么都没写',
  async ({ purpose, ext, limit, pad, source }) => {
    const f = await setup(h);
    const { asset } = await success(f, await upload(f, purpose, pad(source, limit)), ext);
    expect(asset.bytes).toBe(limit);
    await writesNothing(h, f, async () => {
      await refusedFile(await upload(f, purpose, pad(source, limit + 1)), 'too_large');
    });
  },
);

it('[AC-B1-36b#7] page_image 宽、高各自 1 与 4096 像素可传，0 与 4097 → dimensions 且什么都没写', async () => {
  const f = await setup(h);
  for (const [width, height] of [
    [1, 1],
    [4096, 1],
    [1, 4096],
  ] as const) {
    const label = `${width}×${height}`;
    const asPng = await upload(f, 'page_image', png(width, height));
    expect((await success(f, asPng, 'png', label)).asset).toMatchObject({ width, height });
    const asJpeg = await upload(f, 'page_image', jpeg(width, height));
    expect((await success(f, asJpeg, 'jpg', label)).asset).toMatchObject({ width, height });
  }
  const largest = { width: 4096, height: 4096 };
  const largestPng = await upload(f, 'page_image', headerPng(4096, 4096));
  expect((await success(f, largestPng, 'png', '4096×4096')).asset).toMatchObject(largest);
  const largestJpeg = await upload(f, 'page_image', jpeg(4096, 4096));
  expect((await success(f, largestJpeg, 'jpg', '4096×4096')).asset).toMatchObject(largest);
  await writesNothing(h, f, async () => {
    for (const { name, bytes } of [
      { name: 'PNG 宽 0', bytes: headerPng(0, 1) },
      { name: 'PNG 高 0', bytes: headerPng(1, 0) },
      { name: 'JPEG 宽 0', bytes: jpeg(0, 1) },
      { name: 'JPEG 高 0', bytes: jpeg(1, 0) },
      { name: 'PNG 宽 4097', bytes: png(4097, 1) },
      { name: 'PNG 高 4097', bytes: png(1, 4097) },
      { name: 'JPEG 宽 4097', bytes: jpeg(4097, 1) },
      { name: 'JPEG 高 4097', bytes: jpeg(1, 4097) },
    ]) {
      await refusedFile(await upload(f, 'page_image', bytes), 'dimensions', name);
    }
  });
});

it('[AC-B1-36b#8] JPEG 尺寸取图片自己的 SOF：渐进式可读，元数据里缩略图的 SOF 不算数', async () => {
  const f = await setup(h);
  const progressive = await upload(f, 'page_image', jpeg(750, 300, true));
  expect((await success(f, progressive, 'jpg')).asset).toMatchObject({ width: 750, height: 300 });
  const small = await upload(f, 'page_image', withThumbnail(jpeg(640, 200), jpeg(4097, 4097)));
  expect((await success(f, small, 'jpg')).asset).toMatchObject({ width: 640, height: 200 });
  await writesNothing(h, f, async () => {
    const large = withThumbnail(jpeg(4097, 200), jpeg(160, 50));
    await refusedFile(await upload(f, 'page_image', large), 'dimensions');
  });
});

it('[AC-B1-36b#9] page_icon 的 PNG 只收正好 120×120，差一像素 → dimensions 且什么都没写', async () => {
  const f = await setup(h);
  const exact = await upload(f, 'page_icon', png(120, 120));
  expect((await success(f, exact, 'png')).asset).toMatchObject({ width: 120, height: 120 });
  await writesNothing(h, f, async () => {
    for (const [width, height] of [
      [119, 120],
      [120, 119],
      [121, 120],
      [120, 121],
      [240, 240],
    ] as const) {
      const response = await upload(f, 'page_icon', png(width, height));
      await refusedFile(response, 'dimensions', `${width}×${height}`);
    }
  });
  expect(await uploadAudits(h, f)).toHaveLength(1);
});

it.each([
  { purpose: 'page_image', ext: 'jpg', bytes: jpeg(750, 300) },
  { purpose: 'page_icon', ext: 'png', bytes: png(120, 120) },
  { purpose: 'page_icon', ext: 'svg', bytes: CLEAN_SVG },
] as const)(
  '[AC-B1-36b#18] $purpose 传 $ext 时媒体库存不进去 → 50001，不写成功日志；恢复后重传成功，只有这一条日志',
  async ({ purpose, ext, bytes }) => {
    const f = await setup(h);
    const before = await state(h, f);
    const unavailable = new Error('synthetic media unavailable');
    const put = vi.spyOn(f.media, 'put').mockRejectedValue(unavailable);
    try {
      await rejected(await upload(f, purpose, bytes), 50001);
      expect(put).toHaveBeenCalled();
      expect(await state(h, f)).toEqual(before);
    } finally {
      put.mockRestore();
    }
    const { asset } = await success(f, await upload(f, purpose, bytes), ext);
    await expectUploadLogs(h, f, [asset.sha256]);
  },
);
