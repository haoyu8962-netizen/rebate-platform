// 后台体验 D-7（关闭 / 核销框写明类型与金额）与 N-3（字数计数下方留位）的单元测试。
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reconTexts } from '../../texts/recon.ts';
import { CloseModal } from './CloseModal.tsx';
import { WriteOffModal } from './WriteOffModal.tsx';

// antd Modal 在 jsdom 下注入样式后 getComputedStyle 变慢，单条可能超过默认 5 秒。
vi.setConfig({ testTimeout: 15_000 });

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const SUMMARY = reconTexts.dialogSummary('账实不符', '¥120.00', '¥118.00', '¥2.00');

it('[AC-ADMUX-D-7-UNIT#1] 关闭差错单框：单号上方写明类型与三项金额（抽屉同名标签）', () => {
  render(
    <CloseModal
      reconDiffId="d1"
      summary={SUMMARY}
      sending={false}
      fieldError={undefined}
      error={undefined}
      canSubmit
      onCancel={() => {}}
      onSubmit={() => {}}
    />,
  );
  const dialog = screen.getByRole('dialog');
  expect(SUMMARY).toBe('账实不符 · 我方已记 ¥120.00 · 对方 ¥118.00 · 差额 ¥2.00');
  expect(within(dialog).getByText(SUMMARY)).toBeTruthy();
});

it('[AC-ADMUX-D-7-UNIT#2] 核销框：写明类型与金额；不给 summary 时照旧只有单号', () => {
  render(
    <WriteOffModal
      reconDiffId="d2"
      withdrawalRef="wd-2"
      summary={SUMMARY}
      busy={false}
      covered={false}
      locked={false}
      fieldError={undefined}
      error={undefined}
      canSubmit
      onCancel={() => {}}
      onSubmit={() => {}}
    />,
  );
  expect(within(screen.getByRole('dialog')).getByText(SUMMARY)).toBeTruthy();
  cleanup();
  render(
    <CloseModal
      reconDiffId="d1"
      sending={false}
      fieldError={undefined}
      error={undefined}
      canSubmit
      onCancel={() => {}}
      onSubmit={() => {}}
    />,
  );
  expect(within(screen.getByRole('dialog')).queryByText(SUMMARY)).toBeNull();
});

it('[AC-ADMUX-N-3-UNIT#1] 文本框外层在下方留出一行，计数不被按钮压住', () => {
  render(
    <CloseModal
      reconDiffId="d1"
      sending={false}
      fieldError={undefined}
      error={undefined}
      canSubmit
      onCancel={() => {}}
      onSubmit={() => {}}
    />,
  );
  const box = within(screen.getByRole('dialog')).getByRole('textbox', {
    name: reconTexts.close.label,
  });
  const room = box.closest('.ant-input-textarea-affix-wrapper')?.parentElement;
  expect(room).toBeTruthy();
  expect(parseFloat(room!.style.paddingBottom)).toBeGreaterThan(0);
});
