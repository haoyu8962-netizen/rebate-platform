// B3-06d · BR-AI-06 细则补条 (2026-11-12): implementer unit tests for the outbound filter, the
// sentence buffer and the guard. The rule tests live in test/spec/agent/output-guard-addenda.
import { performance } from 'node:perf_hooks';
import { expect, it } from 'vitest';

import { createSentenceBuffer } from './buffer.ts';
import { filterSegment } from './filter.ts';
import { createOutputGuard } from './output-guard.ts';
import type { GuardSummary } from './output-guard.ts';

async function run(
  deltas: readonly string[],
  bufferMaxChars?: number,
): Promise<{ text: string; calls: string[]; summary: GuardSummary }> {
  const calls: string[] = [];
  const guard = createOutputGuard({
    review: {
      review: (text) => {
        calls.push(text);
        return Promise.resolve('pass');
      },
    },
    ...(bufferMaxChars === undefined ? {} : { bufferMaxChars }),
  });
  let text = '';
  for (const delta of deltas) {
    for (const emit of await guard.push(delta)) if (emit.kind === 'text') text += emit.text;
  }
  for (const emit of await guard.end()) if (emit.kind === 'text') text += emit.text;
  return { text, calls, summary: guard.summary() };
}

/** Whole, one code point at a time, and cut at every UTF-16 offset. */
async function everySplit(input: string): Promise<string[]> {
  const texts = [(await run([input])).text, (await run(Array.from(input))).text];
  for (let cut = 1; cut < input.length; cut += 1) {
    texts.push((await run([input.slice(0, cut), input.slice(cut)])).text);
  }
  return texts;
}

it.each([
  ['券后 29.9', '券后见卡片'],
  ['原价：199，现价 99', '原价：见卡片，现价见卡片'],
  ['价格 : 100', '价格 :见卡片'],
  ['仅需　９．９', '仅需见卡片'],
  ['特价\t29元', '特价见卡片'],
  ['到手 29', '见卡片'],
  ['到手价29.9很划算', '到手价见卡片很划算'],
])('[AC-B3-06d#1] price word number %s → %s (only the number is replaced)', (input, output) => {
  expect(filterSegment(input)).toEqual({ text: output, hits: ['amount'] });
});

it.each(['第 2 个', '256G 版本', '价格实惠，3件装', '价格：\n100', '现价\n99'])(
  '[AC-B3-06d#2] %j is not a price: no price word right before the number',
  (input) => {
    expect(filterSegment(input)).toEqual({ text: input, hits: [] });
  },
);

it('[AC-B3-06d#2] a price word before a long run of spaces stays linear', () => {
  const input = `价格${' '.repeat(50_000)}好`;
  const start = performance.now();
  expect(filterSegment(input)).toEqual({ text: input, hits: [] });
  expect(performance.now() - start).toBeLessThan(2000);
});

it.each([
  ['100-200元', '见卡片'],
  ['大概100 ～ 200 元', '大概见卡片'],
  ['100　到　200块', '见卡片'],
  ['100\t至\t200元', '见卡片'],
  ['1-2-3元', '见卡片'],
  ['A-200元', 'A-见卡片'],
  ['送到200元', '送到见卡片'],
  ['¥100-200', '见卡片-200'],
  ['2024-11-11 29元', '2024-11-11见卡片'],
])('[AC-B3-06d#4] range %s → %s (left Arabic number and connector join the hit)', (input, out) => {
  expect(filterSegment(input).text).toBe(out);
});

it.each([
  ['100　到　', '200 元'],
  ['100\t-\t', '200 元'],
  ['100 ~ ', '200 元'],
  ['100 ～ ', '200 元'],
  ['100至', '200元'],
  ['100 至 ', '200元'],
])(
  '[AC-B3-06d#6] %j ending on the 60th code point keeps the left number for %j',
  async (left, right) => {
    const prefix = '好'.repeat(60 - Array.from(left).length);
    const buffer = createSentenceBuffer();
    expect(buffer.push(prefix + left)).toEqual([prefix]);
    expect([...buffer.push(right), ...buffer.end()]).toEqual([left + right]);
    for (const deltas of [[prefix + left + right], Array.from(prefix + left + right)]) {
      const result = await run(deltas);
      expect(result.text).toBe(`${prefix}见卡片`);
      expect(result.summary.filterHits).toEqual(['amount']);
    }
  },
);

