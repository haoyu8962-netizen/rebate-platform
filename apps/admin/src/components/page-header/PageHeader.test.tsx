import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { PageHeader } from './index.ts';

afterEach(cleanup);

it('[AC-ADMUI-S3-UNIT#1] 标题的名称只有标题本身：标签、操作、说明都在标题之外；titleRef 指向标题', () => {
  const ref = createRef<HTMLElement>();
  render(
    <PageHeader
      title="提现单 1234ABCD"
      tags={<span>待审核</span>}
      extra={<button type="button">刷新</button>}
      note="导出尚未接入。"
      titleRef={ref}
      titleProps={{ tabIndex: -1 }}
    />,
  );
  const heading = screen.getByRole('heading', { name: '提现单 1234ABCD', level: 4 });
  expect(heading.textContent).toBe('提现单 1234ABCD');
  expect(ref.current).toBe(heading);
  ref.current?.focus();
  expect(document.activeElement).toBe(heading);
  for (const text of ['待审核', '刷新', '导出尚未接入。'])
    expect(heading.contains(screen.getByText(text))).toBe(false);
});

it('[AC-ADMUI-S3-UNIT#2] 返回：onClick 是按钮，to 是可直接打开的链接，名称都等于可见文字', () => {
  const onClick = vi.fn();
  render(<PageHeader title="详情" back={{ label: '返回提现审核', onClick }} />);
  fireEvent.click(screen.getByRole('button', { name: '返回提现审核' }));
  expect(onClick).toHaveBeenCalledTimes(1);
  cleanup();

  render(
    <MemoryRouter initialEntries={['/orders/1']}>
      <Routes>
        <Route
          path="/orders/:id"
          element={<PageHeader title="详情" back={{ label: '返回订单查询', to: '/orders' }} />}
        />
        <Route path="/orders" element={<p>订单列表</p>} />
      </Routes>
    </MemoryRouter>,
  );
  const link = screen.getByRole('link', { name: '返回订单查询' });
  expect(link.getAttribute('href')).toBe('/orders');
  fireEvent.click(link);
  expect(screen.getByText('订单列表')).toBeTruthy();
});
