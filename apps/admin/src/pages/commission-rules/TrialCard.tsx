// 试算报告：近 7 天的样本订单按草稿和按现行版本各算一遍。报告过期、样本变了或不属于这份草稿时，数字留着但标
// 「已失效」，不能再用来发布。试算不改变任何数据，没有回应时可以直接再来一次。
import {
  Alert,
  Button,
  Card,
  Empty,
  Flex,
  Table,
  Typography,
  theme,
  type TableColumnsType,
} from 'antd';
import type { ReactElement, Ref } from 'react';
import { HelpTip } from '../../components/help-tip/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { formatYuanAdmin } from '@couli/money';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import type { Trial } from './answers.ts';
import { isContentInvalid } from './draft.ts';
import { differenceFen, reportRows, summaryOf, type AmountKey, type ReportRow } from './compare.ts';
import {
  beijingMinute,
  beijingSecond,
  errorText,
  percentOf,
  platformLabel,
  retryAfterOf,
  trace6Of,
  versionLabel,
  type Version,
} from './model.ts';
import { trialUnanswered, type TrialLapse } from './outcome.ts';
import { Facts, RulesLoading, type Fact } from './Parts.tsx';
import { TimeLeft } from './TimeLeft.tsx';
import { TableHeading } from './VersionRatios.tsx';
import { useCooldown } from './useCooldown.ts';

const t = commissionRulesTexts.trial;

/** `baseChanged`: said by the page, not by an answer about the report. */
export type CardLapse = TrialLapse | 'baseChanged';

export interface TrialRecord {
  readonly trial: Trial;
  /** When the answer came, by the page's clock. */
  readonly generatedAt: number;
  /**
   * The published versions as read after the report came: they name what 「现行」 is. Undefined
   * until then, or when they cannot be read: 「现行」 stays without a number.
   */
  readonly publishedAfter: readonly Version[] | undefined;
}
export interface TrialState {
  readonly running: boolean;
  /** The last report; one that lapsed is kept to read. */
  readonly record: TrialRecord | undefined;
  /** Why the server no longer takes the report. */
  readonly lapse: TrialLapse | undefined;
  /** Why the last run gave no report. */
  readonly failure: { readonly cause: unknown } | undefined;
}
export const NO_TRIAL: TrialState = {
  running: false,
  record: undefined,
  lapse: undefined,
  failure: undefined,
};

export interface TrialCardProps {
  /** 「v4」. */
  readonly draftText: string;
  /** When the saved draft takes effect; undefined while there is none. */
  readonly effective: string | undefined;
  readonly state: TrialState;
  /** Why the report cannot be published with, the local clock's word included. */
  readonly lapse: CardLapse | undefined;
  /** The version in effect when the trial ran: what 「现行」 is. Undefined: none, or not known. */
  readonly current: Version | undefined;
  /** Why no trial can be run now; undefined: it can. */
  readonly blocked: string | undefined;
  readonly disabled: boolean;
  readonly primary: boolean;
  readonly clock: MarkerClock;
  readonly titleRef: Ref<HTMLSpanElement>;
  readonly onRun: () => void;
}

const MINUTE_MS = 60_000;

function trialFailureText(cause: unknown): string {
  if (trialUnanswered(cause)) return t.unanswered;
  if (isContentInvalid(cause)) return t.invalidDraft;
  if (retryAfterOf(cause) !== undefined) return errorText(cause);
  const trace6 = trace6Of(cause);
  return trace6 === undefined ? t.failed : t.failedTraced(trace6);
}

/** What the draft changes for users and platform, or the draft's alone without the other side. */
export function impactText(trial: Trial): string {
  const { draft, current } = summaryOf(trial);
  return current === undefined
    ? t.impactNoCurrent(formatYuanAdmin(draft.users), formatYuanAdmin(draft.platform))
    : t.impact(
        formatYuanAdmin(current.users),
        formatYuanAdmin(draft.users),
        formatYuanAdmin(current.platform),
        formatYuanAdmin(draft.platform),
      );
}

/** How long the report counts. Both times are the server's: this computer's clock may be off. */
export const minutesOf = ({ trial }: TrialRecord): number =>
  Math.round((Date.parse(trial.expires_at) - Date.parse(trial.sample_to)) / MINUTE_MS);

function Amount({
  row,
  field,
}: {
  readonly row: ReportRow;
  readonly field: AmountKey;
}): ReactElement {
  const { token } = theme.useToken();
  const small = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const draft = row.draft[field];
  const current = row.current?.[field];
  const difference = current === undefined ? undefined : differenceFen(draft, current);
  return (
    <Flex vertical>
      <Typography.Text strong={difference !== undefined && difference !== 0n}>
        <MoneyText fen={draft} />
      </Typography.Text>
      {current === undefined ? (
        <span style={small}>
          {row.platform === undefined ? t.currentPartial : t.currentMissing}
        </span>
      ) : (
        <>
          <span style={small}>{t.current(formatYuanAdmin(current))}</span>
          <span style={small}>
            {difference === undefined || difference === 0n
              ? t.noChange
              : t.difference(formatYuanAdmin(difference, { signed: true }))}
          </span>
        </>
      )}
    </Flex>
  );
}

const AMOUNTS: readonly AmountKey[] = [
  'commission',
  'reserve',
  'own',
  'direct',
  'indirect',
  'retain',
];

