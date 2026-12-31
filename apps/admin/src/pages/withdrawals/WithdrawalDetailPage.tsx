// 提现单详情（资源 withdrawals/{id}；规格 admin-withdrawal-detail.md，F1-08a 第一段只读）：
// GET /admin/v1/withdrawals/{withdrawal_id}（CT-24y getAdminWithdrawal）——按审核顺序排列：审核要点
// （金额、收款人、生效的提现冻结）、风险标签快照、自动到账判定、打款（批次、批次明细、转账尝试）、
// 处理记录（单据上的各时间点，新的在上）、其他信息；为空的可选字段不显示。收款账号只显示契约给的脱敏值。
// 持 withdraw.review 或 fund.view 可看；20001 显示未找到，10403 显示无权限。标题行的【审核通过】
// 【驳回】见 ReviewActions.tsx（F1-08ah，持 withdraw.review 且状态可审时显示），写后重新拉详情。
// 结果未知转人工的单（PAYING + needs_manual）的【立即查询】【人工处置】见 UnknownPayoutActions.tsx
// （F1-08aj，持 payout.execute 时显示），写后同样重新拉详情。
// 已通过待执行（APPROVED）单的【执行打款】【手动成功】见 DetailPayoutActions.tsx（F1-08am，一张单即
// 一张单的批次；持 payout.execute / payout.manual_entry 时显示），写后同样重新拉详情；页面时钟由 props
// 注入（clock，缺省为系统时钟），只用于手动成功的实付时间校验。【撤销微信转账】先不出现（D10-2017），
// 【重新计算】不做。
// TODO(规划/11 §7): 手机号 / 收款账号的【查看】全量 — blocked on 契约未出
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Card,
  Descriptions,
  Flex,
  Result,
  Table,
  Tag,
  Timeline,
  Typography,
  theme,
  type DescriptionsProps,
  type TableColumnsType,
} from 'antd';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { tablePreset } from '../../components/table-preset/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import {
  CONSOLE_CLOCK,
  UnknownMarkerBanner,
  useMarkerAccount,
} from '../../components/unknown-marker/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { withdrawalsTexts } from '../../texts/withdrawals.ts';
import {
  FOUR_COLUMNS,
  WITHDRAWAL_STATUS,
  beijingTime,
  canOpenUser,
  canRead,
  channelLabel,
  codeOf,
  conditionLabel,
  holdKindLabel,
  holdReasonLabel,
  itemUrl,
  marksOf,
  money,
  nameOr,
  oldestFirst,
  percentOf,
  rejectReasonLabel,
  reviewModeLabel,
  riskValue,
  userTarget,
  type WithdrawalDetail,
} from './model.ts';
import { DetailPayoutActions } from './DetailPayoutActions.tsx';
import { MARKER_PAGE, type ManualPaidClock } from './ManualPaid.tsx';
import { MarkTag, RiskTag, WaitingTag } from './parts.tsx';
import { ReviewActions } from './ReviewActions.tsx';
import { UnknownPayoutActions } from './UnknownPayoutActions.tsx';

const t = withdrawalsTexts.detail;
const dash = withdrawalsTexts.dash;

type Attempt = WithdrawalDetail['payout_attempts'][number];
type BatchItem = WithdrawalDetail['batch_items'][number];
type Hold = WithdrawalDetail['holds'][number];
type RiskFlag = WithdrawalDetail['risk_flags'][number];
type Items = NonNullable<DescriptionsProps['items']>;

/** No clock injected: the console's default clock (the same source as 调账与核销, F1-08at). */
const SYSTEM_CLOCK: ManualPaidClock = CONSOLE_CLOCK;

type DetailState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: WithdrawalDetail }
  | { readonly status: 'missing' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'failed' };

export interface WithdrawalDetailPageProps {
  readonly access: AccessControl;
  readonly withdrawalId: string;
  /** Injected clock (AGENTS.md §4 rule 5), epoch ms; the paid-time check of 【手动成功】. */
  readonly clock?: ManualPaidClock | undefined;
}

export function WithdrawalDetailPage({
  access,
  withdrawalId,
  clock = SYSTEM_CLOCK,
}: WithdrawalDetailPageProps): ReactElement {
  if (!canRead(access))
    return (
      <Card>
        <Forbidden name={withdrawalsTexts.object} />
      </Card>
    );
  return <DetailContent access={access} withdrawalId={withdrawalId} clock={clock} />;
}

