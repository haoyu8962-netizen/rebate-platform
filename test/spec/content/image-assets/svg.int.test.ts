import { expect, it, vi } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { elements, parse } from '../platform-icons/sanitize/kit.ts';
import {
  CLEAN_SVG,
  CLEAN_SVGS,
  ICON_LIMIT,
  OUTLINES,
  outlineSvg,
  padSvg,
  UNSAFE_SVGS,
} from './fixtures.ts';
import {
  digest,
  expectUploadLogs,
  refusedFile,
  setup,
  state,
  success,
  upload,
  uploadAudits,
  writesNothing,
  type Asset,
} from './kit.ts';

const h = useHarness();

it('[AC-B1-36b#10] page_icon 收干净的 SVG：不限尺寸、不带宽高，图形还在；重传同址', async () => {
  const f = await setup(h);
  const uploaded: string[] = [];
  const disguise = { filename: 'icon.png', mimetype: 'image/png' };
  for (const { name, bytes } of CLEAN_SVGS) {
    const response = await upload(f, 'page_icon', bytes, disguise);
    const { asset, stored } = await success(f, response, 'svg', name);
    expect(Object.keys(asset).sort(), name).toEqual(['bytes', 'sha256', 'url']);
    expect(elements(parse(stored), 'path'), name).toHaveLength(1);
    uploaded.push(asset.sha256);
    await expectUploadLogs(h, f, uploaded, name);
    const again = await success(f, await upload(f, 'page_icon', bytes), 'svg', name);
    expect(again.asset, name).toEqual(asset);
    // The same person uploading the same icon again is logged again.
    uploaded.push(asset.sha256);
    await expectUploadLogs(h, f, uploaded, name);
  }
});

it('[AC-B1-36b#11] SVG 按原文件算大小：正好 102400 字节可传，多一字节 → too_large 且什么都没写', async () => {
  const f = await setup(h);
  await success(f, await upload(f, 'page_icon', padSvg(ICON_LIMIT)), 'svg');
  await writesNothing(h, f, async () => {
    await refusedFile(await upload(f, 'page_icon', padSvg(ICON_LIMIT + 1)), 'too_large');
  });
});

it.each(UNSAFE_SVGS)(
  '[AC-B1-36b#12] 含$name的 SVG：要么清洗后保存并按清洗后内容算摘要，要么 svg_unconvertible，原文不入库',
  async ({ bytes }) => {
    const f = await setup(h);
    await success(f, await upload(f, 'page_icon', CLEAN_SVG), 'svg');
    const before = await state(h, f);
    const put = vi.spyOn(f.media, 'put');
    let response: Awaited<ReturnType<typeof upload>>;
    let puts: number;
    try {
      response = await upload(f, 'page_icon', bytes);
      puts = put.mock.calls.length;
    } finally {
      put.mockRestore();
    }
    if (response.statusCode === 200) {
      const { asset, stored } = await success(f, response, 'svg');
      expect(asset.sha256).not.toBe(digest(bytes));
      const text = stored.toString('utf8');
      expect(text).not.toMatch(/<script|<foreignObject|<iframe|javascript:|alert|@import/i);
      expect(text).not.toContain('outside.test');
      for (const element of elements(parse(stored))) {
        for (const attribute of Array.from(element.attributes)) {
          expect(attribute.name).not.toMatch(/^on/i);
        }
      }
      expect(await uploadAudits(h, f)).toHaveLength(2);
      // Nothing but the returned file was stored on the way.
      expect(f.files()).toEqual([...new Set([...before.files, asset.sha256])].sort());
    } else {
      await refusedFile(response, 'svg_unconvertible');
      // Not even a half-cleaned file, nor a record under any other action.
      expect(puts).toBe(0);
      expect(await state(h, f)).toEqual(before);
    }
    expect(f.media.get(digest(bytes))).toBeUndefined();
  },
);

it('[AC-B1-36b#19] 两张图形不同的干净 SVG 各存各的：摘要与地址不同，取回的内容里是各自原来的图形', async () => {
  const f = await setup(h);
  const assets: Asset[] = [];
  for (const d of OUTLINES) {
    const response = await upload(f, 'page_icon', outlineSvg(d));
    const { asset, stored } = await success(f, response, 'svg', d);
    const outlines = elements(parse(stored), 'path').map((path) => path.getAttribute('d'));
    expect(outlines, d).toEqual([d]);
    assets.push(asset);
  }
  expect(new Set(assets.map((asset) => asset.sha256)).size).toBe(OUTLINES.length);
  expect(new Set(assets.map((asset) => asset.url)).size).toBe(OUTLINES.length);
});
