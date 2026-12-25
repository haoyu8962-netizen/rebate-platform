import { useLayoutEffect, useRef, type ReactElement } from 'react';
import { Button } from '../../../components/base/index.ts';
import { t } from '../../../shared/texts.ts';

export function AmountFailure({
  onRetry,
  pending = false,
}: {
  onRetry: (() => void) | undefined;
  pending?: boolean;
}): ReactElement {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = root.current;
    return () => {
      if (node?.contains(document.activeElement)) node.parentElement?.querySelector('h2')?.focus();
    };
  }, []);
  return (
    <div ref={root} className="flex flex-wrap items-center justify-between gap-couli-2 py-couli-3">
      <div role="alert">
        <p className="font-couli-semibold">{t('state.load_failed.title')}</p>
        <p className="text-couli-caption leading-couli-caption text-couli-text-secondary">
          {t('state.load_failed.desc')}
        </p>
      </div>
      {onRetry && (
        <Button
          variant="secondary"
          loading={pending}
          loadingLabel={t('state.loading')}
          onClick={onRetry}
        >
          {t('state.retry')}
        </Button>
      )}
    </div>
  );
}
