import { useLayoutEffect, useRef, type ReactElement } from 'react';
import { Button, Segmented, Sheet } from '../../../../components/base/index.ts';
import { FOCUS_RING } from '../../../../components/base/styles.ts';
import { earningsText, earningsTexts } from '../../../../texts/earnings.ts';
import { getPlatformName } from '../../../../texts/platform.ts';
import {
  MONTHS,
  noAmounts,
  formatFen,
  formatPaidCount,
  type EarningsPlatform,
  type EarningsSummary,
  type MonthKey,
} from './model.ts';
import { t } from '../../../../shared/texts.ts';
import { Value } from '../amount.tsx';
import { loadFailureDescription } from '../load-failure.ts';

export type Column = 'self' | 'share';

interface CompareProps {
  refreshError?: unknown;
  errorCount?: number;
  onRetry?: (() => void) | undefined;
  pending?: boolean;
  summary: EarningsSummary;
  platform: EarningsPlatform | null;
  column: Column | null;
  onChange: (next: Column | null) => void;
  onMonth: (month: MonthKey) => void;
}

/** A second view of the returned summary only, with the same platform and the same formatters. */
export function MonthCompare({
  summary,
  platform,
  column,
  onChange,
  onMonth,
  onRetry,
  pending = false,
  refreshError = null,
  errorCount = 0,
}: CompareProps): ReactElement {
  const table = useRef<HTMLTableElement>(null);
  const failure = useRef<HTMLDivElement>(null);
  const retryFocused = useRef(false);
  const retryUnavailable = onRetry === undefined;
  const selected = column ?? 'self';
  const figures = summary[selected];
  const missing = MONTHS.every((month) => noAmounts(figures?.[month]));
  useLayoutEffect(() => {
    if (!retryFocused.current || (column !== null && missing && !retryUnavailable)) return;
    if (column !== null) (missing ? failure : table).current?.focus();
    retryFocused.current = false;
  }, [missing, column, retryUnavailable]);
  const estimateName =
    selected === 'self'
      ? earningsText('earnings.metric.est.name_self')
      : earningsText('earnings.metric.est.name_promo');
  const rows = [
    {
      name: earningsText('earnings.metric.paid_count.name'),
      value: (month: MonthKey) => <Value text={formatPaidCount(figures?.[month]?.paid_count)} />,
    },
    {
      name: estimateName,
      estimate: true,
      value: (month: MonthKey) => <Value text={formatFen(figures?.[month]?.est_fen)} />,
    },
    {
      name: earningsText('earnings.metric.credited.name'),
      value: (month: MonthKey) => <Value text={formatFen(figures?.[month]?.credited_fen)} />,
    },
  ];
  return (
    <Sheet
      open={column !== null}
      title={earningsTexts.compare}
      closeLabel={earningsTexts.close}
      onClose={() => onChange(null)}
    >
      <div className="flex min-w-0 flex-col gap-couli-3 [&>[role=radiogroup]>button]:min-h-couli-interaction-target-minimum">
        <Segmented
          aria-label={earningsTexts.source}
          options={[
            { value: 'self', label: earningsText('earnings.section.self') },
            { value: 'share', label: earningsText('earnings.section.share') },
          ]}
          value={selected}
          onChange={(value) => {
            if (value === 'self' || value === 'share') onChange(value);
          }}
        />
        {missing ? (
          <div className="flex flex-wrap items-center justify-between gap-couli-2 py-couli-3">
            <div
              key={errorCount}
              ref={failure}
              tabIndex={-1}
              role={pending ? undefined : 'alert'}
              className={FOCUS_RING}
            >
              <p className="font-couli-semibold">{t('state.load_failed.title')}</p>
              <p className="text-couli-caption leading-couli-caption text-couli-text-secondary">
                {loadFailureDescription(refreshError)}
              </p>
            </div>
            {onRetry && (
              <div
                onFocus={() => {
                  retryFocused.current = true;
                }}
                onBlur={() => {
                  retryFocused.current = false;
                }}
              >
                <Button
                  variant="secondary"
                  loading={pending}
                  loadingLabel={t('state.loading')}
                  onClick={onRetry}
                >
                  {t('state.retry')}
                </Button>
              </div>
            )}
          </div>
        ) : (
          <table
            ref={table}
            tabIndex={-1}
            className={`w-full table-fixed text-right text-couli-footnote leading-couli-footnote tabular-nums [overflow-wrap:anywhere] ${FOCUS_RING}`}
          >
            <thead>
              <tr className="text-couli-text-secondary">
                <th scope="col" className="text-left font-couli-medium">
                  {platform === null
                    ? earningsText('earnings.platform.all')
                    : getPlatformName(platform)}
                </th>
                {MONTHS.map((month) => (
                  <th key={month} scope="col" className="py-couli-2 font-couli-medium">
                    {earningsText('earnings.period.' + month)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.name} className="border-t border-couli-border-subtle">
                  <th scope="row" className="py-couli-3 text-left font-couli-medium">
                    {row.name}
                  </th>
                  {MONTHS.map((month) => (
                    <td
                      key={month}
                      className={`ps-couli-1 font-couli-semibold ${row.estimate ? 'text-couli-rebate-text' : 'text-couli-text-primary'}`}
                    >
                      {row.value(month)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div className="flex flex-wrap gap-couli-2">
          {MONTHS.map((month) => (
            <div key={month} className="min-w-0 flex-1 basis-28">
              <Button variant="secondary" fullWidth onClick={() => onMonth(month)}>
                {earningsTexts.viewSummary(earningsText('earnings.period.' + month))}
              </Button>
            </div>
          ))}
        </div>
        <section className="flex flex-col gap-couli-2 rounded-couli-card bg-couli-background-muted p-couli-3 text-couli-footnote leading-couli-footnote text-couli-text-secondary">
          <h3 className="font-couli-semibold text-couli-text-primary">{earningsTexts.reconcile}</h3>
          <p>{earningsTexts.billing}</p>
          <p>{earningsTexts.orderPath[selected]}</p>
          <p>{earningsTexts.postingPath[selected]}</p>
          {platform !== null && <p>{earningsTexts.ledgerPlatforms}</p>}
        </section>
      </div>
    </Sheet>
  );
}
