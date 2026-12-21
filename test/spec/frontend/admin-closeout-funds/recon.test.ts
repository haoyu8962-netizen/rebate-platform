// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import dictionary from '../../../../contracts/texts.admin.default.json' with { type: 'json' };
import * as clawback from '../admin-recon-blacklist-clawback/fixtures.ts';
import * as clawbackUI from '../admin-recon-blacklist-clawback/helpers.ts';
import {
  REASON,
  createStepUpServer,
  type StepUpServer,
} from '../admin-recon-close-stepup/fixtures.ts';
import * as writeoff from '../admin-recon-writeoff/fixtures.ts';
import * as writeoffUI from '../admin-recon-writeoff/helpers.ts';
import { ID, REF, type DiffType } from '../admin-recon/fixtures.ts';
import {
  COLUMN,
  FLOW_TIMEOUT,
  cellText,
  mount,
  openClose,
  openDialogs,
  settled,
  squash,
  submitClose,
  titleOf,
} from '../admin-recon/helpers.ts';

const texts: Readonly<Record<string, string>> = dictionary.texts;

function typeName(type: DiffType, ref: string): string {
  const name = texts[`admin_dict.recon_diff_type.${type}`];
  const listed = squash(cellText(ref, COLUMN.type));
  if (name !== undefined) {
    expect(listed).toContain(squash(name));
    return squash(name);
  }
  // blacklist_after_credit is absent from the current dictionary. The page has a Chinese
  // fallback for it, so use the full name visible in the type column as the oracle.
  expect(type).toBe(clawback.BLACKLIST_TYPE);
  expect(listed).toMatch(/黑名单/);
  return listed;
}

function assertSummary(
  dialog: HTMLElement,
  operation: RegExp,
  id: string,
  name: string,
  amounts: readonly string[],
): void {
  const text = squash(dialog.textContent);
  expect(text).toMatch(operation);
  expect(text).toContain(`差错单号：${id}`);
  expect(text).toContain(name);
  expect(
    amounts.some((amount) => {
      expect(amount).not.toBe('');
      const escaped = amount.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(?<![\\d.,-])${escaped}(?![\\d.])`).test(text);
    }),
    `动态码弹窗显示列表中的金额 ${amounts.join(' / ')}`,
  ).toBe(true);
}

it(
  '[AC-F1-08cy-RECON#1] 核销动态码弹窗显示本次操作、差错单号、类型与金额',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = writeoff.createServer();
    await writeoffUI.mount(server);
    await writeoffUI.openDiffs(server, writeoff.REF.late);
    const name = typeName(server.item(writeoff.ID.late).type, writeoff.REF.late);
    // A late success has a nonzero amount on the other side and a negative difference.
    const amounts = [COLUMN.actual, COLUMN.diff].map((column) =>
      squash(cellText(writeoff.REF.late, column)),
    );
    const modal = await writeoffUI.openWriteOff(server, writeoff.REF.late, writeoff.ID.late);
    await writeoffUI.pressConfirm(modal);
    const dialog = await writeoffUI.stepUp();
    expect(server.writeOffs()).toEqual([]);
    assertSummary(dialog, /本次操作：核销/, writeoff.ID.late, name, amounts);
  },
);

it(
  '[AC-F1-08cy-RECON#1] 扣回动态码弹窗显示本次操作、差错单号、类型与金额',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = clawback.createServer();
    await clawbackUI.mount(server);
    await clawbackUI.openDiffs(server, clawback.REF.open);
    const name = typeName(server.item(clawback.ID.open).type, clawback.REF.open);
    const amount = squash(cellText(clawback.REF.open, COLUMN.expected));
    const modal = await clawbackUI.openClawback(server, clawback.REF.open, clawback.ID.open);
    await clawbackUI.pressConfirm(modal);
    const dialog = await clawbackUI.stepUp();
    expect(server.clawbacks()).toEqual([]);
    assertSummary(dialog, /本次操作：.*扣回/, clawback.ID.open, name, [amount]);
  },
);

async function mountRecon(server: StepUpServer): Promise<void> {
  await mount(server, {
    snapshot: {
      isSuper: false,
      permissions: server.permissions,
      stepUp: { 'fund.recon': { tier: 'sudo', operations: {} } },
    },
  });
}

function stepUpDialogs(): HTMLElement[] {
  return openDialogs().filter((node) => titleOf(node).includes('二次验证 · 动态码'));
}

it(
  '[AC-F1-08cy-RECON#1] 关闭动态码弹窗显示本次操作、差错单号、类型与金额',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = createStepUpServer();
    await mountRecon(server);
    const modal = await openClose(server, REF.channel, ID.channel);
    const name = typeName(server.item(ID.channel).type, REF.channel);
    const amount = squash(cellText(REF.channel, COLUMN.diff));
    await submitClose(modal, REASON);
    await settled(server);
    await waitFor(() => expect(stepUpDialogs()).toHaveLength(1));
    expect(server.effects).toEqual([]);
    assertSummary(stepUpDialogs()[0]!, /本次操作：关闭/, ID.channel, name, [amount]);
  },
);
