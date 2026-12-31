import { screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import type { Schema } from '../../../../packages/contracts-ts/src/index.ts';
import {
  INVITER,
  LEVEL,
  detail,
  ok,
  type RelationsServer,
} from '../admin-user-relations/relations-fixtures.ts';
import { button, click } from '../admin-user-relations/relations-helpers.ts';
import { expectNoVerification, submitDirect } from './user-submit.ts';

const SHORT = { timeout: 1500 };

export function replyChange(server: RelationsServer, path: string, gate?: Promise<void>) {
  server.once('POST', path, async ({ body }) => {
    await gate;
    if (path === LEVEL) {
      const { level } = body as Schema<'AdminUserLevelChangeRequest'>;
      return ok({ ...detail(), level });
    }
    const { inviter_user_id } = body as Schema<'AdminUserInviterChangeRequest'>;
    return ok({ ...detail(), inviter_user_id });
  });
}

export async function saveChange(
  server: RelationsServer,
  modal: HTMLElement,
  path: typeof INVITER | typeof LEVEL,
  options: { twice?: boolean; held?: boolean; start?: number } = {},
) {
  const save = button(modal, /^(?:确认)?保\s*存$/);
  expect(save.textContent).not.toMatch(/验\s*证/);
  await submitDirect(server, options.start ?? 0, save, 'POST', path, options);
}

export async function discardChange(server: RelationsServer, modal: HTMLElement) {
  await click(button(modal, /^取\s*消$/));
  const discard = () => screen.queryAllByRole('button', { name: /^放\s*弃$/ });
  await waitFor(() => expect(discard()).toHaveLength(1), SHORT);
  expect(screen.queryAllByRole('dialog')).toContain(modal);
  expect(server.requests('POST')).toEqual([]);
  await click(discard()[0]!);
  await waitFor(() => expect(screen.queryAllByRole('dialog')).toHaveLength(0), SHORT);
  expectNoVerification(server);
  expect(server.requests('POST')).toEqual([]);
}

export function notices() {
  return screen.queryAllByRole('alert').map((node) => node.textContent?.trim());
}

export async function expectChangeFailure(
  server: RelationsServer,
  modal: HTMLElement,
  previous: ReturnType<typeof notices>,
) {
  await waitFor(() => {
    expect(notices().some((text) => text && !previous.includes(text))).toBe(true);
  }, SHORT);
  expectNoVerification(server);
  expect(screen.queryAllByRole('dialog')).toEqual([modal]);
  expect(server.requests('POST')).toHaveLength(1);
}
