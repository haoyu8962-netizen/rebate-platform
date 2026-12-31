import { waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import {
  MANUAL_ACCOUNT,
  REFRESHABLE_COLUMN,
  accountCell,
} from '../admin-union-auth-refreshable/kit.ts';
import {
  CREDENTIAL,
  NEW_EXPIRY,
  SECRET,
  createServer,
  ok,
  rows,
  type Account,
} from '../admin-unions/fixtures.ts';
import { fill, loaded, mount, openManual, row } from '../admin-unions/helpers.ts';
import { askSudo } from './union-submit.ts';

export async function saveManualCredential(result: Pick<Account, 'auth_refreshable'>) {
  const initial = rows();
  const manual = initial[1]!;
  const server = createServer(
    initial.map((account) =>
      account.union_account_id === manual.union_account_id
        ? { ...account, auth_refreshable: true }
        : account,
    ),
  );
  await mount(server);
  await loaded();
  const before = accountCell(MANUAL_ACCOUNT, REFRESHABLE_COLUMN)?.textContent?.trim();
  const form = await openManual();
  await fill(within(form).getByLabelText('新凭据'), SECRET);
  const step = await askSudo(server, form, 'PUT', CREDENTIAL);
  // 列表仍返回原行，只有 PUT 响应带回保存后的状态。
  server.once('PUT', CREDENTIAL, () =>
    ok({
      ...manual,
      auth_status: 'active',
      auth_expires_at: NEW_EXPIRY,
      auth_expires_estimated: true,
      ...result,
    } satisfies Account),
  );
  await step.confirm();
  await waitFor(() => expect(row(MANUAL_ACCOUNT).textContent).toMatch(/2027[-/]0?4[-/]0?4/), {
    timeout: 1800,
  });

  return { before, server };
}
