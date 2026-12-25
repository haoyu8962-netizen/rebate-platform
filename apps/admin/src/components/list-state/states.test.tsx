import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LOADING_DELAY_MS } from '../../motion.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from './index.ts';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('[AC-ADMUI-S7-UNIT#1] 没有数据只有一句话；有条件时给【重置条件】，没有 onReset 就不放按钮', () => {
  const onReset = vi.fn();
  const view = render(<ListEmpty name="订单" onReset={onReset} />);
  expect(screen.getByText('暂无订单').closest('.ant-empty')).not.toBeNull();
  expect(screen.queryByRole('button')).toBeNull();

  view.rerender(<ListEmpty name="订单" filtered onReset={onReset} />);
  expect(screen.getByText('没有符合条件的订单')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '重置条件' }));
  expect(onReset).toHaveBeenCalledTimes(1);

  view.rerender(<ListEmpty name="订单" filtered />);
  expect(screen.queryByRole('button')).toBeNull();
});

it('[AC-ADMUI-S7-UNIT#2] 加载失败给【重试】；页面自己的句子优先', () => {
  const onRetry = vi.fn();
  const view = render(<ListFailed name="提现单" onRetry={onRetry} />);
  expect(screen.getByText('提现单加载失败').closest('.ant-result-error')).not.toBeNull();
  expect(screen.getByText('网络错误或服务异常，请稍后重试。')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(onRetry).toHaveBeenCalledTimes(1);

  view.rerender(
    <ListFailed name="提现单" onRetry={onRetry} title="读取失败" description="条件有误" />,
  );
  expect(screen.queryByText('提现单加载失败')).toBeNull();
  expect(screen.getByText('读取失败')).toBeTruthy();
  expect(screen.getByText('条件有误')).toBeTruthy();
});

it('[AC-ADMUI-S7-UNIT#3] 无权限写明对象、不写权限键，没有重试', () => {
  render(<Forbidden name="订单" />);
  expect(screen.getByText('无权限查看').closest('.ant-result-403')).not.toBeNull();
  expect(screen.getByText('当前账号没有查看订单的权限，请联系超级管理员开通。')).toBeTruthy();
  expect(screen.queryByRole('button')).toBeNull();
});

it('[AC-ADMUI-S7-UNIT#4] 首次加载立即告知读屏，骨架等过统一延迟才显示', () => {
  vi.useFakeTimers();
  const { container } = render(<FirstLoad rows={3} />);
  const bars = (): HTMLElement =>
    container.querySelector<HTMLElement>('.ant-skeleton')!.parentElement!;
  expect(screen.getByRole('status').textContent).toBe('正在加载');
  expect(bars().style.visibility).toBe('hidden');
  act(() => {
    vi.advanceTimersByTime(LOADING_DELAY_MS);
  });
  expect(bars().style.visibility).toBe('');
  expect(container.querySelectorAll('.ant-skeleton-paragraph li')).toHaveLength(3);
});
