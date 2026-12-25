// What stands in for a list, a card or a page while it has nothing to show. No card of their own:
// the caller's card stays. A page whose own directory must render antd Result / Skeleton uses the
// same words from componentsTexts.listState.
import { Button, Empty, Result, Skeleton } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { LOADING_DELAY_MS } from '../../motion.ts';
import { componentsTexts } from '../../texts/components.ts';
import { VisuallyHidden } from '../visually-hidden/index.ts';

const t = componentsTexts.listState;

export interface ListEmptyProps {
  /** The object's Chinese name, for example 「订单」. */
  readonly name: string;
  /** Conditions are applied: says nothing matches and offers 【重置条件】 (with `onReset`). */
  readonly filtered?: boolean | undefined;
  readonly onReset?: (() => void) | undefined;
  /** The page's own sentence, instead of the shared one. */
  readonly description?: string | undefined;
}

export function ListEmpty({
  name,
  filtered = false,
  onReset,
  description,
}: ListEmptyProps): ReactElement {
  return (
    <Empty
      image={Empty.PRESENTED_IMAGE_SIMPLE}
      description={description ?? (filtered ? t.noMatch(name) : t.empty(name))}
    >
      {filtered && onReset !== undefined ? (
        <Button onClick={onReset}>{t.resetFilters}</Button>
      ) : null}
    </Empty>
  );
}

export interface ListFailedProps {
  readonly name: string;
  readonly onRetry: () => void;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
}

export function ListFailed({ name, onRetry, title, description }: ListFailedProps): ReactElement {
  return (
    <Result
      status="error"
      title={title ?? t.failed(name)}
      subTitle={description ?? t.failedDescription}
      extra={
        <Button autoInsertSpace={false} onClick={onRetry}>
          {t.retry}
        </Button>
      }
    />
  );
}

export interface ForbiddenProps {
  readonly name: string;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
}

export function Forbidden({ name, title, description }: ForbiddenProps): ReactElement {
  return (
    <Result
      status="403"
      title={title ?? t.forbidden}
      subTitle={description ?? t.forbiddenDescription(name)}
    />
  );
}

export interface FirstLoadProps {
  readonly rows?: number | undefined;
}

/** The space is reserved at once; the bars show only when loading outlasts the shared delay. */
export function FirstLoad({ rows = 4 }: FirstLoadProps): ReactElement {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div style={{ position: 'relative' }}>
      <VisuallyHidden role="status">{t.loading}</VisuallyHidden>
      <div aria-hidden style={shown ? {} : { visibility: 'hidden' }}>
        <Skeleton active title={false} paragraph={{ rows }} />
      </div>
    </div>
  );
}
