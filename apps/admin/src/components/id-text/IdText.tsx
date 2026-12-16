// 后台体验 X-2: a long id (uuid) in a table cell. The cell keeps exactly one text node, the full id
// (so the cell's text is the id, for reading, searching and copying by hand); only the style shows
// its first 8 characters, the hover title shows all of it. Next to it a copy button with no text
// of its own: its name (「复制」, then 「已复制」 / 「复制失败」 for a moment) is an aria-label, so the
// cell's text stays the id. The id may open something: `to` (a router link) or `onClick`.
import { CheckOutlined, CloseOutlined, CopyOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { useEffect, useRef, useState, type MouseEvent, type ReactElement } from 'react';
import { Link, type To } from 'react-router';
import { componentsTexts } from '../../texts/components.ts';
import './id-text.css';

export interface IdTextProps {
  /** The full id: the only text shown in the cell. */
  readonly value: string;
  /** Opens this address when the id is clicked (router link). */
  readonly to?: To;
  /** Router state for `to` (for example FROM_LIST). */
  readonly state?: unknown;
  /** Called when the id is clicked (ignored with `to`). */
  readonly onClick?: () => void;
  /**
   * Shows the copy button (default true). Leave it out in a cell found by its accessible name: the
   * button's name joins the cell's name, though not its text.
   */
  readonly copyable?: boolean;
}

const t = componentsTexts.copyText;
const FEEDBACK_MS = 2000;

type CopyState = 'idle' | 'copied' | 'failed';

export function IdText({ value, to, state, onClick, copyable = true }: IdTextProps): ReactElement {
  const [copyState, setCopyState] = useState<CopyState>('idle');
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

  let shown: ReactElement;
  if (to !== undefined) {
    shown = (
      <Link className="admin-id-text__value" to={to} state={state} title={value}>
        {value}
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
        <span className="admin-id-text__value" title={value}>
          {value}
        </span>
      </Button>
    );
  } else {
    shown = (
      <span className="admin-id-text__value" title={value}>
        {value}
      </span>
    );
  }

  const label = copyState === 'copied' ? t.copied : copyState === 'failed' ? t.failed : t.copy;
  const icon =
    copyState === 'copied' ? (
      <CheckOutlined />
    ) : copyState === 'failed' ? (
      <CloseOutlined />
    ) : (
      <CopyOutlined />
    );
  return (
    <span className="admin-id-text">
      {shown}
      {copyable ? (
        <Button
          type="text"
          size="small"
          className="admin-id-text__copy"
          data-state={copyState}
          aria-label={label}
          title={label}
          icon={icon}
          onClick={copy}
        />
      ) : null}
    </span>
  );
}
