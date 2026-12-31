import { JPEG } from '../popup-assets/fixtures.ts';
import { chunk, png, withDimensions } from '../platform-icons/sanitize/png-fixtures.ts';

export { png };
export const IMAGE_LIMIT = 1_000_000;
export const ICON_LIMIT = 102_400;

/** Only IHDR carries the size: for sizes that are impossible (0) or too heavy to encode here. */
export const headerPng = (width: number, height: number) =>
  withDimensions(png(1, 1), width, height);

/** Grows a PNG to exactly `size` bytes with one legal tEXt chunk after IHDR. */
export function padPng(source: Buffer, size: number): Buffer {
  const keyword = Buffer.from('Comment\u0000');
  const text = Buffer.alloc(size - source.length - 12 - keyword.length, 0x20);
  return Buffer.concat([
    source.subarray(0, 33),
    chunk('tEXt', Buffer.concat([keyword, text])),
    source.subarray(33),
  ]);
}

const SOF0 = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08]);
/** The popup kit's synthetic JPEG with its frame header (SOF) set to the given size. */
export function jpeg(width: number, height: number, progressive = false): Buffer {
  const bytes = Buffer.from(JPEG);
  const at = bytes.indexOf(SOF0);
  if (at < 0) throw new Error('fixture JPEG has no SOF0');
  if (progressive) bytes[at + 1] = 0xc2;
  bytes.writeUInt16BE(height, at + 5);
  bytes.writeUInt16BE(width, at + 7);
  return bytes;
}

/** SOI (2 bytes) and the JFIF APP0 segment (18 bytes) stay first. */
const AFTER_APP0 = 20;
function segment(marker: number, data: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}
function insertSegments(source: Buffer, segments: readonly Buffer[]): Buffer {
  return Buffer.concat([source.subarray(0, AFTER_APP0), ...segments, source.subarray(AFTER_APP0)]);
}

/** Grows a JPEG to exactly `size` bytes with legal comment segments before its SOF. */
export function padJpeg(source: Buffer, size: number): Buffer {
  const segments: Buffer[] = [];
  let rest = size - source.length;
  while (rest > 0) {
    let total = Math.min(rest, 65_000);
    // A segment takes at least 4 bytes: never leave a shorter remainder.
    if (rest - total > 0 && rest - total < 4) total -= 4;
    segments.push(segment(0xfe, Buffer.alloc(total - 4, 0x20)));
    rest -= total;
  }
  return insertSegments(source, segments);
}

/** A metadata segment (APP1) carrying a whole thumbnail JPEG, whose SOF is not the picture's. */
export function withThumbnail(source: Buffer, thumbnail: Buffer): Buffer {
  return insertSegments(source, [
    segment(0xe1, Buffer.concat([Buffer.from('Exif\u0000\u0000'), thumbnail])),
  ]);
}

export const svg = (body: string, attributes = 'viewBox="0 0 24 24"') =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>${body}</svg>`);
const ART = '<path fill="#ff6600" d="M4 4h16v16H4z"/>';
export const CLEAN_SVG = svg(ART);
/** Trailing white space after the root element is legal XML. */
export const padSvg = (size: number) =>
  Buffer.concat([CLEAN_SVG, Buffer.alloc(size - CLEAN_SVG.length, 0x20)]);

export const CLEAN_SVGS = [
  { name: '只有 viewBox', bytes: CLEAN_SVG },
  { name: '宽高不是 120×120', bytes: svg(ART, 'width="64" height="32" viewBox="0 0 24 24"') },
  {
    name: '带 XML 声明',
    bytes: Buffer.concat([Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n'), CLEAN_SVG]),
  },
] as const;

/** Clean icons that differ in their outline only. */
export const OUTLINES = ['M12 3l9 18H3z', 'M10 3h4v18h-4z'] as const;
export const outlineSvg = (d: string) => svg(`<path fill="#ff6600" d="${d}"/>`);

/** Every sample keeps the harmless artwork next to exactly one kind of unsafe content. */
export const UNSAFE_SVGS = [
  { name: '脚本元素', bytes: svg(`<script>alert(1)</script>${ART}`) },
  { name: '根元素事件属性', bytes: svg(ART, 'viewBox="0 0 24 24" onload="alert(1)"') },
  { name: '图形事件属性', bytes: svg(`<rect width="2" height="2" onclick="alert(1)"/>${ART}`) },
  { name: '脚本链接', bytes: svg(`<a href="javascript:alert(1)">${ART}</a>`) },
  { name: '外部图片', bytes: svg(`<image href="https://outside.test/a.png"/>${ART}`) },
  {
    name: '外部填充引用',
    bytes: svg(`<path d="M0 0h2v2z" fill="url(https://outside.test/a.svg#g)"/>${ART}`),
  },
  {
    name: '样式外部导入',
    bytes: svg(`<style>@import url("https://outside.test/a.css");</style>${ART}`),
  },
  {
    name: '嵌入网页',
    bytes: svg(`<foreignObject><iframe src="https://outside.test/"/></foreignObject>${ART}`),
  },
] as const;

/** Neither PNG, JPEG nor SVG by content. */
export const OTHER_TYPES = [
  {
    name: 'GIF',
    bytes: Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'),
  },
  {
    name: 'WebP',
    bytes: Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64'),
  },
  { name: '纯文本', bytes: Buffer.from('plain text, not a picture') },
] as const;
