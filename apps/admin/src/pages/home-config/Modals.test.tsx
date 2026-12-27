// Closing the dialogs that take input: nothing changed closes at once; a changed choice or
// percentage stays on Esc, and 【取消】 and the X ask before it is dropped.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { componentsTexts } from '../../texts/components.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { GrayModal, PublishModal } from './Modals.tsx';

const ask = componentsTexts.discard;

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    matches: false,
    media,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(() => true),
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const common = { page: '首页（home）', writing: false, refusal: null };
const dialog = () => screen.getByRole('dialog');
const press = async (name: string | RegExp, scope: HTMLElement = document.body) => {
  await act(async () => {
    fireEvent.click(within(scope).getByRole('button', { name }));
  });
};
const escape = async () => {
  await act(async () => {
    fireEvent.keyDown(dialog(), { key: 'Escape', code: 'Escape', keyCode: 27 });
  });
};
const type = async (value: string) => {
  await act(async () => {
    fireEvent.change(within(dialog()).getByRole('spinbutton'), { target: { value } });
  });
};
const CLOSE = /^close$/i;

it('[AC-ADMUI-FIX-content#1] 灰度百分比改过后 Esc 不关闭，取消与右上角先问；改回原值则直接关闭', async () => {
  const onCancel = vi.fn();
  render(<GrayModal {...common} version={7} percent={10} onCancel={onCancel} onSubmit={vi.fn()} />);
  await type('35');
  await escape();
  expect(onCancel).not.toHaveBeenCalled();
  await press(t.actions.cancel, dialog());
  expect(onCancel).not.toHaveBeenCalled();
  expect(await screen.findByText(ask.title)).toBeTruthy();
  await press(ask.keep);
  expect(onCancel).not.toHaveBeenCalled();
  expect(within(dialog()).getByRole<HTMLInputElement>('spinbutton').value).toBe('35');
  await press(CLOSE, dialog());
  expect(onCancel).not.toHaveBeenCalled();
  // antd puts a space between two characters.
  await press(new RegExp(`^${[...ask.ok].join('\\s*')}$`));
  expect(onCancel).toHaveBeenCalledTimes(1);

  await type('10');
  await press(t.actions.cancel, dialog());
  expect(onCancel).toHaveBeenCalledTimes(2);
  await escape();
  expect(onCancel).toHaveBeenCalledTimes(3);
});

it('[AC-ADMUI-FIX-content#2] 发布框改过发布方式后取消先问，选回来则直接关闭；写入中关不掉', async () => {
  const onCancel = vi.fn();
  const props = {
    ...common,
    version: 8,
    dirty: false,
    current: 4,
    clock: { now: () => 0 },
    onCancel,
    onSubmit: vi.fn(),
  };
  const view = render(<PublishModal {...props} />);
  const choose = async (name: string) => {
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole('radio', { name }));
    });
  };
  await choose(t.publish.full);
  await escape();
  await press(t.actions.cancel, dialog());
  expect(onCancel).not.toHaveBeenCalled();
  expect(await screen.findByText(ask.title)).toBeTruthy();
  await press(ask.keep);
  await choose(t.publish.gray);
  await press(t.actions.cancel, dialog());
  expect(onCancel).toHaveBeenCalledTimes(1);

  view.rerender(<PublishModal {...props} writing />);
  await escape();
  expect(
    within(dialog()).getByRole<HTMLButtonElement>('button', { name: t.actions.cancel }).disabled,
  ).toBe(true);
  expect(within(dialog()).queryByRole('button', { name: CLOSE })).toBeNull();
  expect(onCancel).toHaveBeenCalledTimes(1);
});
