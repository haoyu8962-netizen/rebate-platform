// @vitest-environment jsdom
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { killSwitchesTexts as t } from '../../../../apps/admin/src/texts/kill-switches.ts';
import { LIST, createServer, item, ok, type Server } from '../admin-kill-switches/fixtures.ts';
import {
  FLOW_TIMEOUT,
  button,
  changed,
  click,
  confirm,
  control,
  loaded,
  mount,
  row,
  settled,
  verify,
} from '../admin-kill-switches/helpers.ts';
import { dialogs, nameOf } from '../admin-platform-icons/helpers.ts';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function submitConfirmation(server: Server, key: string, modal: HTMLElement): Promise<void> {
  // The shared fixture requires TOTP for every switch. These tests also accept direct submission.
  // Return the successful update for this one request; each test checks its path and body below.
  const entry = server.state.find((candidate) => candidate.key === key)!;
  server.once('PUT', `${LIST}/${key}`, () => {
    entry.value = true;
    entry.version += 1;
    return ok(entry);
  });

  await click(button(modal, /验证并|确认/));
  const title = '二次验证 · 动态码';
  await waitFor(() => {
    expect(server.requests('PUT').length > 0 || dialogs(title).length > 0).toBe(true);
  });
  const [verification] = dialogs(title);
  if (verification !== undefined) await verify(verification);
}

it(
  '[AC-F1-08cz-SWITCH#1] 三个商品关注开关标未接入，仍可操作',
  async () => {
    const watch = ['watch.enabled.jd', 'watch.enabled.pdd', 'watch.enabled.taobao'];
    const key = watch[0]!;
    const ordinary = ['withdraw.enabled', 'payout.enabled', 'convert.enabled.jd'];
    const server = createServer([
      item(key, {
        value: null,
        default: false,
        version: 0,
        updated_by: null,
        updated_at: null,
      }),
      item(watch[1]!, { value: true, default: false }),
      item(watch[2]!, { value: false, default: false }),
      ...ordinary.map((entry) => item(entry)),
    ]);
    await mount(server);
    for (const entry of [...watch, ...ordinary]) await loaded(entry);
    await settled(server);

    const texts = watch.map((entry) => row(entry).textContent);
    for (const entry of watch) {
      const toggle = control(entry);
      const action = within(row(entry)).getByRole('button');
      for (const node of [toggle, action]) {
        expect(node.hasAttribute('disabled'), entry).toBe(false);
        expect(node.getAttribute('aria-disabled'), entry).not.toBe('true');
      }
    }
    for (const entry of ordinary) expect(row(entry).textContent, entry).not.toContain('未接入');

    await submitConfirmation(server, key, await confirm(key));
    await changed(server, key, true);
    const writes = server.requests('PUT');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.path).toBe(`${LIST}/${key}`);
    expect(writes[0]?.body).toMatchObject({ value: true, expected_version: 0 });

    for (const [index, entry] of watch.entries()) {
      expect(texts[index], entry).toContain('未接入');
      expect(texts[index], entry).not.toContain('不发送');
    }
  },
  FLOW_TIMEOUT,
);

async function closeConfirmation(modal: HTMLElement): Promise<void> {
  await click(button(modal, t.cancel));
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));
}

it(
  '[AC-F1-08cz-SWITCH#2] 未接入开关的确认框不用开启或暂停等动词，关回去时不说已开启',
  async () => {
    const key = 'pdd.direct_convert.enabled';
    const ordinary = 'withdraw.enabled';
    const server = createServer([item(key, { value: false }), item(ordinary)]);
    await mount(server);
    const turningOn = await confirm(key);
    const onTitle = nameOf(turningOn);
    await submitConfirmation(server, key, turningOn);
    await changed(server, key, true);
    await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0));

    const turningOff = await confirm(key);
    const offTitle = nameOf(turningOff);
    const offText = turningOff.textContent;
    await closeConfirmation(turningOff);
    const ordinaryModal = await confirm(ordinary);
    const ordinaryTitle = nameOf(ordinaryModal);
    await closeConfirmation(ordinaryModal);

    const writes = server.requests('PUT');
    expect(writes).toHaveLength(1);
    expect(writes[0]?.path).toBe(`${LIST}/${key}`);
    expect(writes[0]?.body).toMatchObject({ value: true, expected_version: 3 });

    const businessVerbs = /^(开启|暂停|开放|恢复|关闭)/u;
    expect(onTitle).not.toBe('');
    expect(offTitle).not.toBe('');
    expect(onTitle).not.toMatch(businessVerbs);
    expect(offTitle).not.toMatch(businessVerbs);
    expect(offText).not.toContain('已开启');
    expect(ordinaryTitle).toMatch(/暂停|开启/u);
  },
  FLOW_TIMEOUT,
);
