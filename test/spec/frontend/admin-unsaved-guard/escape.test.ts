// @vitest-environment jsdom
import { act, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import * as sms from '../admin-messages/helpers.ts';
import { createServer as smsServer, failure, smsPath } from '../admin-messages/fixtures.ts';
import * as icons from '../admin-platform-icons/helpers.ts';
import * as upload from '../admin-platform-icons-upload/helpers.ts';
import { pngFile } from '../admin-platform-icons-upload/fixtures.ts';
import { installMediaQuery } from '../admin-auth-qr/helpers.ts';
import * as switches from '../admin-kill-switches/helpers.ts';
import * as exportsUi from '../admin-exports-filters/exports-helpers.ts';
import {
  createServer as exportsServer,
  exportRow,
} from '../admin-exports-filters/exports-fixtures.ts';
import * as reports from '../admin-agent-traces/helpers.ts';
import { createServer as reportsServer, REPORT_ROW } from '../admin-agent-traces/fixtures.ts';

const FLOW_TIMEOUT = 90_000;
const PREVIEW = '【凑狸】测试通知：${net}已转入${payout_channel_name}，请查收。';
const SOURCE = 'https://example.test/fake-icon-source';
const NOTE = '测试操作说明，请勿真实执行';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Both rc-dialog's wrapper and rc-drawer's container handle the bubbling keydown by keyCode.
async function escape(target: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(target, { key: 'Escape', code: 'Escape', keyCode: 27 });
  });
}

// rc-dialog closes on a click whose target is its wrapper, rc-drawer on its mask. Use the
// same sequence on a clean dialog below to prove that the interaction really closes it.
async function mask(dialog: HTMLElement): Promise<void> {
  const target =
    dialog.closest('.ant-modal-wrap') ??
    dialog.closest('.ant-drawer')?.querySelector('.ant-drawer-mask');
  expect(target, '可点击的遮罩').not.toBeNull();
  await act(async () => {
    fireEvent.mouseDown(target!);
    fireEvent.mouseUp(target!);
    fireEvent.click(target!);
  });
}

function expectOpen(dialog: HTMLElement): void {
  expect(sms.openDialogs(), '填写框仍然打开').toContain(dialog);
}

async function expectClosed(dialog: HTMLElement): Promise<void> {
  await waitFor(() => expect(sms.openDialogs()).not.toContain(dialog));
}

async function closeExplicitly(dialog: HTMLElement, name: RegExp): Promise<void> {
  const before = sms.openDialogs().length;
  await sms.click(within(dialog).getByRole('button', { name }));
  await expectClosed(dialog);
  expect(sms.openDialogs()).toHaveLength(before - 1);
}

const CANCEL = /^取消$/;
const CLOSE = /^(关闭|close)$/i;

async function editSms(): Promise<HTMLElement> {
  const drawer = await sms.openDrawer('WD_SUCCESS');
  const field = sms.textbox(drawer, sms.LABEL.preview);
  expect(field.value).not.toBe(PREVIEW);
  await sms.fill(field, PREVIEW);
  expect(field.value).toBe(PREVIEW);
  return drawer;
}

it(
  '[AC-F1-08cv-ESC#1] 短信登记被 20001 拒绝后 Esc 和遮罩不丢正文，取消照旧关闭',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = smsServer();
    server.once('PUT', smsPath('WD_SUCCESS'), () =>
      failure(20001, { fields: ['preview_text'], reason: 'notify_preview_vars_mismatch' }),
    );
    await sms.mount(server);
    const drawer = await editSms();
    await sms.saveDirect(server, drawer, 'WD_SUCCESS');
    const current = await sms.otherDialog();
    await sms.expectFieldError(sms.textbox(current, sms.LABEL.preview));
    expect(sms.textbox(current, sms.LABEL.preview).value).toBe(PREVIEW);
    await escape(sms.textbox(current, sms.LABEL.preview));
    expectOpen(current);
    expect(sms.textbox(current, sms.LABEL.preview).value).toBe(PREVIEW);
    await mask(current);
    expectOpen(current);
    expect(sms.textbox(current, sms.LABEL.preview).value).toBe(PREVIEW);
    await closeExplicitly(current, CANCEL);
    expect(server.requests('PUT', smsPath('WD_SUCCESS'))).toHaveLength(1);
  },
);

