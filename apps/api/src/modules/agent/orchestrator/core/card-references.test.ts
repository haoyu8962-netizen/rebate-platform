import { expect, it } from 'vitest';
import type { RunContext, UnnumberedCard } from '../../stream/run/index.ts';
import { cardReference, openCardCall, productReference } from './card-references.ts';
import { orchestratorLimitsDefaults } from './factories.ts';
import { RunOutput } from './output.ts';

function callContext(placeholders: Readonly<Record<string, string>>) {
  return {
    runId: 'synthetic-run',
    sessionId: 'synthetic-session',
    signal: new AbortController().signal,
    placeholders,
  };
}

function notice(): UnnumberedCard {
  return {
    type: 'notice',
    schema_version: 1,
    data: { level: 'info', text_key: 'synthetic.notice', actions: [] },
    fallback_text: 'synthetic',
  };
}

it('[B3-05i] a reference is bound to its call’s own placeholders object and closes with the call', () => {
  const tableA = Object.freeze({ '<num_1>': '987654321012' });
  const tableB = Object.freeze({ '<num_1>': '987654321012' });
  const a = openCardCall('synthetic:call/a', tableA);
  openCardCall('synthetic:call/a', tableB);
  const ref = cardReference(callContext(tableA), 0);
  expect(ref).toMatch(/^@card-ref:[0-9a-f]{32}:synthetic%3Acall%2Fa:0$/u);
  expect(cardReference(callContext(tableA), 0)).toBe(ref);
  // Same model call id in another call: another nonce, never the same reference.
  expect(cardReference(callContext(tableB), 0)).not.toBe(ref);
  // A copy of the table (or any other object) is not a running call's context.
  expect(() => cardReference(callContext({ ...tableA }), 0)).toThrow(/not the context/u);
  expect(() => cardReference(callContext(tableA), -1)).toThrow(RangeError);
  expect(() => cardReference(callContext(tableA), 1.5)).toThrow(RangeError);
  expect(() => openCardCall('synthetic-again', tableA)).toThrow(/already bound/u);
  a.close();
  expect(() => cardReference(callContext(tableA), 1)).toThrow(/settled/u);
});

it('[B3-05i][BR-AI-05] only whole values issued by this call resolve; splices, keys and other calls stay', () => {
  const table = Object.freeze({});
  const otherTable = Object.freeze({});
  const refs = openCardCall('synthetic-call', table);
  openCardCall('synthetic-other', otherTable);
  const [r0, r1, r2] = [0, 1, 2].map((index) => cardReference(callContext(table), index));
  const foreign = cardReference(callContext(otherTable), 0);
  refs.delivered('c7');
  refs.delivered(null);
  // r2 addresses a card the outcome did not have: removed like an undelivered one.
  const view = {
    keep: r0,
    drop: r1,
    beyond: r2,
    spliced: `see ${r0!}`,
    [r0!]: 'as key',
    foreign,
    list: [r1, r0, { drop: r2, n: 1 }, [r1]],
    when: { toJSON: () => r0 },
    gone: undefined,
  };
  const before = JSON.stringify(view);
  expect(refs.view(view)).toEqual({
    keep: 'c7',
    spliced: `see ${r0!}`,
    [r0!]: 'as key',
    foreign,
    list: ['c7', { n: 1 }, []],
    when: 'c7',
  });
  expect(JSON.stringify(view)).toBe(before);
  expect(refs.view(r0)).toBe('c7');
  expect(refs.view(r1)).toBeNull();
  expect(refs.view({ ['__proto__']: r0 })).toEqual(JSON.parse('{"__proto__":"c7"}'));
});

