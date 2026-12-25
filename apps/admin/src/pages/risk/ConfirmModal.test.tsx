// @vitest-environment jsdom
import { cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { componentsTexts } from '../../texts/components.ts';
import { riskTexts } from '../../texts/risk.ts';
import { ConfirmModal } from './ConfirmModal.tsx';
import type { RiskRule } from './model.ts';

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const t = riskTexts.rules.confirm;
const ask = componentsTexts.discard;
const RULE = {
  rule_id: 'R1',
  name: '测试规则',
  scene: 'withdraw',
  risk_action: 'hold',
  status: 'enabled',
} as unknown as RiskRule;

beforeEach(() => {
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('[AC-ADMUI-FIX-users-orders#10] 停用规则：没填原因直接关闭；填了原因 Esc 不关，【取消】先问', async () => {
  const cancel = vi.fn();
  render(
    <ConfirmModal rule={RULE} change="disable" reason="" onCancel={cancel} onConfirm={() => {}} />,
  );
  const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
  press(t.cancel);
  expect(cancel).toHaveBeenCalledOnce();

  fireEvent.change(screen.getByRole('textbox'), { target: { value: '误伤较多' } });
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', code: 'Escape', keyCode: 27 });
  press(t.cancel);
  expect(await screen.findByText(ask.title)).toBeTruthy();
  expect(cancel).toHaveBeenCalledOnce();
  press(/^放\s*弃$/);
  expect(cancel).toHaveBeenCalledTimes(2);
});
