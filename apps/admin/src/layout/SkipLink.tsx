import { Button, theme } from 'antd';
import { useState, type MouseEvent, type RefObject } from 'react';
import { VISUALLY_HIDDEN } from '../components/visually-hidden/index.ts';
import { shellTexts } from '../texts/shell.ts';

export const MAIN_ID = 'admin-main';

/** The first Tab stop: past the top bar and the menus to the content. Shown while focused. */
export function SkipLink({ target }: { readonly target: RefObject<HTMLElement | null> }) {
  const { token } = theme.useToken();
  const [focused, setFocused] = useState(false);
  const skip = (event: MouseEvent<HTMLElement>): void => {
    // Not a navigation: the address and its list conditions stay as they are.
    event.preventDefault();
    target.current?.focus();
  };
  return (
    <Button
      href={`#${MAIN_ID}`}
      onClick={skip}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      style={
        focused
          ? {
              position: 'fixed',
              top: token.marginXS,
              left: token.marginXS,
              zIndex: token.zIndexPopupBase,
            }
          : VISUALLY_HIDDEN
      }
    >
      {shellTexts.skipToContent}
    </Button>
  );
}