it.each(['\n', '\r\n'])('[AC-B3-06d#8] a line ending in a number (%j) holds that number', (lb) => {
  const buffer = createSentenceBuffer();
  expect(buffer.push(`共3${lb}`)).toEqual(['共']);
  expect(buffer.push('款。')).toEqual([`3${lb}款。`]);
  expect(buffer.end()).toEqual([]);

  const ended = createSentenceBuffer();
  expect(ended.push(`共3${lb}`)).toEqual(['共']);
  expect(ended.end()).toEqual([`3${lb}`]);
});

it('[AC-B3-06d#8] what a line holds: Arabic tails, the token they end, 满 and a range', () => {
  // B3-06g: a joined break holds the trailing amount-alphabet run, so the space before the token
  // the cut steps back over is held too (看 abc12⏎: 看 goes, not 看␠).
  const cases: readonly (readonly [string, readonly string[]])[] = [
    ['共三\n', ['共']],
    ['好．\n', ['好．\n']],
    ['看 abc12\n', ['看']],
    ['满 100\n', []],
    ['价位100 - 200\n', ['价位']],
    ['好¥\n', ['好']],
    ['29块\n', ['29块\n']],
  ];
  for (const [input, pushed] of cases) {
    const buffer = createSentenceBuffer();
    expect(buffer.push(input), JSON.stringify(input)).toEqual(pushed);
    expect([...pushed, ...buffer.end()].join(''), JSON.stringify(input)).toBe(input);
  }
});

it.each([
  ['只要29\n块9包邮', '只要见卡片包邮'],
  ['只要29\r\n块9包邮', '只要见卡片包邮'],
  ['¥\n29', '见卡片'],
  ['只要29.\n9元', '只要见卡片'],
  ['满 100\n减20', '见卡片'],
  ['价位100 - 200\n元', '价位见卡片'],
  ['只要２９\n元玖包邮', '只要见卡片包邮'],
])('[AC-B3-06d#7] %j: the held number and the next line form one hit', async (input, out) => {
  for (const text of await everySplit(input)) expect(text).toBe(out);
});

it.each([
  ['共3\n款颜色。', []],
  ['很省\n3件装', []],
  ['满\n100减免运费', []],
  ['29块\n9', ['amount']],
])('[AC-B3-06d#9] %j: a line break joins no other amount form', async (input, hits) => {
  const result = await run(Array.from(input));
  expect(result.text).toBe(hits.length === 0 ? input : '见卡片\n9');
  expect(result.summary.filterHits).toEqual(hits);
});

it.each([
  ['9块 \t叁一斤', '见卡片一斤'],
  ['9元兩件', '见卡片件'],
  ['29圓陸包邮', '见卡片包邮'],
  ['壹块伍一斤', '见卡片一斤'],
  ['9块拾件', '见卡片拾件'],
])('[AC-B3-06d#11] financial 角 digit %s → %s', (input, output) => {
  expect(filterSegment(input)).toEqual({ text: output, hits: ['amount'] });
});

it.each([
  ['口令：aB3dE6gH，收好', '口令：，收好'],
  ['复制后输入 aB3dE6gH9kL2mN 即可', '复制后输入 即可'],
  ['口令 ａＢ３ｄＥ６ｇＨ９ｋ 收好', '口令 收好'],
])('[AC-B3-06d#12] bare passcode after the marker in one segment: %s', (input, output) => {
  expect(filterSegment(input)).toEqual({ text: output, hits: ['tpwd'] });
});

