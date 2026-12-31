import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { CanvasKit, Font, Image, Paint, Surface } from 'canvaskit-wasm/full';
import { PNG } from 'pngjs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { QrCodeError, renderQrCodePng } from '../../platform/index.ts';
import { defaultTexts } from '../infra/texts-default.ts';
import {
  POSTER_FONT_FILES,
  createInvitePosterRenderer,
  packagedPosterSources,
  type InvitePosterDeps,
  type InvitePosterRenderer,
} from './render.ts';
import {
  POSTER_HEIGHT,
  POSTER_WIDTH,
  type InvitePosterInput,
  type InvitePosterResult,
  type InvitePosterTexts,
} from './template.ts';

// The library and the fonts take seconds to load on a busy machine.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

function defaultText(name: string): string {
  const text = defaultTexts()[`invite.poster.${name}`];
  if (text === undefined) throw new Error(`no default text ${name}`);
  return text;
}

const TEXTS: InvitePosterTexts = {
  headline: defaultText('headline'),
  slogan: defaultText('slogan'),
  code_label: defaultText('code_label'),
  scan_hint: defaultText('scan_hint'),
  bind_note: defaultText('bind_note'),
};

function backgroundPng(width: number, height: number): Buffer {
  const png = new PNG({ width, height });
  png.data.fill(Buffer.from('c44820ff', 'hex'));
  return PNG.sync.write(png);
}

const INPUT: InvitePosterInput = {
  background: backgroundPng(POSTER_WIDTH, POSTER_HEIGHT),
  landing_url: 'https://share.example.test/i/K7M2QX',
  invite_code: 'K7M2QX',
  texts: TEXTS,
};
const DEPS: InvitePosterDeps = { qrPng: renderQrCodePng };

/** What one render created, and the null results a test asks the library for. */
const observed: {
  objects: { isDeleted(): boolean }[];
  disposals: number;
  surfaces: number;
  texts: string[];
  fail: 'surface' | 'snapshot' | 'encode' | undefined;
} = { objects: [], disposals: 0, surfaces: 0, texts: [], fail: undefined };

function record<T extends { isDeleted(): boolean }>(object: T): T {
  observed.objects.push(object);
  return object;
}

function observeSnapshot(image: Image | null): Image | null {
  if (image === null) return null;
  record(image);
  if (observed.fail === 'encode') image.encodeToBytes = () => null;
  return image;
}

function observeSurface(surface: Surface | null): Surface | null {
  if (surface === null) return null;
  observed.surfaces += 1;
  record(surface);
  const dispose = surface.dispose.bind(surface);
  surface.dispose = () => {
    observed.disposals += 1;
    dispose();
  };
  const canvas = surface.getCanvas();
  const drawText = canvas.drawText.bind(canvas);
  canvas.drawText = (text, ...rest) => {
    observed.texts.push(text);
    drawText(text, ...rest);
  };
  surface.getCanvas = () => canvas;
  const snapshot = surface.makeImageSnapshot.bind(surface);
  surface.makeImageSnapshot = (() =>
    observed.fail === 'snapshot'
      ? null
      : observeSnapshot(snapshot())) as Surface['makeImageSnapshot'];
  return surface;
}

/** The real library, noting every object the renderer creates. */
function observe(CK: CanvasKit): CanvasKit {
  const replaced: Partial<Record<PropertyKey, unknown>> = {
    Font: new Proxy(CK.Font, {
      construct: (target, args) => record(Reflect.construct(target, args) as Font),
    }),
    Paint: new Proxy(CK.Paint, {
      construct: (target, args) => record(Reflect.construct(target, args) as Paint),
    }),
    MakeImageFromEncoded: (bytes: Uint8Array) => {
      const image = CK.MakeImageFromEncoded(bytes);
      return image === null ? null : record(image);
    },
    MakeSurface: (width: number, height: number) =>
      observed.fail === 'surface' ? null : observeSurface(CK.MakeSurface(width, height)),
  };
  return new Proxy(CK, {
    get: (target, key) => replaced[key] ?? (Reflect.get(target, key) as unknown),
  });
}

let CK: CanvasKit;
let render: InvitePosterRenderer;

