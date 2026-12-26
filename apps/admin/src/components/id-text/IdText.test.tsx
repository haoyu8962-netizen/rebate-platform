import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { IdText } from './IdText.tsx';

// 后台体验 X-2: a long id shows its last 8 characters by style only; the cell's text is the full id
// (one text node), the hover title is the full id, the copy button adds no text. S2-3: the copy
// result is shown (antd message) and announced (live region), both outside the cell.

const ID = '3f2a9c1e-7b4d-4e8a-9f10-2c5d6e7f8a9b';

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'clipboard');
  vi.restoreAllMocks();
});

function textNodes(root: Node): string[] {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const out: string[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
    out.push(node.nodeValue ?? '');
  return out;
}

function cell(children: ReactNode): HTMLElement {
  render(
    <MemoryRouter>
      <table>
        <tbody>
          <tr>
            <td>{children}</td>
          </tr>
        </tbody>
      </table>
    </MemoryRouter>,
  );
  return screen.getByRole('cell');
}

it('[AC-ADMUX-X-2-UNIT#1] 单元格文本就是完整 ID，只有一个文本节点，悬停提示是全文', () => {
  const td = cell(<IdText value={ID} />);
  expect(td.textContent).toBe(ID);
  expect(textNodes(td)).toEqual([ID]);
  expect(screen.getAllByText(ID, { exact: true })).toHaveLength(1);
  expect(screen.getByTitle(ID).textContent).toBe(ID);
  expect(screen.getByRole('button', { name: '复制' }).textContent).toBe('');
});

function copyRow(onRow: () => void): void {
  render(
    <MemoryRouter>
      <table>
        <tbody>
          <tr onClick={onRow}>
            <td>
              <IdText value={ID} />
            </td>
          </tr>
        </tbody>
      </table>
    </MemoryRouter>,
  );
}

/** The polite live region of the copy result (outside the cell). */
function liveRegion(): HTMLElement {
  const regions = Array.from(document.body.querySelectorAll<HTMLElement>('[aria-live="polite"]'));
  const own = regions.filter((node) => node.classList.contains('admin-id-text__live'));
  expect(own).toHaveLength(1);
  return own[0]!;
}

it('[AC-ADMUX-X-2-UNIT#2] 复制按钮复制完整 ID、不触发行点击；按钮名恒为「复制」，说明指向该编号', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const onRow = vi.fn();
  copyRow(onRow);
  const button = screen.getByRole('button', { name: '复制' });
  const describedBy = button.getAttribute('aria-describedby');
  expect(describedBy).not.toBeNull();
  expect(document.getElementById(describedBy!)?.textContent).toBe(ID);
  await act(async () => {
    button.click();
  });
  expect(writeText).toHaveBeenCalledWith(ID);
  expect(onRow).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '复制' })).toBe(button);
});

it('[AC-ADMUX-S2-3-UNIT#1] 复制成功：页面上出现「已复制」提示并由读屏区播报，单元格文本仍恰为完整 ID', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  copyRow(vi.fn());
  expect(liveRegion().textContent).toBe('');
  await act(async () => {
    screen.getByRole('button', { name: '复制' }).click();
  });
  expect(liveRegion().textContent).toBe('已复制');
  const shown = await screen.findAllByText('已复制');
  expect(shown.some((node) => node.closest('.ant-message') !== null)).toBe(true);
  const td = screen.getByRole('cell');
  expect(td.textContent).toBe(ID);
  expect(textNodes(td)).toEqual([ID]);
  expect(td.contains(liveRegion())).toBe(false);
});

it('[AC-ADMUX-S2-3-UNIT#2] 剪贴板拒绝或不可用：提示并播报「复制失败」', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.reject(new Error('no')));
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  copyRow(vi.fn());
  await act(async () => {
    screen.getByRole('button', { name: '复制' }).click();
  });
  expect(liveRegion().textContent).toBe('复制失败');
  expect((await screen.findAllByText('复制失败')).length).toBeGreaterThan(0);
  expect(screen.getByRole('cell').textContent).toBe(ID);
  cleanup();

  // No clipboard at all (an address that is not a secure origin).
  Reflect.deleteProperty(navigator, 'clipboard');
  copyRow(vi.fn());
  await act(async () => {
    screen.getByRole('button', { name: '复制' }).click();
  });
  expect(liveRegion().textContent).toBe('复制失败');
});

it('[AC-ADMUX-X-2-UNIT#3] 链接与点击两种形式：文本仍是完整 ID，名字是 ID，不带复制按钮时整格名字也是 ID', () => {
  const td = cell(<IdText value={ID} to={`/orders/${ID}`} copyable={false} />);
  const link = screen.getByRole('link', { name: ID });
  expect(link.getAttribute('href')).toBe(`/orders/${ID}`);
  expect(td.textContent).toBe(ID);
  expect(screen.queryByRole('button')).toBeNull();
  expect(screen.getByRole('cell', { name: ID })).toBe(td);
  cleanup();

  const onClick = vi.fn();
  const td2 = cell(<IdText value={ID} onClick={onClick} />);
  expect(textNodes(td2)).toEqual([ID]);
  screen.getByRole('button', { name: ID }).click();
  expect(onClick).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUX-X-2-UNIT#4] full 只换样式：文本、悬停与复制说明仍是完整 ID；notice=false 只播报、不弹提示', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const td = cell(<IdText value={ID} full notice={false} />);
  expect(textNodes(td)).toEqual([ID]);
  expect(screen.getByTitle(ID).classList.contains('admin-id-text__value--full')).toBe(true);
  await act(async () => {
    screen.getByRole('button', { name: '复制' }).click();
  });
  expect(writeText).toHaveBeenCalledWith(ID);
  expect(liveRegion().textContent).toBe('已复制');
  expect(screen.getAllByText('已复制')).toHaveLength(1);
});