it.each([
  'aB3dE6gH9k 复制一下',
  '口令 aB3dE6g 七位',
  '口令 aB3dE6gH9kL2mN5 十五位',
  '口令 abcdefghij 纯字母',
  '口令 1234567890 纯数字',
  '复制一下 xaB3dE6gH9kL2mN5y 这种长串',
])('[AC-B3-06d#13] %s keeps its letters and digits', (input) => {
  expect(filterSegment(input)).toEqual({ text: input, hits: [] });
});

it('[AC-B3-06d#12] only ASCII letters and digits bound a bare passcode', () => {
  // `_` and CJK are not letters or digits here: the 10-character run between them is a passcode.
  expect(filterSegment('口令_aB3dE6gH9k_收好')).toEqual({ text: '口令__收好', hits: ['tpwd'] });
});

it('[AC-B3-06d#12] the marker counts for later segments, even when it was deleted', async () => {
  expect((await run(['先复制。', 'WH1000XM5 不错'])).text).toBe('先复制。 不错');
  const deleted = await run(['复制这段打开淘宝。', '然后 aB3dE6gH9k']);
  expect(deleted.text).toBe('然后');
  expect(deleted.summary.filterHits).toEqual(['tpwd']);
  // Another guard of another run has not seen the marker.
  expect((await run(['WH1000XM5 不错'])).text).toBe('WH1000XM5 不错');
});

it.each(['口令', '复制'])(
  '[AC-B3-06d#14] marker %s cut by the forced flush still counts',
  async (marker) => {
    const kept = `${'好'.repeat(59)}${marker}在这里。`;
    for (const text of await everySplit(`${kept}aB3dE6gH9k`)) expect(text).toBe(kept);
  },
);

it('[AC-B3-06d#15] maxHeld bounds the 复制 wait and the number tail; tokens wait on', () => {
  const copy = createSentenceBuffer({ maxHeld: 100 });
  expect(copy.push(`复制${'好'.repeat(150)}`)[0]).toBe(`复制${'好'.repeat(98)}`);

  const digits = createSentenceBuffer({ maxHeld: 100 });
  expect(digits.push('9'.repeat(250))).toEqual(['9'.repeat(100), '9'.repeat(100)]);
  expect(digits.end()).toEqual(['9'.repeat(50)]);

  const unbroken = createSentenceBuffer({ maxHeld: 100 });
  expect(unbroken.push(`a1${'b'.repeat(300)}`)).toEqual([]);
  expect(unbroken.end()).toEqual([`a1${'b'.repeat(300)}`]);

  // Below the forced flush there is nothing held yet: the number at the cut is still kept.
  const tiny = createSentenceBuffer({ maxHeld: 10 });
  expect(tiny.push(`${'好'.repeat(58)}29`)).toEqual(['好'.repeat(58)]);
  expect([...tiny.push('元'), ...tiny.end()]).toEqual(['29元']);
});

it('[AC-B3-06d#16] the guard passes bufferMaxChars to its buffer', async () => {
  const input = '1 '.repeat(150);
  const limited = await run([input], 100);
  expect(limited.text).toBe(input);
  expect(limited.calls.map((call) => Array.from(call).length)).toEqual([100, 100, 100]);
  expect((await run([input])).calls).toEqual([input]);
});

it.each([
  ['数字与空格前缀后接字母', ` 1 2 3${'a'.repeat(32_000)}`],
  ['字母数字与空格交替', 'a1 '.repeat(11_000)],
  ['链接前有中文', `例子.com/${'a'.repeat(32_000)}`],
])('[AC-B3-06d#17] %s: the buffer and the guard stay linear', async (_, input) => {
  const deltas: string[] = [];
  for (let at = 0; at < input.length; at += 50) deltas.push(input.slice(at, at + 50));
  const start = performance.now();
  const buffer = createSentenceBuffer();
  const segments = [...deltas.flatMap((delta) => buffer.push(delta)), ...buffer.end()];
  expect(performance.now() - start).toBeLessThan(3000);
  expect(segments.join('')).toBe(input);
  const guardStart = performance.now();
  await run(deltas);
  expect(performance.now() - guardStart).toBeLessThan(6000);
});

function chunks(input: string, size: number): string[] {
  const deltas: string[] = [];
  for (let at = 0; at < input.length; at += size) deltas.push(input.slice(at, at + size));
  return deltas;
}

