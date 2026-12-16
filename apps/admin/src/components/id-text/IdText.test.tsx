import { act, cleanup, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { IdText } from './IdText.tsx';

// 后台体验 X-2: a long id shows its first 8 characters by style only; the cell's text is the full id
// (one text node), the hover title is the full id, the copy button adds no text.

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

it('[AC-ADMUX-X-2-UNIT#2] 复制按钮复制完整 ID，反馈只改按钮名不加文字，不触发行点击', async () => {
  const writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const onRow = vi.fn();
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
  await act(async () => {
    screen.getByRole('button', { name: '复制' }).click();
  });
  expect(writeText).toHaveBeenCalledWith(ID);
  expect(onRow).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: '已复制' })).toBeTruthy();
  expect(screen.getByRole('cell').textContent).toBe(ID);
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