function DetailContent({
  access,
  withdrawalId,
  clock,
}: {
  readonly access: AccessControl;
  readonly withdrawalId: string;
  readonly clock: ManualPaidClock;
}): ReactElement {
  const getProvider = useDataProvider();
  // 【返回提现审核】: back to the very list entry that opened it (X-1), else to /withdrawals.
  const back = useBackToList('/withdrawals');
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<DetailState>({ status: 'loading' });
  // F1-08at: 【手动成功】 / 【执行打款】 here keep the marker of 提现审核; its prompt shows here too.
  const account = useMarkerAccount();

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<WithdrawalDetail>({ url: itemUrl(withdrawalId), method: 'get' }).then(
      (response) => {
        if (current) setState({ status: 'ready', data: response.data });
      },
      (cause: unknown) => {
        if (!current) return;
        const code = codeOf(cause);
        setState({
          status: code === 20001 ? 'missing' : code === 10403 ? 'forbidden' : 'failed',
        });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, withdrawalId, attempt]);

  const retry = () => {
    setState({ status: 'loading' });
    setAttempt((value) => value + 1);
  };
  /** Read again after a review write, keeping the current content until the answer arrives. */
  const reload = () => setAttempt((value) => value + 1);

  let body: ReactElement;
  if (state.status === 'ready') body = <DetailBody item={state.data} access={access} />;
  else
    body = (
      <Card>
        {state.status === 'loading' ? <FirstLoad rows={8} /> : null}
        {state.status === 'missing' ? <Result status="404" title={t.missing} /> : null}
        {state.status === 'forbidden' ? <Forbidden name={withdrawalsTexts.object} /> : null}
        {state.status === 'failed' ? (
          <ListFailed name={withdrawalsTexts.object} onRetry={retry} />
        ) : null}
      </Card>
    );

  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={state.status === 'ready' ? state.data.out_biz_no : t.crumb}
        back={{ label: t.back, onClick: back }}
        tags={
          state.status === 'ready' ? (
            <Flex gap={4} wrap>
              <StatusTag value={state.data.status} mapping={WITHDRAWAL_STATUS} />
              <WaitingTag row={state.data} />
              {marksOf(state.data).map((mark) => (
                <MarkTag key={mark.text} mark={mark} />
              ))}
            </Flex>
          ) : null
        }
        extra={
          state.status === 'ready' ? (
            <Flex gap={8} wrap>
              <UnknownPayoutActions item={state.data} access={access} onChanged={reload} />
              <DetailPayoutActions
                item={state.data}
                access={access}
                clock={clock}
                onChanged={reload}
              />
              <ReviewActions item={state.data} access={access} onChanged={reload} />
            </Flex>
          ) : null
        }
      />
      <UnknownMarkerBanner scope={{ page: MARKER_PAGE, account }} />
      {body}
    </Flex>
  );
}

/** One field of a Descriptions, or none when there is nothing to show. */
const field = (key: string, label: string, children: ReactNode, span?: 'filled'): Items =>
  children === null || children === ''
    ? []
    : [{ key, label, children, ...(span === undefined ? {} : { span }) }];

const timeField = (key: string, label: string, at: string | null): Items =>
  field(key, label, at === null ? null : beijingTime(at));

/** A small table inside a card of the detail. */
function DetailTable<Row extends object>(props: {
  readonly rows: readonly Row[];
  readonly columns: TableColumnsType<Row>;
  readonly rowKey: (row: Row) => string;
  readonly name: string;
}): ReactElement {
  return (
    <Table<Row>
      {...tablePreset({ minWidth: 640, pagination: false })}
      rowKey={props.rowKey}
      columns={props.columns}
      dataSource={props.rows as Row[]}
      locale={{ emptyText: <ListEmpty name={props.name} /> }}
    />
  );
}