it(
  '[AC-F1-08cv-ESC#2] 短信动态码取消后正文仍受保护，右上角关闭及无修改时 Esc 和遮罩照旧',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = smsServer();
    await sms.mount(server);
    const drawer = await editSms();
    await sms.click(sms.action(drawer, sms.SAVE));
    await sms.cancelStepUp(await sms.stepUpDialog());
    await waitFor(() => expect(sms.stepUpOpen()).toBe(false));
    await sms.settled(server);
    const current = await sms.otherDialog();
    expect(sms.textbox(current, sms.LABEL.preview).value).toBe(PREVIEW);
    await escape(sms.textbox(current, sms.LABEL.preview));
    expectOpen(current);
    expect(sms.textbox(current, sms.LABEL.preview).value).toBe(PREVIEW);
    await mask(current);
    expectOpen(current);
    expect(sms.textbox(current, sms.LABEL.preview).value).toBe(PREVIEW);
    await closeExplicitly(current, CLOSE);

    const clean = await sms.openDrawer('WD_SUCCESS');
    await escape(sms.textbox(clean, sms.LABEL.preview));
    await expectClosed(clean);
    const cleanAgain = await sms.openDrawer('WD_SUCCESS');
    await mask(cleanAgain);
    await expectClosed(cleanAgain);
    expect(server.writes()).toEqual([]);
  },
);

function mountIcons() {
  installMediaQuery();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-12T10:30:00+08:00'));
  return upload.mountUpload();
}

it(
  '[AC-F1-08cv-ESC#3] 上传图标选文件后 Esc 和遮罩不关闭，取消、关闭及空弹窗照旧',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { server } = mountIcons();
    await icons.listTable();
    const open = () => upload.openUploadFromRow('taobao', '淘宝');
    const modal = await open();
    const file = pngFile('example-fake-logo.png', 8192);
    await upload.chooseFile(modal, file);
    await waitFor(() => expect(upload.onlyButton(modal, upload.COPY.upload).disabled).toBe(false));
    expect(modal.textContent).toContain(file.name);
    await escape(modal);
    expectOpen(modal);
    expect(modal.textContent).toContain(file.name);
    await mask(modal);
    expectOpen(modal);
    expect(modal.textContent).toContain(file.name);
    await icons.click(upload.onlyButton(modal, upload.COPY.upload));
    await waitFor(() => expect(upload.uploads(server)).toHaveLength(1));
    const url = server.uploads.values().next().value!.data.url;
    await upload.previewShown(modal, url);
    const source = upload.field(modal, upload.COPY.sourceLabel);
    await upload.typeText(source, SOURCE);
    expect(source.value).toBe(SOURCE);
    await escape(source);
    expectOpen(modal);
    await upload.previewShown(modal, url);
    expect(upload.field(modal, upload.COPY.sourceLabel).value).toBe(SOURCE);
    await mask(modal);
    expectOpen(modal);
    await upload.previewShown(modal, url);
    expect(upload.field(modal, upload.COPY.sourceLabel).value).toBe(SOURCE);
    await closeExplicitly(modal, CANCEL);

    const changed = await open();
    await upload.chooseFile(changed, file);
    await waitFor(() => expect(changed.textContent).toContain(file.name));
    await closeExplicitly(changed, CLOSE);
    const clean = await open();
    await escape(clean);
    await expectClosed(clean);
    const cleanAgain = await open();
    await mask(cleanAgain);
    await expectClosed(cleanAgain);
    expect(upload.nonGet(server)).toEqual(upload.uploads(server));
    expect(upload.uploads(server)).toHaveLength(1);
  },
);

