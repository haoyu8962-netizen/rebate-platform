// @vitest-environment jsdom
import { waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  PENDING_JD_ID,
  PID,
  VERIFY,
  activateUrl,
  screenshot,
} from '../admin-union-pids/fixtures.ts';
import {
  FLOW_TIMEOUT,
  LABEL,
  STEP_UP_TITLE,
  actions,
  assertVerified,
  assertWrite,
  chooseFile,
  click,
  dialog,
  fill,
  fillTime,
  mount,
  openActivate,
  row,
  settle,
  stepUpOpen,
  textbox,
  verify,
} from '../admin-union-pids/helpers.ts';
import { allowActivation } from './activation-fixture.ts';
import { activationParts, requireSudo, submitActivation } from './activation.ts';

it(
  '[AC-F1-08czr#1] 启用收到 10003 后取消验证，不重发，保留时间、原因和截图供本人再次提交',
  async () => {
    const { server } = await mount();
    const path = activateUrl(PENDING_JD_ID);
    const release = server.hold('POST', path, requireSudo);
    const form = await openActivate(PID.pendingJd);
    await fillTime(textbox(form, LABEL.confirmedAt), '2026-10-22 09:30:00');
    await chooseFile(form, screenshot('hjy.png', 'image/png', 2048));
    await fill(textbox(form, LABEL.reason), '花卷云已忽略');
    const time = textbox(form, LABEL.confirmedAt).value;
    const original = await activationParts(await submitActivation(server, form, path));
    release();
    await waitFor(() => expect(stepUpOpen()).toBe(true), { timeout: 2000 });
    const modal = await dialog(STEP_UP_TITLE);
    expect(server.requests('POST', path)).toHaveLength(1);
    await click(within(modal).getByRole('button', { name: '取消' }));
    await waitFor(() => expect(stepUpOpen()).toBe(false), { timeout: 2000 });
    await settle();
    const resumed = await dialog(/启用/);
    expect(textbox(resumed, LABEL.confirmedAt).value).toBe(time);
    expect(textbox(resumed, LABEL.reason).value).toBe('花卷云已忽略');
    expect(server.requests('POST', VERIFY)).toEqual([]);
    expect(server.requests('POST', path)).toHaveLength(1);

    // 不再选文件，直接提交，核对截图内容。
    allowActivation(server, PENDING_JD_ID);
    const again = await submitActivation(server, resumed, path, { submitted: 1 });
    expect(await activationParts(again)).toEqual(original);
    expect(server.requests('POST', path)).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);

it(
  '[AC-F1-08czr#32] 启用先提交，收到 10003 不自动重发；输入动态码后用验证结果原样重发一次（接替 F1-10gb-STEPUP#1 的启用行）',
  async () => {
    const path = activateUrl(PENDING_JD_ID);
    const { server } = await mount();
    const release = server.hold('POST', path, requireSudo);
    const form = await openActivate(PID.pendingJd);
    await fillTime(textbox(form, LABEL.confirmedAt), '2026-10-22 09:30:00');
    await chooseFile(form, screenshot('hjy.png', 'image/png', 2048));
    await fill(textbox(form, LABEL.reason), '花卷云已忽略');
    const first = await submitActivation(server, form, path);
    assertVerified(server, 0);
    const original = await activationParts(first);
    expect(original.version).toBe('0');
    expect(original.reason).toBe('花卷云已忽略');
    expect(original.name).toBe('hjy.png');
    release();
    await waitFor(() => expect(stepUpOpen()).toBe(true), { timeout: 2000 });
    const modal = await dialog(STEP_UP_TITLE);
    await settle();
    expect(server.requests('POST', path)).toHaveLength(1);
    assertVerified(server, 0);
    await verify(modal);
    await waitFor(() => expect(server.requests('POST', path)).toHaveLength(2), {
      timeout: 2000,
    });
    const again = server.requests('POST', path)[1]!;
    assertWrite(again, 'test-totp-1');
    assertVerified(server, 1);
    expect(again.form?.get('hjy_ignore_evidence')).toBeInstanceOf(Blob);
    expect(again.form?.get('expected_row_version')).toBe('0');
    expect(await activationParts(again)).toEqual(original);
    await waitFor(() => expect(actions(row(PID.pendingJd), /^停用/)).toHaveLength(1));
    expect(server.requests('POST', path)).toHaveLength(2);
  },
  FLOW_TIMEOUT,
);
