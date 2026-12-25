import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PlannedOperationsContext } from '../planned/index.ts';
import { AdminSearch } from './index.ts';

const custom = vi.hoisted(() => vi.fn());
vi.mock('@refinedev/core', () => {
  const getProvider = () => ({ custom });
  return { useDataProvider: () => getProvider };
});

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
  custom.mockReset();
  vi.unstubAllGlobals();
});

it('[AC-ADMUI-SH2-UNIT#1] 搜索接口还没上线时顶栏什么都不放', () => {
  const { container } = render(
    <PlannedOperationsContext value={new Set(['adminSearch'])}>
      <AdminSearch onOpenHit={() => {}} />
    </PlannedOperationsContext>,
  );
  expect(container.childElementCount).toBe(0);
});

it('[AC-ADMUI-SH2-UNIT#2] 选中订单或提现单的结果会打开它，面板随之关闭', async () => {
  const onOpenHit = vi.fn();
  custom.mockResolvedValue({
    data: {
      items: [
        { type: 'order', id: 'o-1', summary: 'order one' },
        { type: 'withdrawal', id: 'w-1', summary: 'withdrawal one' },
      ],
      truncated: false,
    },
  });
  render(<AdminSearch onOpenHit={onOpenHit} />);
  const box = screen.getByRole('textbox');
  for (const [name, hit] of [
    [/order one/, ['order', 'o-1']],
    [/withdrawal one/, ['withdrawal', 'w-1']],
  ] as const) {
    fireEvent.change(box, { target: { value: '1' } });
    await act(async () => {
      fireEvent.keyDown(box, { key: 'Enter', code: 'Enter' });
      fireEvent.keyUp(box, { key: 'Enter', code: 'Enter' });
    });
    fireEvent.click(await screen.findByRole('option', { name }));
    expect(onOpenHit).toHaveBeenLastCalledWith(...hit);
    expect(screen.queryByRole('option')).toBeNull();
  }
});
