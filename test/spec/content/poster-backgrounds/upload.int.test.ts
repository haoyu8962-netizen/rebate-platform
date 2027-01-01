import { expect, it, vi } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { CLEAN_SVG, jpeg, OTHER_TYPES, padJpeg, padPng } from '../image-assets/fixtures.ts';
import { JPG, LIMIT, picture, PNG, posterPng } from './fixtures.ts';
import {
  digest,
  list,
  listed,
  logged,
  make,
  MEDIA_BASE,
  otherApp,
  poster,
  rejected,
  rows,
  setup,
  tables,
  tick,
  upload,
  writesNothing,
} from './kit.ts';

const h = useHarness();

it.each([
  { ext: 'png', bytes: PNG },
  { ext: 'jpg', bytes: JPG },
] as const)('[AC-B1-15zg#4] 合格的 $ext 上传后待审核，原样存下', async ({ ext, bytes }) => {
  const f = await setup(h);
  const at = tick(f);
  const saved = await poster(await upload(f, bytes));
  const sha256 = digest(bytes);
  expect(saved).toMatchObject({
    version: 1,
    url: `${MEDIA_BASE}${sha256}.${ext}`,
    width: 1080,
    height: 1920,
    bytes: bytes.length,
    status: 'pending',
    uploaded_by: f.actor.username,
    uploaded_at: at.toISOString(),
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    disabled_by: null,
    disabled_at: null,
  });
  expect(f.files()).toEqual([sha256]);
  expect(Buffer.from(f.media.get(sha256)!).equals(bytes)).toBe(true);
  const stored = await rows(h, f.appId);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({
    id: saved.id,
    version: 1,
    sha256,
    format: ext,
    bytes: bytes.length,
    width: 1080,
    height: 1920,
    uploaded_by: f.actor.username,
    uploaded_by_admin_id: f.actor.id,
    review_result: null,
    disabled_at: null,
  });
});

it('[AC-B1-15zg#5] 版本号每个 App 从 1 递增；同一张图传两次是两条记录、同一个地址', async () => {
  const f = await setup(h);
  const first = await poster(await upload(f, PNG));
  const again = await poster(await upload(f, PNG));
  const third = await poster(await upload(f, JPG));
  expect([first, again, third].map(({ version }) => version)).toEqual([1, 2, 3]);
  expect(again.id).not.toBe(first.id);
  expect(again.url).toBe(first.url);
  const g = await otherApp(h, f);
  expect((await poster(await upload(g, PNG))).version).toBe(1);
  expect((await poster(await upload(g, JPG))).version).toBe(2);
  expect(await rows(h, f.appId)).toHaveLength(3);
});

it('[AC-B1-15zg#6] 上传不改变启用中的那张，也不改变 active_version', async () => {
  const f = await setup(h);
  const active = await make(f, 'active', picture(1));
  tick(f);
  const pending = await poster(await upload(f, picture(2)));
  expect(pending).toMatchObject({ version: 2, status: 'pending' });
  const after = await listed(await list(f));
  expect(after.active_version).toBe(1);
  expect(after.items).toEqual([pending, active]);
});

it('[AC-B1-15zg#7] 类型只看文件内容，不看文件名与声明的类型', async () => {
  const f = await setup(h);
  const asText = await upload(f, PNG, { filename: 'poster.jpg', mimetype: 'text/plain' });
  expect((await poster(asText)).url).toBe(`${MEDIA_BASE}${digest(PNG)}.png`);
  const asPng = await upload(f, JPG, { filename: 'poster.png', mimetype: 'image/png' });
  expect((await poster(asPng)).url).toBe(`${MEDIA_BASE}${digest(JPG)}.jpg`);
  expect((await rows(h, f.appId)).map((row) => row['format'])).toEqual(['png', 'jpg']);
});

it('[AC-B1-15zg#8] 不带透明通道的 PNG 三种颜色类型都收：真彩、灰度、调色板', async () => {
  const f = await setup(h);
  for (const colorType of [2, 0, 3] as const) {
    const bytes = posterPng(colorType);
    const saved = await poster(await upload(f, bytes), `颜色类型 ${colorType}`);
    expect(saved).toMatchObject({ status: 'pending', width: 1080, height: 1920 });
    expect(saved.url).toBe(`${MEDIA_BASE}${digest(bytes)}.png`);
  }
});