function ReportTable({ trial }: { readonly trial: Trial }): ReactElement {
  const { token } = theme.useToken();
  const amount = (field: AmountKey): TableColumnsType<ReportRow>[number] => ({
    key: field,
    title: t.columns[field],
    align: 'right',
    width: 124,
    onCell: () => ({ style: { whiteSpace: 'nowrap', verticalAlign: 'top' } }),
    render: (_, row) => <Amount row={row} field={field} />,
  });
  const columns: TableColumnsType<ReportRow> = [
    {
      key: 'platform',
      title: t.columns.platform,
      width: 84,
      rowScope: 'row',
      onCell: () => ({ style: { verticalAlign: 'top' } }),
      render: (_, row) => (row.platform === undefined ? t.total : platformLabel(row.platform)),
    },
    amount('commission'),
    {
      key: 'reserveBp',
      title: t.columns.reserveBp,
      align: 'right',
      width: 96,
      onCell: () => ({ style: { whiteSpace: 'nowrap', verticalAlign: 'top' } }),
      render: (_, row) =>
        row.draftReserveBp === undefined ? (
          commissionRulesTexts.dash
        ) : (
          <Flex vertical>
            <span>{percentOf(row.draftReserveBp)}</span>
            <span style={{ fontSize: token.fontSizeSM, color: token.colorTextSecondary }}>
              {row.currentReserveBp === undefined
                ? t.currentMissing
                : t.current(percentOf(row.currentReserveBp))}
            </span>
          </Flex>
        ),
    },
    ...AMOUNTS.filter((field) => field !== 'commission').map(amount),
  ];
  return (
    <div style={{ overflowX: 'auto' }}>
      <Table<ReportRow>
        size="middle"
        tableLayout="fixed"
        style={{ minWidth: 924 }}
        rowKey={(row) => row.platform ?? 'total'}
        aria-label={t.title}
        columns={columns}
        dataSource={[...reportRows(trial)]}
        pagination={false}
      />
    </div>
  );
}

function Report({
  record,
  effective,
  current,
}: {
  readonly record: TrialRecord;
  readonly effective: string | undefined;
  readonly current: Version | undefined;
}): ReactElement {
  const { trial, generatedAt } = record;
  const facts: readonly Fact[] = [
    { key: 'count', label: t.fields.count, value: t.count(trial.sample_count) },
    {
      key: 'generatedAt',
      label: t.fields.generatedAt,
      value: beijingSecond(new Date(generatedAt).toISOString()),
    },
    {
      key: 'sampled',
      label: t.fields.window,
      value: t.window(beijingMinute(trial.sample_from), beijingMinute(trial.sample_to)),
    },
    {
      key: 'minutes',
      label: t.fields.minutes,
      value: t.minutes(minutesOf(record)),
    },
    ...(effective === undefined
      ? []
      : [{ key: 'effectiveFrom', label: t.fields.effectiveFrom, value: effective }]),
  ];
  const against = current === undefined ? t.currentNone : t.currentVersion(versionLabel(current));
  return (
    <>
      <Facts items={facts} />
      {trial.sample_count === 0 ? (
        <Alert type="warning" showIcon message={t.zero} />
      ) : (
        <Typography.Text>{impactText(trial)}</Typography.Text>
      )}
      <TableHeading title={t.against(against)} help={t.tableHint(against)} />
      <ReportTable trial={trial} />
    </>
  );
}

export function TrialCard({
  draftText,
  effective,
  state,
  lapse,
  current,
  blocked,
  disabled,
  primary,
  clock,
  titleRef,
  onRun,
}: TrialCardProps): ReactElement {
  const { running, record, failure } = state;
  const cooling = useCooldown(failure?.cause);
  let body: ReactElement;
  if (running) body = <RulesLoading rows={4} />;
  else if (record !== undefined)
    body = (
      <>
        {lapse === undefined ? null : (
          <Alert type="warning" showIcon role="status" message={t.lapses[lapse]} />
        )}
        <Report record={record} effective={effective} current={current} />
      </>
    );
  else body = <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={blocked ?? t.none} />;
  return (
    <Card
      title={
        <Flex align="center" gap={8}>
          <span ref={titleRef} tabIndex={-1}>
            {record === undefined || current === undefined
              ? t.title
              : t.titleOf(draftText, versionLabel(current))}
          </span>
          <HelpTip label={t.title} text={t.windowHint} />
          {record === undefined || running ? null : lapse === undefined ? (
            <>
              <StatusTag value="valid" mapping={{ valid: { label: t.valid, color: 'success' } }} />
              <Typography.Text type="secondary" style={{ whiteSpace: 'pre' }}>
                {t.validLeft}
                <TimeLeft expiresAt={record.trial.expires_at} clock={clock} />
              </Typography.Text>
            </>
          ) : (
            <StatusTag value="lapsed" mapping={{ lapsed: { label: t.lapsed, color: 'warning' } }} />
          )}
        </Flex>
      }
      extra={
        <Button
          size="small"
          type={primary ? 'primary' : 'default'}
          loading={running}
          disabled={disabled || cooling || running || blocked !== undefined}
          {...(blocked === undefined ? {} : { title: blocked, 'aria-description': blocked })}
          onClick={onRun}
        >
          {running ? t.running : record === undefined && failure === undefined ? t.run : t.rerun}
        </Button>
      }
    >
      <Flex vertical gap={16}>
        {failure === undefined || running ? null : (
          <Alert type="error" showIcon message={trialFailureText(failure.cause)} />
        )}
        {body}
      </Flex>
    </Card>
  );
}
