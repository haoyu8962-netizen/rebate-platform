// @vitest-environment jsdom
// F1-08ed: 推广位【停用】的原因（选填，1–200 字）按 Unicode 码点计，与 POST
// /admin/v1/union-pids/{pid_id}/retire 的服务端（union/domain/admin-reason.ts，[...value].length）
// 一致。写请求只在动态码之后发出：这里以「是否进入动态码」判断是否会提交。
import { cleanup, render } from '@testing-library/react';
import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { askSudo, ordinaryButton } from '../admin-step-up-tiers/union-submit.ts';
import { RetireDialog } from '../../../../apps/admin/src/pages/unions/RetireDialog.tsx';
import type { StepUp, StepUpRequest } from '../../../../apps/admin/src/pages/unions/useStepUp.tsx';
import { ACTIVE_ID, PID, ok, pids, retireUrl } from '../admin-union-pids/fixtures.ts';
import { dialog, mount, openRetire } from '../admin-union-pids/helpers.ts';
import { expectAccepted, noteField, press, settle, type, waitFlagged } from './dom.ts';
import { fits, over, padded } from './support.ts';

type Ask = (request: StepUpRequest) => void;

function activeRow() {
  const row = pids().find((item) => item.pid_id === ACTIVE_ID);
  expect(row, 'the active PID sample').toBeDefined();
  return row!;
}

function renderRetire(ask: Ask): void {
  const stepUp: StepUp = { ask, open: false, modal: createElement('div') };
  render(
    createElement(RetireDialog, {
      row: activeRow(),
      stepUp,
      onClose: () => undefined,
      onRetired: () => undefined,
      onConflict: () => undefined,
    }),
  );
}

it(
  '[AC-F1-08ed-UNIONS#1] 推广位【停用】原因 199 个汉字 + 1 个「𠮷」（前后带空白，去首尾空白后 200 码点）：输入框不按 UTF-16 截断、不报错，【验证并停用】进入动态码；201 码点：在原因旁报错、不进入动态码',
  { timeout: 60_000 },
  async () => {
    const { server } = await mount();
    const form = await openRetire(PID.active);
    const path = retireUrl(ACTIVE_ID);
    const typed = padded(fits('停'));
    await type(noteField(), typed);
    expectAccepted(noteField(), typed, false);
    const tooLong = /原因最多\s*200\s*字/;
    expect(document.body.textContent).not.toMatch(tooLong);
    const step = await askSudo(server, form, 'POST', path);
    expect(step.first.body).toEqual({ expected_row_version: 1, reason: typed.trim() });
    expect(document.body.textContent).not.toMatch(tooLong);
    // 旧夹具按 UTF-16 计长，单独回答这次恰好 200 码点的重发。
    server.once('POST', path, () => ok({ ...activeRow(), status: 'retired', row_version: 2 }));
    await step.confirm();
    expect(server.requests('POST', path)).toHaveLength(2);
    cleanup();

    const refused = vi.fn<Ask>();
    renderRetire(refused);
    await type(noteField(), padded(over('停')));
    await press(ordinaryButton(await dialog(/停用推广位/), /^确认停用$/));
    await waitFlagged(noteField);
    await settle();
    expect(
      refused,
      'no step-up (and no request) for a 201-code-point reason',
    ).not.toHaveBeenCalled();
  },
);
