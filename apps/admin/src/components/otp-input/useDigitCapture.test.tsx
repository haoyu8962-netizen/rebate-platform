import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { OtpInput } from './index.ts';

afterEach(cleanup);

function Step({ inert = false }: { readonly inert?: boolean }): ReactElement {
  const [code, setCode] = useState('');
  return (
    <>
      <input aria-label="别的输入框" />
      <div role="dialog" aria-label="验证" tabIndex={-1} inert={inert}>
        <h2 tabIndex={-1}>输入动态码</h2>
        <OtpInput value={code} onChange={setCode} label="动态码" hint="6 位数字" />
        <button type="button">取消</button>
      </div>
    </>
  );
}

const input = (): HTMLInputElement => screen.getByLabelText<HTMLInputElement>('动态码');
const title = (): HTMLElement => screen.getByText('输入动态码');

function paste(target: Element, text: string): boolean {
  return fireEvent.paste(target, { clipboardData: { getData: () => text } });
}

it('[AC-ADMUI-S12-UNIT#2] 焦点在步骤标题或弹窗上时，键入的数字进入动态码输入框，一位不丢、不重复', async () => {
  const user = userEvent.setup();
  render(<Step />);
  title().focus();
  expect(document.activeElement).toBe(title());
  await user.keyboard('123456');
  expect(document.activeElement).toBe(input());
  expect(input().value).toBe('123456');
  cleanup();

  render(<Step />);
  screen.getByRole('dialog').focus();
  await user.keyboard('7');
  expect(input().value).toBe('7');
});

it('[AC-ADMUI-S12-UNIT#3] 焦点在标题上粘贴恰好 6 位数字（可带空格）时填入；位数不对时不动', () => {
  render(<Step />);
  title().focus();
  expect(paste(title(), '12345')).toBe(true);
  expect(paste(title(), '订单 123456')).toBe(true);
  expect(input().value).toBe('');
  expect(document.activeElement).toBe(title());
  expect(paste(title(), ' 123 456\n')).toBe(false);
  expect(input().value).toBe('123456');
  expect(document.activeElement).toBe(input());
});

it('[AC-ADMUI-S12-UNIT#4] 不抢别处的输入：别的输入框、按钮、快捷键、字母，或整个弹窗被隔离时', async () => {
  const user = userEvent.setup();
  const view = render(<Step />);
  const other = screen.getByLabelText<HTMLInputElement>('别的输入框');
  other.focus();
  await user.keyboard('12');
  expect(other.value).toBe('12');
  screen.getByRole('button', { name: '取消' }).focus();
  await user.keyboard('3');
  title().focus();
  await user.keyboard('a{Control>}4{/Control}');
  expect(document.activeElement).toBe(title());
  view.rerender(<Step inert />);
  (document.activeElement as HTMLElement).blur();
  await user.keyboard('5');
  expect(input().value).toBe('');
});
