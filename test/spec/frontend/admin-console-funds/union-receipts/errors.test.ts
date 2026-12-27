// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { denied, rejected } from '../../admin-fund-ledger/fixtures.ts';
import { fieldError, settled, textbox } from '../../admin-fund-ledger/helpers.ts';
import { choose, combobox } from '../../admin-settle-bills/helpers.ts';
import { chooseRadio, fill } from '../../admin-settle-bills-write/helpers.ts';
import { ENTRY, LIST, PATH, conflict, limited, service } from './fixtures.ts';
import { checkWrite, dialog, prepare, send, submit } from './flows.ts';

const errors = [
  [10403, denied, '当前账号没有这项操作的权限，请联系超级管理员开通。'],
  [20901, () => conflict(20901), '这次提交与之前的内容不一致，请关闭后重新打开再提交。'],
  [42901, limited, '操作太频繁，请稍后再试。'],
] as const;
const cases = (['录入', '红冲'] as const).flatMap((action, i) =>
  errors.map(
    ([code, reply, message], j) =>
      [66 + i * errors.length + j, action, code, reply, message] as const,
  ),
);

it.each(cases)(
  '[AC-F1-10m-RCPT#%i] %s首次提交收到 %i，显示确定的拒绝提示',
  { timeout: 60_000 },
  async (_, action, _code, reply, message) => {
    const api = service();
    api.server.once('POST', PATH[action], reply);
    await send(api, action);
    await waitFor(() => expect(document.body.textContent).toContain(message));
    expect(document.body.textContent).not.toContain('没有收到确定的结果，可能已经生效');
    checkWrite(api, action);
  },
);

it.each([
  [72, '录入', 'receipt_date', /回款日期/, '回款日期不能晚于今天'],
  [73, '录入', 'amount_fen', /回款金额/, '回款金额不符合要求，请核对'],
  [74, '红冲', 'reason', /原因/, '原因不符合要求，请核对'],
] as const)(
  '[AC-F1-10m-RCPT#%i] %s收到 20001 指向 %s，在对应字段下提示',
  { timeout: 60_000 },
  async (_, action, field, label, message) => {
    const api = service();
    api.server.once('POST', PATH[action], () => rejected([field]));
    await send(api, action);
    await waitFor(() => expect(fieldError(textbox(dialog(action), label))).toContain(message));
    checkWrite(api, action);
  },
);

it('[AC-F1-10m-RCPT#75] 20001 指向备注，提示核对已提交的备注', { timeout: 60_000 }, async () => {
  const api = service();
  const root = await prepare(api, '录入');
  const note = '入账附言';
  await fill(textbox(root, /备注/), note);
  api.server.once('POST', LIST, () => rejected(['note']));
  await submit(root, '录入');
  await settled(api.server);
  checkWrite(api, '录入', { ...ENTRY, note });
  const input = textbox(root, /备注/);
  await waitFor(() => expect(fieldError(input)).toContain('备注不符合要求，请核对'));
});

it('[AC-F1-10m-RCPT#76] 银行通道未开通时在到账账户下提示改选', { timeout: 60_000 }, async () => {
  const api = service();
  const root = await prepare(api, '录入');
  const bank = /企业对公银行账户/;
  const radios = within(root).queryAllByRole('radio', { name: bank });
  if (radios.length) await chooseRadio(root, bank);
  else await choose(root, /到账账户/, bank);
  api.server.once('POST', LIST, () => rejected(['cash_account']));
  await submit(root, '录入');
  await settled(api.server);
  checkWrite(api, '录入', { ...ENTRY, cash_account: 'CASH_BANK' });
  const input = radios[0] ?? combobox(root, /到账账户/);
  const message = '这个账户还不能用于回款，请改选其他账户';
  await waitFor(() => expect(fieldError(input)).toContain(message));
});

it('[AC-F1-10m-RCPT#77] 20001 指向其他字段时提示核对提交内容', { timeout: 60_000 }, async () => {
  const api = service();
  api.server.once('POST', LIST, () => rejected(['platform']));
  await send(api, '录入');
  expect(document.body.textContent).toContain('提交内容不符合要求，请核对后再提交。');
});