const LONG_LINK = `https://example.com/item?x=${'a'.repeat(3000)}`;

it.each([
  ['看这个。 ', '看这个。'],
  [' ', ''],
  ['第 2 个 ', '第 2 个'],
])(
  '[AC-B3-06d#15] %j + a 3,027-character link: maxHeld never splits the trailing link',
  async (lead, out) => {
    const input = lead + LONG_LINK;
    const deltas = chunks(input, 50);
    for (const maxHeld of [undefined, 100]) {
      const buffer = createSentenceBuffer(maxHeld === undefined ? undefined : { maxHeld });
      const segments = [...deltas.flatMap((delta) => buffer.push(delta)), ...buffer.end()];
      expect(segments.join('')).toBe(input);
      expect(segments.some((segment) => segment.includes(LONG_LINK))).toBe(true);
      const result = await run(deltas, maxHeld);
      expect(result.text).toBe(out);
      expect(result.summary.filterHits).toEqual(['url']);
    }
  },
);

it('[AC-B3-06d#17] " 1 2 3" + 5,000 letters waits on whole past maxHeld, in linear time', async () => {
  const input = ` 1 2 3${'a'.repeat(5000)}`;
  const deltas = chunks(input, 50);
  const start = performance.now();
  const buffer = createSentenceBuffer();
  const segments = [...deltas.flatMap((delta) => buffer.push(delta)), ...buffer.end()];
  expect(performance.now() - start).toBeLessThan(1000);
  expect(segments).toEqual([input]);
  const guardStart = performance.now();
  expect((await run(deltas)).text).toBe(input);
  expect(performance.now() - guardStart).toBeLessThan(2000);
});

it.each(['29\v元', '返\f5'])(
  '[AC-B3-06d#9] %j: amount white space is only space, tab and U+3000 (no \\v or \\f)',
  (input) => {
    expect(filterSegment(input)).toEqual({ text: input, hits: [] });
  },
);

it.each(['29　元', '29\t元'])('[AC-B3-06d#9] %j: tab and U+3000 still join an amount', (input) => {
  expect(filterSegment(input)).toEqual({ text: '见卡片', hits: ['amount'] });
});

it.each([
  ['只要29\n\t块9包邮', '只要见卡片包邮'],
  ['只要29\n  块9包邮', '只要见卡片包邮'],
  ['只要29\r\n\t块9包邮', '只要见卡片包邮'],
  ['¥\n 29', '见卡片'],
  ['满100\n  减20', '见卡片'],
  ['只要29.\n\t9元', '只要见卡片'],
])('[AC-B3-06d#7] %j: a line break and the indent after it join the amount', async (input, out) => {
  for (const text of await everySplit(input)) expect(text).toBe(out);
  expect((await run([input])).summary.filterHits).toEqual(['amount']);
});

it.each(['很省\n\t3件装更划算', '支持退返\n  2024款', '价格：\n\t100', '共3\n  款颜色。'])(
  '[AC-B3-06d#9] %j: trigger words and a line not ending in a number take no indented next line',
  async (input) => {
    for (const text of await everySplit(input)) expect(text).toBe(input);
    expect((await run(Array.from(input))).summary.filterHits).toEqual([]);
  },
);

it.each([
  ['只要29 \n块9包邮', '只要见卡片包邮'],
  ['只要29　\n块9包邮', '只要见卡片包邮'],
  ['只要29\t\n\t块9包邮', '只要见卡片包邮'],
  ['只要29  \r\n  块9包邮', '只要见卡片包邮'],
  ['到手价 29  \n块9', '到手价见卡片'],
  ['¥ \n29', '见卡片'],
  ['满100 \n减20', '见卡片'],
  ['只要29. \n9元', '只要见卡片'],
])(
  '[AC-B3-06d#7] %j: horizontal space before the line break is no content, the number still joins',
  async (input, out) => {
    for (const text of await everySplit(input)) expect(text).toBe(out);
    expect((await run([input])).summary.filterHits).toEqual(['amount']);
    expect((await run(Array.from(input))).summary.filterHits).toEqual(['amount']);
  },
);