it('[B3-05x][BR-AI-05] a product reference resolves to its own receipt id, never to the frame', () => {
  const table = Object.freeze({});
  const refs = openCardCall('synthetic-call', table);
  const ctx = callContext(table);
  const frame = cardReference(ctx, 1);
  const [p0, p1, p2] = [0, 1, 2].map((item) => productReference(ctx, 1, item));
  // Card 0 is delivered with no embedded product; card 2 is not delivered at all.
  const onNotice = productReference(ctx, 0, 0);
  const undelivered = productReference(ctx, 2, 0);
  expect(p0).toBe(`${frame}:0`);
  expect(p0).toMatch(/^@card-ref:[0-9a-f]{32}:synthetic-call:1:0$/u);
  expect(productReference(ctx, 1, 0)).toBe(p0);
  expect(() => productReference(ctx, 1, -1)).toThrow(RangeError);
  expect(() => productReference(ctx, 0.5, 0)).toThrow(RangeError);
  expect(() => productReference(callContext({ ...table }), 1, 0)).toThrow(/not the context/u);
  refs.delivered('c14');
  refs.delivered('c41', ['c42', null]);
  // Products of a frame that was not confirmed as written are never used.
  refs.delivered(null, ['c99']);
  const view = {
    frame,
    products: [{ card_id: p0, title: 'a' }, { card_id: p1, title: 'b' }, { card_id: p2 }],
    onNotice,
    undelivered,
  };
  expect(refs.view(view)).toEqual({
    frame: 'c41',
    products: [{ card_id: 'c42', title: 'a' }, { title: 'b' }, {}],
  });
  expect(() => productReference(ctx, 1, 0)).toThrow(/settled/u);
});

it('[B3-05x] product references alone mark the call as referenced; a settled call issues none', () => {
  const table = Object.freeze({});
  const refs = openCardCall('synthetic-call', table);
  expect(refs.used).toBe(false);
  const ref = productReference(callContext(table), 0, 0);
  expect(refs.used).toBe(true);
  refs.close();
  expect(() => productReference(callContext(table), 0, 1)).toThrow(/settled/u);
  // Nothing delivered (a cancelled or capped call): the reference is removed, never kept.
  expect(refs.view({ card_id: ref })).toEqual({});
  const links = [{ link_id: 'synthetic-link', product_key: ref }];
  expect(refs.records(links, ['product_key'])).toEqual([]);
});

it('[B3-05i] without issued references views and trace records come back unchanged', () => {
  const refs = openCardCall('synthetic-call', Object.freeze({}));
  const view = { card_id: 'c3', missing: undefined };
  expect(refs.view(view)).toBe(view);
  const sources = [{ card_id: 'c3', fields: { source: 'synthetic' } }];
  const out = refs.records(sources, ['card_id']);
  expect(out).toEqual(sources);
  expect(out[0]).toBe(sources[0]);
});

it('[B3-05i][BR-AI-06] trace records naming an undelivered card are left out, delivered ones get the id', () => {
  const table = Object.freeze({});
  const refs = openCardCall('synthetic-call', table);
  const [r0, r1] = [0, 1].map((index) => cardReference(callContext(table), index));
  refs.delivered('c12');
  expect(
    refs.records(
      [
        { card_id: r0!, fields: { source: 'synthetic', other: r1!, again: r0! } },
        { card_id: r1!, fields: { source: 'synthetic' } },
        { card_id: 'c2', fields: {} },
      ],
      ['card_id'],
    ),
  ).toEqual([
    { card_id: 'c12', fields: { source: 'synthetic', again: 'c12' } },
    { card_id: 'c2', fields: {} },
  ]);
  expect(
    refs.records(
      [
        { link_id: 'synthetic-link-a', product_key: r1!, ok: true },
        { link_id: r0!, product_key: 'jd:100012345', ok: true },
      ],
      ['link_id', 'product_key'],
    ),
  ).toEqual([{ link_id: 'c12', product_key: 'jd:100012345', ok: true }]);
});

it('[B3-05i] RunOutput.deliver takes the run context receipt only when it is a session card id', async () => {
  const receipts: unknown[] = ['c41', undefined, 'c0', 'c1 ', 7];
  const ctx: RunContext = {
    runId: 'synthetic-run',
    sessionId: 'synthetic-session',
    signal: new AbortController().signal,
    cardsDelivered: 0,
    text: () => undefined,
    toolStatus: () => undefined,
    // Receipt shapes are what is under test, hence the cast through unknown.
    card: (async (_card: UnnumberedCard, delivered?: (cardId: unknown) => void) => {
      const receipt = receipts.shift();
      if (receipt !== undefined) delivered?.(receipt);
    }) as unknown as RunContext['card'],
    suggestions: () => undefined,
  };
  const out = new RunOutput(ctx, orchestratorLimitsDefaults());
  const results = [];
  for (let i = 0; i < 5; i += 1) results.push(await out.deliver(notice()));
  expect(results).toEqual([
    { written: true, cardId: 'c41' },
    { written: true, cardId: null },
    { written: true, cardId: null },
    { written: true, cardId: null },
    { written: true, cardId: null },
  ]);
});
