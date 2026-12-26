// 后台体验 D-7（关闭 / 核销框写明类型与金额）与 N-3（字数计数下方留位）的单元测试。
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { componentsTexts } from '../../texts/components.ts';
import { reconTexts } from '../../texts/recon.ts';
import { ClawbackModal } from './ClawbackModal.tsx';
import { CloseModal } from './CloseModal.tsx';
import { RestoreModal } from './RestoreModal.tsx';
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

it('[AC-ADMUI-FIX-money-books#7] 关闭框填了原因：【取消】先问；被明确拒绝后 Esc 不关、【取消】直接关闭', () => {
  const onCancel = vi.fn();
  const dialog = (error: string | undefined) => (
    <CloseModal
      reconDiffId="d1"
      sending={false}
      fieldError={undefined}
      error={error}
      canSubmit
      onCancel={onCancel}
      onSubmit={() => {}}
    />
  );
  const view = render(dialog(undefined));
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'test reason' } });
  const cancel = screen.getByRole('button', { name: reconTexts.close.cancel });
  fireEvent.click(cancel);
  expect(screen.getByText(componentsTexts.discard.title)).toBeTruthy();
  expect(onCancel).not.toHaveBeenCalled();
  view.rerender(dialog(reconTexts.close.failed));
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape', keyCode: 27 });
  expect(onCancel).not.toHaveBeenCalled();
  fireEvent.click(cancel);
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUI-FIX-money-books#8] 恢复框被明确拒绝后备注仍可改：【取消】先问', () => {
  const onCancel = vi.fn();
  render(
    <RestoreModal
      reconDiffId="d3"
      typeName="test"
      refId="test-ref"
      expectedFen={100}
      busy={false}
      unknown={false}
      unknownHint={undefined}
      fieldError={undefined}
      error={reconTexts.restore.rateLimited}
      canSubmit
      onCancel={onCancel}
      onSubmit={() => {}}
      onRetry={() => {}}
      onCheck={() => {}}
    />,
  );
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'test note' } });
  fireEvent.click(screen.getByRole('button', { name: reconTexts.restore.cancel }));
  expect(screen.getByText(componentsTexts.discard.title)).toBeTruthy();
  expect(onCancel).not.toHaveBeenCalled();
});

const refusedProps = (onCancel: () => void) => ({
  fieldError: undefined,
  error: reconTexts.close.failed,
  canSubmit: true,
  onCancel,
  onSubmit: () => {},
});
const idleProps = { busy: false, covered: false, locked: false };

it.each([
  [
    '关闭',
    (onCancel: () => void) => (
      <CloseModal reconDiffId="d1" sending={false} {...refusedProps(onCancel)} />
    ),
  ],
  [
    '核销',
    (onCancel: () => void) => (
      <WriteOffModal
        reconDiffId="d2"
        withdrawalRef="wd-2"
        {...idleProps}
        {...refusedProps(onCancel)}
      />
    ),
  ],
  [
    '确认扣回',
    (onCancel: () => void) => (
      <ClawbackModal
        reconDiffId="d3"
        orderKey="order-3"
        dimensions={[]}
        expectedFen={100}
        {...idleProps}
        {...refusedProps(onCancel)}
      />
    ),
  ],
])(
  '[AC-ADMUI-FIX-money-books#11] %s框被明确拒绝后：右上角关闭先问，【取消】直接关闭',
  (_, dialog) => {
    const onCancel = vi.fn();
    render(dialog(onCancel));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'test note' } });
    fireEvent.click(document.querySelector('.ant-modal-close')!);
    expect(screen.getByText(componentsTexts.discard.title)).toBeTruthy();
    expect(onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: reconTexts.close.cancel }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  },
);
