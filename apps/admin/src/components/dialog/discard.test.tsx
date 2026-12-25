// 放弃确认：没填直接关，填了先问；结果未知后直接关，又改过才问。
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { componentsTexts } from '../../texts/components.ts';
import { useDiscard, type DiscardOptions } from './discard.tsx';

const CANCEL = 'cancel';
const X = 'close icon';
const title = componentsTexts.discard.title;

type Props = Omit<DiscardOptions, 'text' | 'onClose'>;

function setup(first: Props) {
  const onClose = vi.fn();
  function Dialog(props: Props): ReactElement {
    const discard = useDiscard({ ...props, text: CANCEL, onClose });
    return (
      <>
        {discard.button}
        <button onClick={discard.close}>{X}</button>
      </>
    );
  }
  const view = render(<Dialog {...first} />);
  return {
    onClose,
    update: (props: Props) => view.rerender(<Dialog {...props} />),
    press: (name: string) => fireEvent.click(screen.getByRole('button', { name })),
  };
}

afterEach(cleanup);

it('[AC-ADMUI-DISCARD#1] 没填直接关；填了先问，确认后才关', () => {
  const dialog = setup({ dirty: false });
  dialog.press(CANCEL);
  expect(dialog.onClose).toHaveBeenCalledTimes(1);
  dialog.update({ dirty: true });
  dialog.press(X);
  expect(dialog.onClose).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(title)).not.toBeNull();
});

it('[AC-ADMUI-DISCARD#2] 结果未知后直接关；发送途中或之后改过就先问', () => {
  const dialog = setup({ dirty: true, content: 'a' });
  dialog.update({ dirty: true, content: 'a', disabled: true });
  dialog.update({ dirty: true, content: 'ab', disabled: true });
  dialog.update({ dirty: true, content: 'ab', unanswered: true });
  dialog.press(CANCEL);
  expect(dialog.onClose).not.toHaveBeenCalled();
  expect(screen.queryByText(title)).not.toBeNull();
  dialog.update({ dirty: true, content: 'a', unanswered: true });
  dialog.press(CANCEL);
  expect(dialog.onClose).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUI-DISCARD#4] 两次提交都没有答复：以后一次发出的内容为准；后一次被明确拒绝则仍以前一次为准', () => {
  const dialog = setup({ dirty: true, content: 'a' });
  const send = (content: string, lastUnanswered: boolean) => {
    dialog.update({
      dirty: true,
      content,
      disabled: true,
      unanswered: true,
      lastUnanswered: false,
    });
    dialog.update({ dirty: true, content, unanswered: true, lastUnanswered });
  };
  send('a', true);
  send('b', true);
  dialog.press(X);
  expect(dialog.onClose).toHaveBeenCalledTimes(1);
  dialog.update({ dirty: true, content: 'a', unanswered: true });
  dialog.press(X);
  expect(dialog.onClose).toHaveBeenCalledTimes(1);
  send('c', false);
  dialog.press(X);
  expect(dialog.onClose).toHaveBeenCalledTimes(1);
});

it('[AC-ADMUI-DISCARD#3] buttonAsks 为 false：【取消】直接关，右上角仍先问', () => {
  const dialog = setup({ dirty: true, buttonAsks: false });
  dialog.press(X);
  expect(dialog.onClose).not.toHaveBeenCalled();
  dialog.press(CANCEL);
  expect(dialog.onClose).toHaveBeenCalledTimes(1);
});
