// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { networkDown } from '../admin-adjustment-create/fixtures.ts';
import {
  ENTRY,
  FIELD_TEXT,
  SUBMIT,
  WATERMARKS,
  failed,
  postOf,
  type WatermarkRequest,
} from '../admin-payout-watermark/fixtures.ts';
import {
  answerWith,
  assertPost,
  button,
  closed,
  disabled,
  enter,
  entryDialogs,
  fillIn,
  inputsOf,
  latestPass,
  onceHeader,
  openEntry,
  openPanel,
  posts,
  serverFor,
  submitAgain,
  typed,
} from '../admin-payout-watermark/helpers.ts';

const cases = (['alipay', 'wechat'] as const).flatMap((channel) => [
  { channel, scenario: '网络中断', reply: networkDown },
  { channel, scenario: 'HTTP 500（50001）', reply: () => failed(50001) },
  { channel, scenario: '同一请求正在处理（40901）', reply: () => failed(40901) },
]);

function checkFields(modal: HTMLElement, locked: boolean) {
  for (const [name, input] of Object.entries(inputsOf(modal))) {
    expect(input.matches(':disabled') || input.readOnly, name).toBe(locked);
  }
  expect(disabled(button(modal, SUBMIT))).toBe(false);
}

it.each(cases)(
  '[AC-F1-08czl#2] $channel 余额录入遇到$scenario，锁定后原键原文重提，明确拒绝后可改并换键',
  { timeout: 90_000 },
  async ({ channel, reply }) => {
    const server = serverFor();
    // 夹具日志只保留解析后的对象，在解析前另存余额录入的请求原文。
    const send = server.fetch;
    const rawBodies: string[] = [];
    server.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.pathname === WATERMARKS && typeof init?.body === 'string') rawBodies.push(init.body);
      return send(input, init);
    };
    server.onceWhere(postOf(WATERMARKS), reply);
    server.onceWhere(postOf(WATERMARKS), () => failed(20001, { fields: ['measured_at'] }));
    answerWith(server);

    await openPanel(server);
    const modal = await openEntry(server, ENTRY[channel]);
    const form = { available: '1234.56', measuredAt: '2026-11-14 07:30:00', note: '早班取数' };
    const body: WatermarkRequest = {
      channel,
      available_fen: 123456,
      measured_at: '2026-11-14T07:30:00+08:00',
      note: form.note,
    };
    await enter(server, modal, form);
    const key = onceHeader(assertPost(server, body, 1, 1));
    expect(rawBodies).toHaveLength(1);
    expect(rawBodies[0]).toMatch(/\S/);
    expect(entryDialogs()).toEqual([modal]);
    expect(typed(modal)).toEqual(form);
    checkFields(modal, true);
    expect(modal.textContent).toContain('可能已经生效');

    await submitAgain(server, modal);
    const replay = assertPost(server, body, 2, latestPass(server));
    expect(onceHeader(replay)).toBe(key);
    expect(rawBodies).toHaveLength(2);
    expect(rawBodies[1]).toBe(rawBodies[0]);
    expect(entryDialogs()).toEqual([modal]);
    expect(modal.textContent).toContain(FIELD_TEXT.serverTime);
    expect(modal.textContent).not.toContain('可能已经生效');
    checkFields(modal, false);

    const corrected = { available: '9876.01', measuredAt: '2026-11-14 09:50:00', note: '重新取数' };
    await fillIn(modal, corrected);
    expect(typed(modal)).toEqual(corrected);
    expect(posts(server)).toHaveLength(2);
    await submitAgain(server, modal);
    await closed();
    const updated = assertPost(
      server,
      {
        channel,
        available_fen: 987601,
        measured_at: '2026-11-14T09:50:00+08:00',
        note: corrected.note,
      },
      3,
      latestPass(server),
    );
    expect(onceHeader(updated)).not.toBe(key);
  },
);
