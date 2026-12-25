// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { useRef, type ReactElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { DIALOG_BODY, useRevealNotices, type RevealState } from './index.ts';

afterEach(cleanup);

function Dialog(state: RevealState): ReactElement {
  const content = useRef<HTMLDivElement>(null);
  useRevealNotices(content, state);
  return (
    <div data-testid="body" style={DIALOG_BODY}>
      <div ref={content} />
    </div>
  );
}

it('提示新出现或不再被动态码弹窗盖住时滚到底，其他重渲染不滚', () => {
  const idle: RevealState = { covered: false, unknown: false, error: undefined };
  const view = render(<Dialog {...idle} />);
  const body = view.getByTestId('body');
  Object.defineProperty(body, 'scrollHeight', { value: 900 });
  const after = (state: RevealState): number => {
    body.scrollTop = 0;
    view.rerender(<Dialog {...state} />);
    return body.scrollTop;
  };
  expect(after(idle)).toBe(0);
  expect(after({ ...idle, error: 'a' })).toBe(900);
  expect(after({ ...idle, error: 'a' })).toBe(0);
  expect(after({ ...idle, error: 'b' })).toBe(900);
  expect(after({ covered: true, unknown: true, error: undefined })).toBe(0);
  expect(after({ covered: false, unknown: true, error: undefined })).toBe(900);
});