it(
  '[AC-F1-08cv-ESC#4] 修改图标来源后 Esc 与遮罩不关闭，显式关闭与未修改时照旧',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { server } = mountIcons();
    await icons.listTable();
    const drawer = await icons.openHistory('wecom', '企业微信');
    const cards = await icons.cardsShown(drawer, '企业微信', [1]);
    const open = async () => {
      await icons.click(icons.button(cards.get(1)!, '修改来源 企业微信 版本 1'));
      return icons.dialog('修改来源 · 企业微信 版本 1');
    };
    const modal = await open();
    const field = upload.field(modal, upload.COPY.sourceLabel);
    const registered = 'https://example.test/brand/wecom';
    expect(field.value).toBe(registered);
    await upload.typeText(field, SOURCE);
    expect(field.value).toBe(SOURCE);
    await escape(field);
    expectOpen(modal);
    expect(upload.field(modal, upload.COPY.sourceLabel).value).toBe(SOURCE);
    await mask(modal);
    expectOpen(modal);
    expect(upload.field(modal, upload.COPY.sourceLabel).value).toBe(SOURCE);
    await closeExplicitly(modal, CANCEL);

    const changed = await open();
    const cleared = upload.field(changed, upload.COPY.sourceLabel);
    await upload.typeText(cleared, '');
    expect(cleared.value).toBe('');
    await escape(cleared);
    expectOpen(changed);
    expect(upload.field(changed, upload.COPY.sourceLabel).value).toBe('');
    await closeExplicitly(changed, CLOSE);
    const clean = await open();
    expect(upload.field(clean, upload.COPY.sourceLabel).value).toBe(registered);
    await escape(upload.field(clean, upload.COPY.sourceLabel));
    await expectClosed(clean);
    const cleanAgain = await open();
    await mask(cleanAgain);
    await expectClosed(cleanAgain);
    expect(upload.openDrawers('企业微信')).toHaveLength(1);
    expect(upload.nonGet(server)).toEqual([]);
  },
);

// The three note dialogs already disallow mask close. Preserve that and both intentional exit
// controls, while ensuring Esc only dismisses a clean form.
async function checkNote(open: () => Promise<HTMLElement>, label: RegExp): Promise<void> {
  const getField = (dialog: HTMLElement) =>
    within(dialog).getByRole('textbox', { name: label }) as HTMLTextAreaElement;
  const modal = await open();
  await sms.fill(getField(modal), NOTE);
  expect(getField(modal).value).toBe(NOTE);
  await escape(getField(modal));
  expectOpen(modal);
  expect(getField(modal).value).toBe(NOTE);
  await mask(modal);
  expectOpen(modal);
  expect(getField(modal).value).toBe(NOTE);
  await closeExplicitly(modal, CANCEL);

  const changed = await open();
  await sms.fill(getField(changed), NOTE);
  await closeExplicitly(changed, CLOSE);
  const clean = await open();
  expect(getField(clean).value).toBe('');
  await mask(clean);
  expectOpen(clean);
  await escape(getField(clean));
  await expectClosed(clean);
}

it(
  '[AC-F1-08cv-ESC#5] 紧急开关操作说明填写后 Esc 不关，空说明与显式关闭照旧',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const { server } = await switches.mount();
    await checkNote(() => switches.confirm(), /操作说明/);
    expect(server.requests('POST')).toEqual([]);
    expect(server.requests('PUT')).toEqual([]);
  },
);

it(
  '[AC-F1-08cv-ESC#6] 导出原因填写后 Esc 不关，空原因与显式关闭照旧',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const id = 'exp_ExampleUnsaved01';
    const task = exportRow(id, 'failed', { masked: false, resource: 'users' });
    const server = exportsServer([], [task]);
    await exportsUi.mount(server, { permissions: { isSuper: true, permissions: [] } });
    await exportsUi.rowsAre([id]);
    const open = async () => {
      await exportsUi.click(exportsUi.control(exportsUi.main(), '重试'));
      return sms.otherDialog();
    };
    await checkNote(open, /导出原因/);
    expect(server.log.filter((request) => request.method === 'POST')).toEqual([]);
  },
);

it(
  '[AC-F1-08cv-ESC#7] AI 举报处理备注填写后 Esc 不关，空备注与显式关闭照旧',
  { timeout: FLOW_TIMEOUT },
  async () => {
    const server = reportsServer();
    await reports.mount(server);
    const root = await reports.openTab(reports.REPORTS_TAB);
    await reports.rowsShown(root, [
      REPORT_ROW.overdue,
      REPORT_ROW.fresh,
      REPORT_ROW.handled,
      REPORT_ROW.orphan,
    ]);
    await reports.settled(server);
    const open = async () => {
      const row = reports.rowOf(reports.panel(reports.REPORTS_TAB), REPORT_ROW.fresh);
      await reports.click(reports.action(row, reports.HANDLE_ENTRY));
      return reports.noteDialog();
    };
    await checkNote(open, reports.LABEL.note);
    expect(server.handles()).toEqual([]);
  },
);
