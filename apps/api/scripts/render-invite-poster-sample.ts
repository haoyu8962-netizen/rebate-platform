// B1-15zgb: renders one sample invite poster to a directory, for looking at the template and for
// measuring time, memory and repeatability. No database, Redis, storage or environment variables.
//
// Usage (in the rebate-platform root):
//
//   node apps/api/scripts/render-invite-poster-sample.ts --out <directory>
//     [--background <PNG or JPEG, 1080x1920>] [--code <invite code>] [--landing-url <address>]
//     [--texts <JSON file>] [--repeat <1..300>]
//
// --texts holds an object with any of headline, slogan, code_label, scan_hint and bind_note; the
// others keep the bundled defaults. Without --background a plain brand-coloured one is used and
// saved as <directory>/background.png. --repeat renders the same input again in this process.
//
// Exit codes: 0 with one JSON line and <directory>/invite-poster.jpg; 2 with one JSON line
// {"ok":false,"reason",...} for an input that can never be rendered; 1 for wrong usage or any other
// failure, explained on stderr. After 1 or 2 no invite-poster.jpg is left, not even an older one.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import { defaultTexts } from '../src/modules/content/infra/texts-default.ts';
import { renderInvitePoster } from '../src/modules/content/poster/render.ts';
import {
  INVITE_POSTER_TEMPLATE_VERSION,
  POSTER_COLORS,
  POSTER_HEIGHT,
  POSTER_WIDTH,
  type InvitePosterImage,
  type InvitePosterTextName,
} from '../src/modules/content/poster/template.ts';
import { renderQrCodePng } from '../src/modules/platform/qrcode/index.ts';

const USAGE =
  'usage: node apps/api/scripts/render-invite-poster-sample.ts --out <directory> ' +
  '[--background <image>] [--code <code>] [--landing-url <address>] [--texts <JSON file>] ' +
  '[--repeat <1..300>]';
const OPTIONS = {
  out: { type: 'string' },
  background: { type: 'string' },
  code: { type: 'string' },
  'landing-url': { type: 'string' },
  texts: { type: 'string' },
  repeat: { type: 'string' },
} as const;
const POSTER_FILE = 'invite-poster.jpg';
const REPEAT_MAX = 300;

async function run(args: string[]): Promise<number> {
  const { values } = parseArgs({ args, options: OPTIONS });
  if (values.out === undefined || values.out === '') throw new Error(USAGE);
  const repeat = parseRepeat(values.repeat ?? '1');
  const code = values.code ?? 'K7M2QX';
  const input = {
    landing_url: values['landing-url'] ?? `https://share.example.test/i/${code}`,
    invite_code: code,
    texts: await readTexts(values.texts),
    background:
      values.background === undefined ? plainBackground() : await readFile(values.background),
  };
  await mkdir(values.out, { recursive: true });
  if (values.background === undefined) {
    await writeFile(join(values.out, 'background.png'), input.background);
  }

  const renderMs: number[] = [];
  const digests = new Set<string>();
  let image: InvitePosterImage | undefined;
  for (let round = 0; round < repeat; round += 1) {
    const startedAt = performance.now();
    const result = await renderInvitePoster(input, { qrPng: renderQrCodePng });
    renderMs.push(Math.round((performance.now() - startedAt) * 10) / 10);
    if (!result.ok) {
      await removePoster(values.out);
      printLine(result);
      return 2;
    }
    digests.add(createHash('sha256').update(result.bytes).digest('hex'));
    image = result;
  }
  if (image === undefined) throw new Error('nothing was rendered');
  const rssBytes = process.memoryUsage().rss;
  const file = join(values.out, POSTER_FILE);
  await writeFile(file, image.bytes);
  printLine({
    ok: true,
    file,
    sha256: createHash('sha256').update(image.bytes).digest('hex'),
    bytes: image.bytes.length,
    width: image.width,
    height: image.height,
    template_version: INVITE_POSTER_TEMPLATE_VERSION,
    qr: image.qr,
    drawn_texts: image.drawn_texts,
    render_ms: renderMs,
    rss_bytes: rssBytes,
    identical: digests.size === 1,
  });
  return 0;
}

function parseRepeat(value: string): number {
  const repeat = /^\d{1,3}$/.test(value) ? Number(value) : 0;
  if (repeat < 1 || repeat > REPEAT_MAX) {
    throw new Error(`--repeat must be an integer from 1 to ${REPEAT_MAX}\n${USAGE}`);
  }
  return repeat;
}

/** The bundled default texts with the file's overrides. */
async function readTexts(file: string | undefined): Promise<Record<InvitePosterTextName, string>> {
  const defaultText = (name: InvitePosterTextName): string => {
    const text = defaultTexts()[`invite.poster.${name}`];
    if (text === undefined) throw new Error(`no bundled default for invite.poster.${name}`);
    return text;
  };
  const texts: Record<InvitePosterTextName, string> = {
    headline: defaultText('headline'),
    slogan: defaultText('slogan'),
    code_label: defaultText('code_label'),
    scan_hint: defaultText('scan_hint'),
    bind_note: defaultText('bind_note'),
  };
  if (file === undefined) return texts;
  const overrides = JSON.parse(await readFile(file, 'utf8')) as unknown;
  if (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides)) {
    throw new Error('--texts must hold a JSON object');
  }
  for (const [name, text] of Object.entries(overrides)) {
    if (!isTextName(name, texts)) throw new Error(`--texts: unknown key ${JSON.stringify(name)}`);
    if (typeof text !== 'string') throw new Error(`--texts: ${name} must be a string`);
    texts[name] = text;
  }
  return texts;
}

function isTextName(name: string, texts: object): name is InvitePosterTextName {
  return Object.hasOwn(texts, name);
}

function plainBackground(): Buffer {
  const png = new PNG({ width: POSTER_WIDTH, height: POSTER_HEIGHT });
  png.data.fill(Buffer.from(`${POSTER_COLORS.brand.slice(1)}ff`, 'hex'));
  return PNG.sync.write(png);
}

function printLine(value: object): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function removePoster(directory: string): Promise<void> {
  await rm(join(directory, POSTER_FILE), { force: true });
}

/** --out even when the rest of the command line is wrong, to clear an older poster there. */
function outOf(args: string[]): string | undefined {
  const { out } = parseArgs({ args, options: OPTIONS, strict: false }).values;
  return typeof out === 'string' && out !== '' ? out : undefined;
}

function report(error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`render-invite-poster-sample: ${message}\n`);
}

const args = process.argv.slice(2);
try {
  process.exitCode = await run(args);
} catch (error) {
  process.exitCode = 1;
  report(error);
  const out = outOf(args);
  if (out !== undefined) await removePoster(out).catch(report);
}
