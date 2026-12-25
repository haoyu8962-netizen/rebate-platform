// 后台体验 X-2: a long id (uuid) in a table cell. The cell keeps exactly one text node, the full id
// (so the cell's text is the id, for reading, searching and copying by hand); only the style shows
// its last 8 characters (the first ones are nearly the same for ids created close together), the
// hover title shows all of it. Next to it a copy button with no text of its own (aria-label
// 「复制」, described by the id). The id may open something: `to` (a router link) or `onClick`.
// S2-3: the result of a copy (「已复制」 / 「复制失败」) is shown as an antd message and announced by a
// polite live region; both live outside the cell (portals into the page body), so the cell's text
// stays the id. The button's name stays exactly 「复制」 (rule tests find it by that name, e.g.
// admin-orders-standard/cells.test.ts); its description (aria-describedby) is the id it copies.
import { CheckOutlined, CloseOutlined, CopyOutlined } from '@ant-design/icons';
import { Button, message, theme } from 'antd';
import { useEffect, useId, useRef, useState, type MouseEvent, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { Link, type To } from 'react-router';
import { componentsTexts } from '../../texts/components.ts';
import './id-text.css';

export interface IdTextProps {
  /** The full id: the only text shown in the cell. */
  readonly value: string;
  /** Opens this address when the id is clicked (router link). */
  readonly to?: To | undefined;
  /** Router state for `to` (for example FROM_LIST). */
  readonly state?: unknown;
  /** Called when the id is clicked (ignored with `to`). */
  readonly onClick?: (() => void) | undefined;
  /**
   * Shows the copy button (default true). Leave it out in a cell found by its accessible name: the
   * button's name joins the cell's name, though not its text.
   */
  readonly copyable?: boolean | undefined;
  /** Shows the whole id, wrapped where needed (detail pages). */
  readonly full?: boolean | undefined;
  /**
   * Also shows the copy result as a message (default true). Without it the button's icon and the
   * live region report it.
   */
  readonly notice?: boolean | undefined;
}

const t = componentsTexts.copyText;
const FEEDBACK_MS = 2000;

type CopyState = 'idle' | 'copied' | 'failed';

export function IdText({
  value,
  to,
  state,
  onClick,
  copyable = true,
  full = false,
  notice: withNotice = true,
}: IdTextProps): ReactElement {
  const { token: design } = theme.useToken();
  const mono = { fontFamily: design.fontFamilyCode, fontSize: design.fontSizeSM } as const;
  const valueClass = full
    ? 'admin-id-text__value admin-id-text__value--full'
    : 'admin-id-text__value';
  const [copyState, setCopyState] = useState<CopyState>('idle');
  const [notice, noticeHolder] = message.useMessage({ maxCount: 1 });
  const valueId = useId();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const show = (next: CopyState): void => {
    if (!mounted.current) return;
    setCopyState(next);
    if (withNotice && next === 'copied') void notice.success(t.copied);
    else if (withNotice && next === 'failed') void notice.error(t.failed);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      if (mounted.current) setCopyState('idle');
    }, FEEDBACK_MS);
  };

  // Same copy as CopyText: the full id, and a click inside a clickable row does not reach the row.
  const copy = (event: MouseEvent<HTMLElement>): void => {
    event.stopPropagation();
    let written: Promise<void>;
    try {
      written = navigator.clipboard.writeText(value);
    } catch {
      show('failed');
      return;
    }
    written.then(
      () => show('copied'),
      () => show('failed'),
    );
  };

  const text = <span className="admin-id-text__text">{value}</span>;
  let shown: ReactElement;
  if (to !== undefined) {
    shown = (
      <Link id={valueId} className={valueClass} style={mono} to={to} state={state} title={value}>
        {text}
      </Link>
    );
  } else if (onClick !== undefined) {
    shown = (
      <Button
        type="link"
        size="small"
        className="admin-id-text__link"
        onClick={(event) => {
          event.stopPropagation();
          onClick();
        }}
      >
        <span id={valueId} className={valueClass} style={mono} title={value}>
          {text}
        </span>
      </Button>
    );
  } else {
    shown = (
      <span id={valueId} className={valueClass} style={mono} title={value}>
        {text}
      </span>
    );
  }

  const icon =
    copyState === 'copied' ? (
      <CheckOutlined />
    ) : copyState === 'failed' ? (
      <CloseOutlined />
    ) : (
      <CopyOutlined />
    );
  const announced = copyState === 'copied' ? t.copied : copyState === 'failed' ? t.failed : '';
  return (
    <span className="admin-id-text">
      {shown}
      {copyable ? (
        <>
          <Button
            type="text"
            size="small"
            className="admin-id-text__copy"
            data-state={copyState}
            aria-label={t.copy}
            aria-describedby={valueId}
            title={t.copy}
            icon={icon}
            onClick={copy}
          />
          {noticeHolder}
          {typeof document === 'undefined'
            ? null
            : createPortal(
                <span className="admin-id-text__live" aria-live="polite">
                  {announced}
                </span>,
                document.body,
              )}
        </>
      ) : null}
    </span>
  );
}