beforeAll(async () => {
  CK = await packagedPosterSources.loadCanvasKit();
  render = createInvitePosterRenderer({
    loadCanvasKit: async () => observe(CK),
    readFont: packagedPosterSources.readFont,
  });
});

beforeEach(() => {
  observed.objects = [];
  observed.disposals = 0;
  observed.surfaces = 0;
  observed.texts = [];
  observed.fail = undefined;
});

const withText = (texts: Partial<InvitePosterTexts>): InvitePosterInput => ({
  ...INPUT,
  texts: { ...TEXTS, ...texts },
});

const reasonOf = (result: InvitePosterResult): string | null => (result.ok ? null : result.reason);

function expectAllReleased(surfaces: number): void {
  expect(observed.objects.length).toBeGreaterThan(0);
  expect(observed.objects.filter((object) => !object.isDeleted())).toHaveLength(0);
  expect(observed.surfaces).toBe(surfaces);
  expect(observed.disposals).toBe(surfaces);
}

describe('renderInvitePoster (BR-INV-18, BR-TEXT-17)', () => {
  it('[AC-B1-15zgb#1] 默认文案出一张 1080×1920 的 JPEG，再画一次字节相同，画完全部释放', async () => {
    const first = await render(INPUT, DEPS);
    expectAllReleased(1);
    const second = await render(INPUT, DEPS);
    if (!first.ok || !second.ok) throw new Error('expected two images');
    expect([...first.bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(first).toMatchObject({ width: 1080, height: 1920 });
    expect(Buffer.compare(first.bytes, second.bytes)).toBe(0);
    const image = CK.MakeImageFromEncoded(first.bytes);
    try {
      expect([image?.width(), image?.height()]).toEqual([1080, 1920]);
    } finally {
      image?.delete();
    }
  });

  it('[AC-B1-15zgb#3] 二维码内容就是传入的地址，纠错 M、静区 4，边长等于返回的 qr.size', async () => {
    const qrPng = vi.fn(renderQrCodePng);
    const result = await render(INPUT, { qrPng });
    if (!result.ok) throw new Error('expected an image');
    expect(qrPng.mock.calls).toEqual([
      [INPUT.landing_url, { errorCorrection: 'M', size: result.qr.size, margin: 4 }],
    ]);
  });

  it('[AC-B1-15zgb#32] drawn_texts 就是交给画布的每一段字：五句文案、邀请码、角标「推广」，没有别的', async () => {
    const result = await render(INPUT, DEPS);
    if (!result.ok) throw new Error('expected an image');
    expect(result.drawn_texts.map(({ element }) => element)).toEqual([
      'headline',
      'slogan',
      'code_label',
      'invite_code',
      'scan_hint',
      'bind_note',
      'ad_label',
    ]);
    expect(result.drawn_texts.flatMap(({ lines }) => lines)).toEqual(observed.texts);
    expect(result.drawn_texts[0]?.lines).toEqual(['好友邀请你', '注册凑狸']);
    expect(result.drawn_texts.at(-1)?.lines).toEqual(['推广']);
  });

  it('[AC-B1-15zgb#32] 只有一个字的标题没有第二行，清单里也不出现空行', async () => {
    const result = await render(withText({ headline: '好' }), DEPS);
    if (!result.ok) throw new Error('expected an image');
    expect(result.drawn_texts[0]).toEqual({ element: 'headline', lines: ['好'] });
    expect(observed.texts).not.toContain('');
  });

  it('[AC-B1-15zgb#5] 背景图尺寸不对、不是图片、PNG 或 JPEG 只剩一半：background_invalid；完整的 JPEG 可用', async () => {
    const poster = await render(INPUT, DEPS);
    if (!poster.ok) throw new Error('expected an image');
    const jpeg = Buffer.from(poster.bytes);
    const png = Buffer.from(INPUT.background);
    observed.objects = [];
    observed.surfaces = 0;
    observed.disposals = 0;
    for (const background of [
      backgroundPng(1080, 1919),
      backgroundPng(1079, 1920),
      Buffer.from('not an image'),
      Buffer.alloc(0),
      png.subarray(0, png.length / 2),
      jpeg.subarray(0, jpeg.length / 2),
    ]) {
      expect(await render({ ...INPUT, background }, DEPS)).toEqual({
        ok: false,
        reason: 'background_invalid',
      });
    }
    expectAllReleased(0);
    // Extra bytes after the end marker are fine.
    const background = Buffer.concat([jpeg, Buffer.from([0, 0])]);
    expect(reasonOf(await render({ ...INPUT, background }, DEPS))).toBeNull();
  });

  it('[AC-B1-15zgb#5] 表情、泰文、扩展 B 区汉字在两个字体里都是缺字，夹在中间也一样；默认五句都不缺', async () => {
    for (const character of ['😀', 'ก', '𠮷']) {
      for (const text of [character, `好友${character}邀请`]) {
        // The headline is drawn in bold, the slogan in regular.
        for (const element of ['headline', 'slogan'] as const) {
          expect(await render(withText({ [element]: text }), DEPS)).toEqual({
            ok: false,
            reason: 'missing_glyph',
            element,
          });
        }
      }
    }
    expectAllReleased(0);
    for (const text of Object.values(TEXTS)) {
      for (const element of ['headline', 'slogan'] as const) {
        const result = await render(withText({ [element]: text }), DEPS);
        expect(reasonOf(result)).not.toBe('missing_glyph');
      }
    }
  });

  it('[AC-B1-15zgb#5] 邀请码缺字、放不下、为空各报对应原因；正常邀请码能出图', async () => {
    const codes: [string, string][] = [
      ['K7ก', 'missing_glyph'],
      ['K7M2QX'.repeat(4), 'text_overflow'],
      ['  ', 'text_empty'],
    ];
    for (const [invite_code, reason] of codes) {
      expect(await render({ ...INPUT, invite_code }, DEPS)).toEqual({
        ok: false,
        reason,
        element: 'invite_code',
      });
    }
    expect(reasonOf(await render({ ...INPUT, invite_code: 'A1B2C3' }, DEPS))).toBeNull();
  });

  it('[AC-B1-15zgb#5] 文字缩到最小仍放不下：text_overflow；长一些但缩得下的能出图', async () => {
    const tooLong = { slogan: '好'.repeat(25), bind_note: '好'.repeat(400) };
    expect(await render(withText({ slogan: tooLong.slogan }), DEPS)).toEqual({
      ok: false,
      reason: 'text_overflow',
      element: 'slogan',
    });
    expect(await render(withText({ bind_note: tooLong.bind_note }), DEPS)).toEqual({
      ok: false,
      reason: 'text_overflow',
      element: 'bind_note',
    });
    expectAllReleased(0);
    expect(reasonOf(await render(withText({ slogan: '好'.repeat(24) }), DEPS))).toBeNull();
  });

  it('[AC-B1-15zgb#5] 文字为空或只有空白：text_empty；首尾带空白的能出图', async () => {
    for (const scan_hint of ['', ' \n ']) {
      expect(await render(withText({ scan_hint }), DEPS)).toEqual({
        ok: false,
        reason: 'text_empty',
        element: 'scan_hint',
      });
    }
    expect(reasonOf(await render(withText({ scan_hint: ' 扫码注册 ' }), DEPS))).toBeNull();
  });

  it('[AC-B1-15zgb#5] 多项不合格时先按原因、再按元素顺序报第一项', async () => {
    const texts = { headline: '', slogan: '好'.repeat(200), scan_hint: '😀', bind_note: 'ก' };
    const bad = withText(texts);
    const qrPng = vi.fn(renderQrCodePng);
    const failing = async (input: InvitePosterInput): Promise<unknown> => render(input, { qrPng });
    expect(await failing({ ...bad, background: Buffer.from('x') })).toEqual({
      ok: false,
      reason: 'background_invalid',
    });
    expect(await failing(bad)).toMatchObject({ reason: 'missing_glyph', element: 'scan_hint' });
    expect(
      await failing(withText({ headline: '', slogan: texts.slogan, scan_hint: '' })),
    ).toMatchObject({ reason: 'text_overflow', element: 'slogan' });
    expect(await failing(withText({ headline: '', scan_hint: '' }))).toMatchObject({
      reason: 'text_empty',
      element: 'headline',
    });
    expect(qrPng).not.toHaveBeenCalled();
  });

  it('[AC-B1-15zgb#5] 二维码抛 QrCodeError：qr_failed；抛别的错误照抛，都释放干净', async () => {
    const long = { ...INPUT, landing_url: `https://share.example.test/${'a'.repeat(1024)}` };
    expect(await render(long, DEPS)).toEqual({ ok: false, reason: 'qr_failed' });
    const refused = { qrPng: () => Promise.reject(new QrCodeError('encode_failed', 'no')) };
    expect(await render(INPUT, refused)).toEqual({ ok: false, reason: 'qr_failed' });
    const broken = { qrPng: () => Promise.reject(new TypeError('boom')) };
    await expect(render(INPUT, broken)).rejects.toThrow('boom');
    await expect(
      render(INPUT, { qrPng: () => Promise.resolve(Buffer.from('not a png')) }),
    ).rejects.toThrow('QR code');
    expectAllReleased(0);
  });

  it('[AC-B1-15zgb#8] 建画布、取快照、编码返回 null 都照抛（可重试），已建的对象全部释放', async () => {
    observed.fail = 'surface';
    await expect(render(INPUT, DEPS)).rejects.toThrow('surface');
    expectAllReleased(0);
    observed.fail = 'snapshot';
    await expect(render(INPUT, DEPS)).rejects.toThrow('snapshot');
    expectAllReleased(1);
    observed.fail = 'encode';
    await expect(render(INPUT, DEPS)).rejects.toThrow('JPEG');
    expectAllReleased(2);
    observed.fail = undefined;
    expect(reasonOf(await render(INPUT, DEPS))).toBeNull();
    expectAllReleased(3);
  });
});

describe('loading the library and the fonts', () => {
  const notAFont = (): Promise<Uint8Array> => Promise.resolve(Buffer.from('not a font'));

  it('[AC-B1-15zgb#5] 字体文件读到了但不是字体：font_invalid，先于其他原因；并发的首次渲染只加载一次', async () => {
    const loadCanvasKit = vi.fn(() => Promise.resolve(CK));
    const readFont = vi.fn(notAFont);
    const renderer = createInvitePosterRenderer({ loadCanvasKit, readFont });
    const bad = { ...INPUT, background: Buffer.from('x') };
    const results = await Promise.all([renderer(INPUT, DEPS), renderer(bad, DEPS)]);
    results.push(await renderer(INPUT, DEPS));
    expect(results).toEqual(Array(3).fill({ ok: false, reason: 'font_invalid' }));
    expect(loadCanvasKit).toHaveBeenCalledTimes(1);
    expect(readFont.mock.calls).toEqual([['regular'], ['bold']]);
  });

  it('[AC-B1-15zgb#5] 初始化失败照抛，下一次渲染重新初始化', async () => {
    const loadCanvasKit = vi
      .fn(() => Promise.resolve(CK))
      .mockRejectedValueOnce(new Error('wasm did not load'));
    const renderer = createInvitePosterRenderer({ loadCanvasKit, readFont: notAFont });
    await expect(renderer(INPUT, DEPS)).rejects.toThrow('wasm did not load');
    expect(reasonOf(await renderer(INPUT, DEPS))).toBe('font_invalid');
    expect(loadCanvasKit).toHaveBeenCalledTimes(2);
  });

  it('[AC-B1-15zgb#5] 读不到字体文件照抛，不算 font_invalid；下一次重读字体，不重新初始化', async () => {
    const loadCanvasKit = vi.fn(() => Promise.resolve(CK));
    const readFont = vi.fn(notAFont).mockRejectedValueOnce(new Error('ENOENT'));
    const renderer = createInvitePosterRenderer({ loadCanvasKit, readFont });
    await expect(renderer(INPUT, DEPS)).rejects.toThrow('ENOENT');
    expect(reasonOf(await renderer(INPUT, DEPS))).toBe('font_invalid');
    expect(loadCanvasKit).toHaveBeenCalledTimes(1);
  });

  it('[AC-B1-15zgb#7] 字体目录的 README 写着两个字体文件实际的 SHA-256', () => {
    const readme = readFileSync(new URL('README.md', POSTER_FONT_FILES.regular), 'utf8');
    for (const file of Object.values(POSTER_FONT_FILES)) {
      const digest = createHash('sha256').update(readFileSync(file)).digest('hex');
      const row = readme.split('\n').find((line) => line.includes(digest));
      expect(row).toContain(file.pathname.split('/').at(-1));
    }
  });
});
