import type { ReactElement } from 'react';
import { t } from '../../../shared/texts.ts';

export const MISSING = '—';

/** A formatted amount text; a missing amount shows 「—」 and is read as 「暂时取不到」. */
export function Value({ text }: { text: string }): ReactElement {
  const at = text.indexOf(MISSING);
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <span aria-hidden="true">{MISSING}</span>
      <span className="sr-only">{t('state.value_missing.a11y')}</span>
      {text.slice(at + MISSING.length)}
    </>
  );
}