function DetailBody({
  item,
  access,
}: {
  readonly item: WithdrawalDetail;
  readonly access: AccessControl;
}): ReactElement {
  const { token } = theme.useToken();
  const code = { fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' } as const;
  const secondary = { fontSize: token.fontSizeSM, color: token.colorTextSecondary } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  const codeText = (value: string | null): ReactNode =>
    value === null ? null : <span style={code}>{value}</span>;
  const idText = (value: string | null): ReactNode =>
    value === null ? null : <IdText value={value} />;
  /** A name with its code beside it (X-3 / BR-TEXT-18); a code without a name stands alone. */
  const named = (name: string, value: string): ReactNode =>
    name === value ? (
      <span style={code}>{value}</span>
    ) : (
      <span>
        {name} <span style={{ ...secondary, ...code }}>{value}</span>
      </span>
    );
  const decision = item.auto_decision;
  const reject = item.reject_reason_code;

  const points: Items = [
    ...field('amount', t.amount, <span style={amount}>{money(item.amount_fen)}</span>),
    ...field('fee', t.fee, <span style={amount}>{money(item.fee_fen)}</span>),
    ...field('tax', t.tax, <span style={amount}>{money(item.tax_fen)}</span>),
    ...field(
      'net',
      t.net,
      <Typography.Text strong style={amount}>
        {money(item.net_fen)}
      </Typography.Text>,
    ),
    ...field(
      'user',
      t.user,
      canOpenUser(access) ? (
        <IdText value={item.user.user_id} to={userTarget(item.user.user_id)} />
      ) : (
        <IdText value={item.user.user_id} />
      ),
    ),
    ...field('phone', t.phone, item.user.phone_masked),
    ...field('method', t.payoutMethod, channelLabel(item.payout_method)),
    ...field('account', t.maskedAccount, item.payee.masked_account),
    ...field('name', t.maskedName, item.payee.masked_name),
    ...field('bank', t.bankName, item.payee.bank_name),
    ...timeField('created', t.createdAt, item.created_at),
    ...field(
      'mode',
      t.reviewMode,
      item.review_mode === null ? null : reviewModeLabel(item.review_mode),
    ),
    ...(item.review_mode === 'manual'
      ? timeField('deadline', t.reviewDeadline, item.review_deadline)
      : []),
    ...field(
      'reject',
      t.rejectReason,
      reject === null ? null : named(rejectReasonLabel(reject), reject),
    ),
    ...field('note', t.rejectNote, item.reject_note, 'filled'),
  ];

  const holdColumns: TableColumnsType<Hold> = [
    {
      key: 'reason',
      title: t.holdReason,
      render: (_, row) => named(holdKindLabel(row.reason), row.reason),
    },
    {
      key: 'source',
      title: t.holdSource,
      render: (_, row) => codeText(row.source_ref) ?? dash,
    },
    {
      key: 'created',
      title: t.holdCreatedAt,
      width: 180,
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'until',
      title: t.holdUntil,
      width: 180,
      render: (_, row) =>
        row.hold_until === null ? t.holdUntilReleased : beijingTime(row.hold_until),
    },
  ];

  const riskColumns: TableColumnsType<RiskFlag> = [
    { key: 'label', title: t.riskLabel, render: (_, row) => <RiskTag code={row.code} /> },
    { key: 'value', title: t.riskActual, render: (_, row) => riskValue(row) },
    {
      key: 'threshold',
      title: t.riskThreshold,
      width: 160,
      render: (_, row) => percentOf(row.threshold),
    },
  ];

  const warn = decision?.warn_values ?? null;
  const decisionItems: Items =
    decision === null
      ? []
      : [
          ...field('result', t.decisionResult, reviewModeLabel(decision.result)),
          ...timeField('decided', t.decidedAt, decision.decided_at),
          ...field(
            'version',
            t.ruleVersion,
            decision.rule_version === null ? null : String(decision.rule_version),
          ),
          ...field(
            'blocked',
            t.executeBlocked,
            decision.execute_blocked === null
              ? null
              : nameOr(withdrawalsTexts.executeBlockedNames, decision.execute_blocked),
          ),
          ...(warn === null
            ? []
            : [
                ...field(
                  'warnHigh',
                  t.warnHighCommission,
                  percentOf(warn.high_commission_order_ratio_bp),
                ),
                ...field('warnInvalid', t.warnInvalid, percentOf(warn.invalid_ratio_bp)),
                ...field(
                  'warnReceived',
                  t.warnWithdrawReceived,
                  percentOf(warn.withdraw_received_ratio_bp),
                ),
              ]),
          ...field(
            'conditions',
            t.failedConditions,
            decision.failed_conditions.length === 0 ? (
              t.noFailedConditions
            ) : (
              <Flex wrap gap={4}>
                {decision.failed_conditions.map((condition) => (
                  <Tag
                    bordered={false}
                    key={condition}
                    color="warning"
                    style={{ marginInlineEnd: 0 }}
                  >
                    {conditionLabel(condition)}
                  </Tag>
                ))}
              </Flex>
            ),
            'filled',
          ),
        ];

  const payout: Items = [
    ...field(
      'channelState',
      t.channelState,
      item.channel_state === null
        ? null
        : nameOr(withdrawalsTexts.channelStates, item.channel_state),
    ),
    ...timeField('confirmDeadline', t.confirmDeadline, item.confirm_deadline),
    ...(item.batch === null
      ? []
      : [
          ...field('batch', t.batchId, idText(item.batch.batch_id)),
          ...field('batchKind', t.batchKind, nameOr(withdrawalsTexts.batchKinds, item.batch.kind)),
          ...timeField('batchCreated', t.batchCreatedAt, item.batch.created_at),
        ]),
    ...field('serial', t.channelOrderId, codeText(item.channel_order_id)),
    ...field('fail', t.failCode, codeText(item.fail_code)),
    ...field(
      'resolution',
      t.manualResolution,
      item.manual_resolution === null
        ? null
        : item.manual_resolution === 'paid'
          ? t.resolvedPaid
          : t.resolvedFailed,
    ),
    ...field('entryBy', t.manualEntryBy, idText(item.manual_entry_by)),
    ...field('confirmBy', t.manualConfirmBy, idText(item.manual_confirm_by)),
  ];

  const itemColumns: TableColumnsType<BatchItem> = [
    {
      key: 'batch',
      title: t.itemBatch,
      width: 140,
      render: (_, row) => <IdText value={row.batch_id} />,
    },
    {
      key: 'result',
      title: t.itemResult,
      width: 120,
      render: (_, row) => nameOr(withdrawalsTexts.itemResults, row.result),
    },
    {
      key: 'reason',
      title: t.itemReason,
      render: (_, row) =>
        row.reason === null
          ? dash
          : named(nameOr(withdrawalsTexts.executeBlockedNames, row.reason), row.reason),
    },
    {
      key: 'moved',
      title: t.itemMovedTo,
      width: 140,
      render: (_, row) => idText(row.moved_to_batch_id) ?? dash,
    },
    { key: 'at', title: t.itemAt, width: 180, render: (_, row) => beijingTime(row.at) },
  ];

  const attemptColumns: TableColumnsType<Attempt> = [
    {
      key: 'kind',
      title: t.attemptKind,
      width: 140,
      render: (_, row) => nameOr(withdrawalsTexts.attemptKinds, row.kind),
    },
    {
      key: 'result',
      title: t.attemptResult,
      width: 220,
      render: (_, row) => nameOr(withdrawalsTexts.attemptResults, row.result),
    },
    { key: 'code', title: t.attemptCode, render: (_, row) => codeText(row.resp_code) ?? dash },
    {
      key: 'sub',
      title: t.attemptSubCode,
      render: (_, row) => codeText(row.resp_sub_code) ?? dash,
    },
    { key: 'at', title: t.attemptAt, width: 180, render: (_, row) => beijingTime(row.at) },
  ];

  const actor = (label: string, value: string | null): ReactNode =>
    value === null ? null : (
      <span>
        {withdrawalsTexts.colon(label)}
        <IdText value={value} />
      </span>
    );
  const steps: readonly { label: string; at: string | null; by?: ReactNode }[] = [
    { label: t.historyCreated, at: item.created_at },
    { label: t.historyRisk, at: item.risk_flags_at },
    { label: t.historyDecided, at: decision?.decided_at ?? null },
    {
      label: item.status === 'REJECTED' ? t.historyRejected : t.historyReviewed,
      at: item.reviewed_at,
      by: actor(t.reviewer, item.reviewer_id),
    },
    { label: t.historyExecuted, at: item.executed_at, by: actor(t.executor, item.executor_id) },
    {
      label: t.historyHold,
      at: item.hold_at,
      by: item.hold_reason === null ? null : holdReasonLabel(item.hold_reason),
    },
    { label: t.historyPaid, at: item.paid_at },
  ];
  // The latest on top; steps of the same moment keep the order of the process.
  const history = steps
    .flatMap((step) => (step.at === null ? [] : [{ ...step, at: step.at }]))
    .reverse()
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

  const others: Items = [
    ...field('id', t.withdrawalId, <IdText value={item.withdrawal_id} full />),
    // Shown here only when there is no step to put them on.
    ...(item.reviewed_at === null ? field('reviewer', t.reviewer, idText(item.reviewer_id)) : []),
    ...(item.executed_at === null ? field('executor', t.executor, idText(item.executor_id)) : []),
    ...timeField('updated', t.updatedAt, item.updated_at),
  ];

  return (
    <Flex vertical gap={16}>
      <Card title={t.points}>
        <Flex vertical gap={16}>
          <Descriptions size="small" column={FOUR_COLUMNS} items={points} />
          {item.holds.length === 0 ? (
            <Typography.Text type="secondary">{t.holdsNone}</Typography.Text>
          ) : (
            <>
              <Alert
                type="warning"
                showIcon
                role="note"
                message={t.holdsActive(item.holds.length)}
              />
              <DetailTable
                rows={item.holds}
                columns={holdColumns}
                rowKey={(row) => row.hold_id}
                name={t.holds}
              />
            </>
          )}
        </Flex>
      </Card>
      <Card
        title={t.risk}
        extra={
          item.risk_flags_at === null ? null : (
            <span style={secondary}>{t.riskAt(beijingTime(item.risk_flags_at))}</span>
          )
        }
      >
        {item.risk_flags.length === 0 ? (
          <Typography.Text type="secondary">{t.riskNone}</Typography.Text>
        ) : (
          <DetailTable
            rows={item.risk_flags}
            columns={riskColumns}
            rowKey={(row) => row.code}
            name={t.risk}
          />
        )}
      </Card>
      <Card title={t.decision}>
        {decision === null ? (
          <Typography.Text type="secondary">{t.decisionNone}</Typography.Text>
        ) : (
          <Descriptions size="small" column={FOUR_COLUMNS} items={decisionItems} />
        )}
      </Card>
      <Card title={t.payout}>
        <Flex vertical gap={16}>
          {payout.length === 0 ? (
            <Typography.Text type="secondary">{t.batchNone}</Typography.Text>
          ) : (
            <Descriptions size="small" column={FOUR_COLUMNS} items={payout} />
          )}
          {item.batch_items.length === 0 ? null : (
            <Flex vertical gap={8}>
              <Typography.Text strong>{t.batchItems}</Typography.Text>
              <DetailTable
                rows={item.batch_items}
                columns={itemColumns}
                rowKey={(row) => `${row.batch_id}:${row.at}:${row.result}`}
                name={t.batchItems}
              />
            </Flex>
          )}
          {item.payout_attempts.length === 0 ? null : (
            <Flex vertical gap={8}>
              <Typography.Text strong>{t.attempts}</Typography.Text>
              <DetailTable
                rows={oldestFirst(item.payout_attempts)}
                columns={attemptColumns}
                rowKey={(row) => row.attempt_id}
                name={t.attempts}
              />
            </Flex>
          )}
        </Flex>
      </Card>
      <Card title={t.history}>
        <Timeline
          // The last step keeps room for a next one; the card already has its padding.
          style={{ marginBottom: -token.marginLG }}
          items={history.map((step) => ({
            key: step.label,
            children: (
              <Flex vertical gap={2}>
                <Flex gap={12} wrap align="baseline">
                  <span>{step.label}</span>
                  <span style={{ ...secondary, ...amount }}>{beijingTime(step.at)}</span>
                </Flex>
                {step.by === undefined || step.by === null ? null : (
                  <span style={secondary}>{step.by}</span>
                )}
              </Flex>
            ),
          }))}
        />
      </Card>
      <Card title={t.others}>
        <Descriptions size="small" column={{ ...FOUR_COLUMNS, xl: 2, xxl: 2 }} items={others} />
      </Card>
    </Flex>
  );
}