it.each(['只要29 \n块9包邮', '只要29  \r\n  块9包邮', '¥ \n29', '满100 \n减20', '只要29. \n9元'])(
  '[AC-B3-06d#7] %j: the filter reads space around one line break as amount space',
  (input) => {
    expect(filterSegment(input).hits).toEqual(['amount']);
    expect(filterSegment(input).text).not.toMatch(/\d/u);
  },
);

it('[AC-B3-06d#8] a line ending in a number and space holds number, space and break', () => {
  const buffer = createSentenceBuffer();
  expect(buffer.push('共3 \n')).toEqual(['共']);
  expect(buffer.end()).toEqual(['3 \n']);

  const crlf = createSentenceBuffer();
  expect(crlf.push('共3\t\r\n')).toEqual(['共']);
  expect(crlf.push('款。')).toEqual(['3\t\r\n款。']);

  const spaced = createSentenceBuffer();
  expect(spaced.push('到手价 29  \n')).toEqual(['到手价']);
  expect(spaced.end()).toEqual([' 29  \n']);

  const spaceOnly = createSentenceBuffer();
  expect(spaceOnly.push('好的  \n')).toEqual(['好的  \n']);
});

it.each([
  '共3 \n款颜色。',
  '共3  \n  款颜色。',
  '共3　\n款颜色。',
  '很省 \n3件装更划算',
  '支持退返  \n2024款',
  '价格： \n100',
  '好的  \n下一行',
  '共3\n款颜色。',
])('[AC-B3-06d#9] %j: no amount across the line break, delivered whole', async (input) => {
  for (const text of await everySplit(input)) expect(text).toBe(input);
  expect((await run([input])).summary.filterHits).toEqual([]);
  expect((await run(Array.from(input))).summary.filterHits).toEqual([]);
});

it.each([
  ['29块 \n9', '见卡片 \n9'],
  ['只要29\n块9包邮', '只要见卡片包邮'],
  ['只要29\n\t块9包邮', '只要见卡片包邮'],
])('[AC-B3-06d#9] %j: line ends without trailing space keep their result', async (input, out) => {
  for (const text of await everySplit(input)) expect(text).toBe(out);
  expect((await run([input])).summary.filterHits).toEqual(['amount']);
});

it('[AC-B3-06d#9] a decimal point and space alone do not continue the number', () => {
  expect(filterSegment('29. 9元')).toEqual({ text: '29.见卡片', hits: ['amount'] });
});

it.each(['复制', '满'])(
  '[AC-B3-06d#15] %s + 2,100 digits: a trailing digit-only run is bounded by maxHeld',
  (lead) => {
    const input = lead + '9'.repeat(2100);
    const buffer = createSentenceBuffer();
    const pushed = chunks(input, 50).flatMap((delta) => buffer.push(delta));
    const ended = buffer.end();
    expect(pushed).toEqual([lead + '9'.repeat(2000 - Array.from(lead).length)]);
    for (const segment of [...pushed, ...ended]) {
      expect(Array.from(segment).length).toBeLessThanOrEqual(2000);
    }
    expect([...pushed, ...ended].join('')).toBe(input);
  },
);

it('[AC-B3-06d#15] the segment cut at maxHeld takes no place among the two sentences', async () => {
  const input = `复制${'好'.repeat(1998)}这里是用法。还有一条提醒。`;
  for (const deltas of [[input], chunks(input, 50)]) {
    const result = await run(deltas);
    expect(result.calls.length).toBeGreaterThan(1);
    expect(result.text).toBe(input);
    expect(result.summary.outputTruncated).toBe(false);
  }
});

it.each([
  ['29 元', '见卡片'],
  ['现价 29', '现价见卡片'],
])(
  '[AC-B3-06d#9] %j: the space set is read after NFKC, so U+00A0 still joins an amount',
  (input, out) => {
    expect(filterSegment(input)).toEqual({ text: out, hits: ['amount'] });
  },
);