interface Refusal {
  name: string;
  reason: 'format' | 'too_large' | 'dimensions';
  good: Buffer;
  bad: { name: string; bytes: Buffer }[];
}
const SIZES = [
  [1079, 1920],
  [1080, 1919],
  [1920, 1080],
] as const;
const REFUSALS: Refusal[] = [
  {
    name: 'PNG 尺寸不对',
    reason: 'dimensions',
    good: PNG,
    bad: SIZES.map(([width, height]) => ({
      name: `${width}×${height}`,
      bytes: posterPng(2, { width, height }),
    })),
  },
  {
    name: 'JPEG 尺寸不对',
    reason: 'dimensions',
    good: JPG,
    bad: SIZES.map(([width, height]) => ({
      name: `${width}×${height}`,
      bytes: jpeg(width, height),
    })),
  },
  {
    name: 'PNG 多一字节',
    reason: 'too_large',
    good: padPng(PNG, LIMIT),
    bad: [{ name: '1000001 字节', bytes: padPng(PNG, LIMIT + 1) }],
  },
  {
    name: 'JPEG 多一字节',
    reason: 'too_large',
    good: padJpeg(JPG, LIMIT),
    bad: [{ name: '1000001 字节', bytes: padJpeg(JPG, LIMIT + 1) }],
  },
  {
    name: '别的类型改名 .png',
    reason: 'format',
    good: PNG,
    bad: [...OTHER_TYPES, { name: 'SVG', bytes: CLEAN_SVG }],
  },
  {
    name: '真彩带 alpha 通道',
    reason: 'format',
    good: posterPng(2),
    bad: [
      { name: '像素全透明', bytes: posterPng(6) },
      { name: '像素都不透明', bytes: posterPng(6, { alpha: 255 }) },
    ],
  },
  {
    name: '灰度带 alpha 通道',
    reason: 'format',
    good: posterPng(0),
    bad: [{ name: '灰度加 alpha', bytes: posterPng(4) }],
  },
  {
    name: '调色板带 tRNS',
    reason: 'format',
    good: posterPng(3),
    bad: [{ name: 'tRNS', bytes: posterPng(3, { trns: Buffer.from([0]) }) }],
  },
  {
    name: '真彩带 tRNS',
    reason: 'format',
    good: posterPng(2),
    bad: [{ name: 'tRNS', bytes: posterPng(2, { trns: Buffer.alloc(6) }) }],
  },
  {
    name: '灰度带 tRNS',
    reason: 'format',
    good: posterPng(0),
    bad: [{ name: 'tRNS', bytes: posterPng(0, { trns: Buffer.alloc(2) }) }],
  },
  {
    name: 'PNG 缺 IEND',
    reason: 'format',
    good: PNG,
    bad: [{ name: '去掉末尾 12 字节', bytes: PNG.subarray(0, -12) }],
  },
  {
    name: 'JPEG 缺 FF D9',
    reason: 'format',
    good: JPG,
    bad: [{ name: '去掉末尾 2 字节', bytes: JPG.subarray(0, -2) }],
  },
];

it.each(REFUSALS)('[AC-B1-15zg#9] $name → $reason，不写入', async ({ reason, good, bad }) => {
  const f = await setup(h);
  const declared = { filename: 'poster.png', mimetype: 'image/png' };
  await writesNothing(h, f, async () => {
    for (const { name, bytes } of bad) {
      const sent = await upload(f, bytes, declared);
      await rejected(sent, 20001, { fields: ['file'], reason }, name);
    }
  });
  const saved = await poster(await upload(f, good, declared), '相邻正例');
  expect(saved).toMatchObject({ status: 'pending', bytes: good.length });
  expect(await rows(h, f.appId)).toHaveLength(1);
});

it('[AC-B1-15zg#10] 存文件失败 → 50001，没有新行和日志；恢复后重传成功', async () => {
  const f = await setup(h);
  const before = await tables(h);
  const unavailable = new Error('synthetic media unavailable');
  const put = vi.spyOn(f.media, 'put').mockRejectedValue(unavailable);
  try {
    await rejected(await upload(f, PNG), 50001);
    expect(put).toHaveBeenCalled();
    expect(await tables(h)).toEqual(before);
  } finally {
    put.mockRestore();
  }
  const { result, logs } = await logged(h, f, async () => poster(await upload(f, PNG)));
  expect(logs).toHaveLength(1);
  expect((await rows(h, f.appId)).map((row) => row['id'])).toEqual([result.id]);
});
