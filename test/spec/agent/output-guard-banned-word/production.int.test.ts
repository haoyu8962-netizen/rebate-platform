import { afterEach, expect, it, vi } from 'vitest';
import type { RunTraceSink } from '../../../../apps/api/src/modules/agent/orchestrator/core/ports.ts';
import * as traceMount from '../../../../apps/api/src/modules/agent/stream/mount/trace.ts';
import { createTestDatabase } from '../../../../packages/db/src/testing/index.ts';
import { replyTextOf } from '../reply-persist/kit.ts';
import { QUESTION, SPEC_TIMEOUT, runtimeRig, storedRun, tool } from '../run-fields/kit.ts';
import {
  consent,
  framesOf,
  message,
  newMember,
  openAgent,
  openSession,
  send,
  setConfig,
  usePgEach,
} from '../stream-mount/kit.ts';
import { cardTypesOf, eventually, finishOf, runIdOf } from '../trace-persist/kit.ts';

const pg = usePgEach(createTestDatabase);
afterEach(() => vi.restoreAllMocks());

const noTemplateTools = {
  'agent.tools.list_my_orders.enabled': false,
  'agent.tools.explain_order.enabled': false,
  'agent.tools.search_rules.enabled': false,
  'agent.tools.get_my_earnings.enabled': false,
};

function observeTrace() {
  const record = vi.fn<RunTraceSink['record']>();
  const createRecorder = traceMount.createRunTraceRecorder;
  vi.spyOn(traceMount, 'createRunTraceRecorder').mockImplementation((deps) => {
    const recorder = createRecorder(deps);
    return {
      ...recorder,
      sink: {
        ...recorder.sink,
        record(runId, trace) {
          record(runId, trace);
          recorder.sink.record(runId, trace);
        },
      },
    };
  });
  return record;
}

it(
  '[AC-B3-06e#20] 生产流丢禁用词句并持久化命中，商品卡与模型检索词照常',
  async () => {
    const record = observeTrace();
    const clean = '给你找了几款。';
    const blocked = '这款是全网最低。' + clean;
    const q = '全网最低 纸巾';
    const search = tool('search_products', { q });
    const x = await runtimeRig(pg.db, {
      config: noTemplateTools,
      steps: [{ ...search, text: blocked }, {}, { ...search, text: clean }, {}],
    });
    try {
      const frames = await x.ask(await openSession(x.r, x.caller), QUESTION);
      const text = replyTextOf(frames);
      expect(text).not.toContain('全网最低');
      expect(text).toContain(clean);
      expect(cardTypesOf(frames)).toContain('product_list');
      expect(finishOf(frames)).toBe('stop');
      expect(x.f.searchProducts).toHaveBeenCalledWith(
        expect.objectContaining({ q }),
        expect.anything(),
        expect.anything(),
      );

      const runId = runIdOf(frames);
      expect(record).toHaveBeenCalledWith(
        runId,
        expect.objectContaining({ output_filtered: true, filter_hits: ['banned_word'] }),
      );
      const row = await eventually(
        '异步留痕已写入有禁用词的 run',
        () => storedRun(pg.db, x.appId, runId),
        (found) => found.latency_ms !== null,
      );
      expect(row.output_filtered).toBe(true);
      expect(row.filter_hits).toContain('banned_word');

      x.f.searchProducts.mockClear().mockResolvedValue([]);
      const control = await x.ask(await openSession(x.r, x.caller), QUESTION);
      expect(finishOf(control)).toBe(finishOf(frames));
      expect(x.f.searchProducts).toHaveBeenCalledWith(
        expect.objectContaining({ q }),
        expect.anything(),
        expect.anything(),
      );
      expect(control).toContainEqual(
        expect.objectContaining({
          event: 'suggestions',
          data: expect.objectContaining({
            items: expect.arrayContaining([{ text: `只搜${q}`, send_text: `只搜${q}` }]),
          }),
        }),
      );
      expect(record).toHaveBeenCalledWith(
        runIdOf(control),
        expect.objectContaining({ output_filtered: false, filter_hits: [] }),
      );
    } finally {
      await x.r.runtime.close();
    }
  },
  SPEC_TIMEOUT,
);

const BUFFER_LIMIT = 'agent.guard.buffer_max_chars';

it(
  '[AC-B3-06e#21] 生产流读取所属 app 的缓冲上限，低于 200 按 200 生效，缺省和非法值回落到 2000',
  async () => {
    const configured = await newMember(pg.db, { appId: 'synthetic-b3-06e-configured' });
    const fallbacks = [undefined, 'abc', 0, -5, 1.5];
    const shortText = '复制' + '好'.repeat(250);
    const aboveFloorText = '复制' + '好'.repeat(350);
    const longText = '复制' + '好'.repeat(2100);
    const x = await runtimeRig(pg.db, {
      caller: configured,
      config: { ...noTemplateTools, [BUFFER_LIMIT]: 100 },
      steps: [
        { text: shortText },
        { text: aboveFloorText },
        ...fallbacks.map(() => ({ text: longText })),
      ],
    });
    try {
      async function firstText(caller: typeof configured) {
        const session = await openSession(x.r, caller);
        const reply = await send(x.r, caller, session, message(QUESTION));
        const frames = framesOf(reply.chunks);
        const delta = frames.find((frame) => frame.event === 'text.delta')?.data['delta'];
        return typeof delta === 'string' ? Array.from(delta).length : undefined;
      }

      expect(await firstText(configured)).toBe(200);

      const aboveFloor = await newMember(pg.db, { appId: 'synthetic-b3-06e-above-floor' });
      await openAgent(pg.db, aboveFloor.appId);
      await consent(pg.db, aboveFloor);
      await setConfig(pg.db, aboveFloor.appId, BUFFER_LIMIT, 300);
      expect(await firstText(aboveFloor)).toBe(300);

      // 不同 app 各自读取实库，避免一次读取缓存住前一个用例的配置。
      for (const [index, value] of fallbacks.entries()) {
        const caller = await newMember(pg.db, { appId: `synthetic-b3-06e-fallback-${index}` });
        await openAgent(pg.db, caller.appId);
        await consent(pg.db, caller);
        if (value !== undefined) await setConfig(pg.db, caller.appId, BUFFER_LIMIT, value);
        expect(await firstText(caller), `配置值 ${String(value)}`).toBe(2000);
      }
    } finally {
      await x.r.runtime.close();
    }
  },
  SPEC_TIMEOUT,
);
