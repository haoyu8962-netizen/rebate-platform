// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { formatYuanAdmin } from '@couli/money';
import { REASON, createStepUpServer } from '../admin-recon-close-stepup/fixtures.ts';
import * as writeoff from '../admin-recon-writeoff/fixtures.ts';
import * as writeoffUi from '../admin-recon-writeoff/helpers.ts';
import { ID, REF } from '../admin-recon/fixtures.ts';
import {
  FLOW_TIMEOUT,
  mount,
  openClose,
  openDialogs,
  settled,
  squash,
  submitClose,
  titleOf,
} from '../admin-recon/helpers.ts';

function expectDiff(dialog: HTMLElement, fen: bigint): void {
  const line = within(dialog).getByText(/我方已记.*对方.*差额/);
  const segment = line.textContent?.split('·').find((part) => part.trim().startsWith('差额'));
  expect(squash(segment)).toBe(squash(`差额 ${formatYuanAdmin(fen)}`));
}

it('[AC-F1-08cza-DIFF#1] 核销动态码弹窗差额保留负号', { timeout: FLOW_TIMEOUT }, async () => {
  const server = writeoff.createServer();
  await writeoffUi.mount(server);
  const modal = await writeoffUi.openWriteOff(server, writeoff.REF.late, writeoff.ID.late);
  await writeoffUi.pressConfirm(modal);
  const dialog = await writeoffUi.stepUp();
  const item = server.item(writeoff.ID.late);
  expect(item.diff_fen).toBeLessThan(0);
  expect(item.diff_fen).toBe(-item.actual_fen);
  expectDiff(dialog, BigInt(item.diff_fen));
});

it.each([50000, -50000])(
  '[AC-F1-08cza-DIFF#1] 关闭动态码弹窗差额保留原正负值 %i 分',
  { timeout: FLOW_TIMEOUT },
  async (fen) => {
    const server = createStepUpServer();
    Object.assign(server.item(ID.channel), {
      expected_fen: fen > 0 ? fen : 0,
      actual_fen: fen < 0 ? -fen : 0,
      diff_fen: fen,
    });
    await mount(server, {
      snapshot: {
        isSuper: false,
        permissions: server.permissions,
        stepUp: { 'fund.recon': { tier: 'sudo', operations: {} } },
      },
    });
    const modal = await openClose(server, REF.channel, ID.channel);
    await submitClose(modal, REASON);
    await settled(server);
    const dialog = await waitFor(() => {
      const found = openDialogs().filter((node) => titleOf(node).includes('二次验证 · 动态码'));
      expect(found).toHaveLength(1);
      return found[0]!;
    });
    expectDiff(dialog, BigInt(fen));
  },
);
