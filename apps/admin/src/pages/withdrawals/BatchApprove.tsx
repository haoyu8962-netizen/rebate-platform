// 提现审核列表的【批量通过】（规格 admin-withdrawals.md §2「批量通过确认」、§4；契约 CT-24y
// adminBatchApproveWithdrawals，BR-WDR-10、BR-WDR-05、BR-ID-34 动态码档）。勾选了待审核单时出现在勾选栏里。
// 流程：确认框（按列表顺序逐单列本次处理）→ batch-approve（body 只有 withdrawal_ids，带 Idempotency-Key；
// sudo 档同一登录会话 180 分钟内不重问，服务端回 10003 时才要动态码）→ 确认框里逐单显示结果，清空已选并
// 重新拉列表。余额为负等阻断只由服务端判，全部受阻时也只提醒、不禁用提交。
// 幂等键：10003 重新验证与结果未定的失败后不改勾选重提沿用原键；一批完成后或勾选改变后换新键。
// 失败提示写在确认框里，保留确认框与勾选，不自动重发。关闭后焦点回【批量通过】。
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Flex, Modal, Table, Typography, theme, type TableColumnsType } from 'antd';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  useRevealNotices,
} from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { StepUpModal, type StepUpResult } from '../../components/step-up/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { withdrawalsTexts } from '../../texts/withdrawals.ts';
import {
  APPROVE_URL,
  STEP_UP_URL,
  fieldsOf,
  isSettledRejection,
  settlesEarlier,
  money,
  netTotal,
  newRequestKey,
  type WithdrawalRow,
} from './model.ts';
import { WriteNotice, type WriteFailure } from './parts.tsx';

const t = withdrawalsTexts.batchApprove;
const review = withdrawalsTexts.review;
const STEP_UP_REFUSED = 10003;

type ApprovePayload = Schema<'AdminWithdrawalBatchApproveRequest'>;
type ApproveResult = Schema<'AdminWithdrawalBatchApprove'>;
type ResultItem = Schema<'AdminWithdrawalBatchApproveItem'>;
type Phase = 'preview' | 'verify' | 'sending' | 'done';

export interface BatchApproveProps {
  /** The selected PENDING_REVIEW rows, in list order, without duplicates. */
  readonly rows: readonly WithdrawalRow[];
  /** The entry is the selection bar's primary button. */
  readonly primary: boolean;
  /** A batch has an answer: clear the selection and read the list again. */
  readonly onFinished: () => void;
  /** Whether a step-up or the write is in progress (the list locks its checkboxes). */
  readonly onBusyChange: (busy: boolean) => void;
}

/** The text of one item's answer (skips by their contract reason, never shown as approved). */
function outcomeText(item: ResultItem | undefined): string {
  if (item === undefined) return t.noResult;
  if (item.result === 'approved') return t.approved;
  const reason = item.reason ?? null;
  if (reason === null) return t.noResult;
  return review.skipped[reason] ?? review.skippedOther(reason);
}

/** The notice of a refused batch (the dialog stays open, nothing is sent again). */
function failureNotice(cause: unknown): string {
  if (!(cause instanceof AdminApiError)) return review.failed;
  if (cause.kind === 'network') return review.network;
  if (cause.code === 10403) return review.forbidden;
  if (cause.code === 20001)
    return fieldsOf(cause).includes('withdrawal_ids') ? review.idsInvalid : review.invalid;
  return review.failed;
}

export function BatchApprove({
  rows,
  primary,
  onFinished,
  onBusyChange,
}: BatchApproveProps): ReactElement {
  const getProvider = useDataProvider();
  const { token } = theme.useToken();
  const [failure, setFailure] = useState<WriteFailure>();
  const [snapshot, setSnapshot] = useState<readonly WithdrawalRow[]>();
  const [phase, setPhaseValue] = useState<Phase>('preview');
  const [again, setAgain] = useState(false);
  const [results, setResults] = useState<ReadonlyMap<string, ResultItem>>();
  const phaseRef = useRef<Phase>('preview');
  const pendingKey = useRef<string | undefined>(undefined);
  /** The key of the last unconfirmed operation and the ids it was for. */
  const keyRef = useRef<{ readonly ids: string; readonly key: string } | undefined>(undefined);
  /** The ids of the submission whose result is still unknown. */
  const [unsure, setUnsure] = useState<string>();
  const entryRef = useRef<HTMLButtonElement>(null);
  const closedRef = useRef(false);
  const content = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const busy = phase === 'verify' || phase === 'sending';
  const earlier =
    snapshot !== undefined && unsure === snapshot.map((row) => row.withdrawal_id).join(',');
  useRevealNotices(content, {
    covered: phase === 'verify',
    unknown: earlier || failure?.unknown === true,
    error: failure?.text,
  });
  const signature = rows.map((row) => row.withdrawal_id).join(',');

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    onBusyChange(busy);
  }, [busy, onBusyChange]);

  // A changed selection is a new operation: the next submit takes a new key.
  useEffect(() => {
    if (keyRef.current !== undefined && keyRef.current.ids !== signature)
      keyRef.current = undefined;
  }, [signature]);

  // 确认框关闭后焦点回到【批量通过】（入口已因清空勾选消失时不处理）。
  useEffect(() => {
    if (snapshot !== undefined || !closedRef.current) return;
    closedRef.current = false;
    const node = entryRef.current;
    if (node?.isConnected === true) node.focus();
  }, [snapshot]);

  const setPhase = (next: Phase) => {
    phaseRef.current = next;
    setPhaseValue(next);
  };

  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  const keyFor = (ids: string): string => {
    if (keyRef.current?.ids === ids) return keyRef.current.key;
    const key = newRequestKey();
    keyRef.current = { ids, key };
    return key;
  };

  const openDialog = () => {
    if (snapshot !== undefined || rows.length === 0) return;
    setResults(undefined);
    setAgain(false);
    setFailure(undefined);
    setPhase('preview');
    setSnapshot(rows);
  };

  const close = () => {
    if (phaseRef.current === 'verify' || phaseRef.current === 'sending') return;
    closedRef.current = true;
    setSnapshot(undefined);
  };

  const submit = () => {
    if (phaseRef.current !== 'preview' || snapshot === undefined) return;
    const key = keyFor(snapshot.map((row) => row.withdrawal_id).join(','));
    pendingKey.current = key;
    setAgain(false);
    setFailure(undefined);
    // BR-ID-34 sudo 档：同一登录会话 180 分钟内不重问。先不带凭证提交，服务端回 10003 才验证。
    setPhase('sending');
    void send(snapshot, key);
  };

  /** The result of the submission of `ids` is known. */
  const settle = (ids: string) => setUnsure((current) => (current === ids ? undefined : current));

  const cancelVerify = () => {
    if (phaseRef.current !== 'verify') return;
    setPhase('preview');
  };

  const verify = async (code: string): Promise<StepUpResult> => {
    const request: Schema<'AdminStepUpRequest'> = { tier: 'totp', code };
    try {
      const response = await customOf()<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload: request,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      if (cause instanceof AdminApiError)
        return cause.retryAfterSeconds === undefined
          ? { ok: false, code: cause.code }
          : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
      return { ok: false, code: 0 };
    }
  };

  const send = async (
    items: readonly WithdrawalRow[],
    key: string,
    stepUpToken?: string,
  ): Promise<void> => {
    const payload: ApprovePayload = { withdrawal_ids: items.map((row) => row.withdrawal_id) };
    const ids = payload.withdrawal_ids.join(',');
    try {
      const response = await customOf()<ApproveResult>({
        url: APPROVE_URL,
        method: 'post',
        payload,
        meta: {
          idempotencyKey: key,
          ...(stepUpToken === undefined ? {} : { stepUpToken }),
        },
      });
      if (!alive.current) return;
      keyRef.current = undefined;
      pendingKey.current = undefined;
      settle(ids);
      setResults(new Map(response.data.items.map((item) => [item.withdrawal_id, item])));
      setPhase('done');
      onFinished();
    } catch (cause) {
      if (!alive.current) return;
      if (cause instanceof AdminApiError && cause.code === STEP_UP_REFUSED) {
        // 窗口已过（没带凭证）或凭证未被接受：验证后以新凭证、原幂等键与原请求体再发；只有带过凭证的
        // 才提示凭证失效。
        setAgain(stepUpToken !== undefined);
        setPhase('verify');
        return;
      }
      pendingKey.current = undefined;
      // 只有服务端确定拒绝（4xx 业务错误，如 10403、20001、20901）才清空幂等键。
      // 结果未确定的失败——网络错误、40901（同键仍在处理）、5xx（已通过的保留、同键重跑其余）
      // 以及其他无法判定的错误——都保留原键：不改勾选手动重提沿用原键，服务端返回首次结果，
      // 不会因换新键把已通过的单显示成 not_pending 跳过。任何错误都不自动重发。
      const settled = isSettledRejection(cause);
      if (settled) keyRef.current = undefined;
      if (!settled) setUnsure(ids);
      else if (settlesEarlier(cause)) settle(ids);
      setFailure({ text: failureNotice(cause), unknown: !settled });
      setPhase('preview');
    }
  };

  const onVerified = (stepUpToken: string) => {
    const key = pendingKey.current;
    if (phaseRef.current !== 'verify' || key === undefined || snapshot === undefined) return;
    setPhase('sending');
    void send(snapshot, key, stepUpToken);
  };

  const code = { fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' } as const;
  const amount = { whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } as const;
  const done = phase === 'done' && results !== undefined;

  const columns: TableColumnsType<WithdrawalRow> = [
    {
      key: 'number',
      title: t.number,
      render: (_, row) => <span style={code}>{row.out_biz_no}</span>,
    },
    {
      key: 'user',
      title: t.user,
      render: (_, row) => (
        <Flex vertical gap={2}>
          <IdText value={row.user.user_id} copyable={false} />
          {row.user.phone_masked === null ? null : <span>{row.user.phone_masked}</span>}
        </Flex>
      ),
    },
    {
      key: 'amount',
      title: t.amount,
      align: 'right',
      render: (_, row) => <span style={amount}>{money(row.amount_fen)}</span>,
    },
    {
      key: 'plan',
      title: done ? t.result : t.plan,
      render: (_, row) => {
        if (done) {
          const item = results.get(row.withdrawal_id);
          return (
            <Typography.Text type={item?.result === 'approved' ? 'success' : 'warning'}>
              {outcomeText(item)}
            </Typography.Text>
          );
        }
        return row.blocked_reason === null ? (
          t.willApprove
        ) : (
          <Typography.Text type="warning">
            {outcomeText({
              withdrawal_id: row.withdrawal_id,
              result: 'skipped',
              reason: 'blocked',
            })}
          </Typography.Text>
        );
      },
    },
  ];

  const willApprove = (snapshot ?? []).filter((row) => row.blocked_reason === null);
  let summary: string | undefined;
  if (done && snapshot !== undefined) {
    const approved = snapshot.filter(
      (row) => results.get(row.withdrawal_id)?.result === 'approved',
    ).length;
    summary = t.summary(approved, snapshot.length - approved);
  }

  return (
    <>
      {rows.length === 0 ? null : (
        <Button
          ref={entryRef}
          type={primary ? 'primary' : 'default'}
          autoInsertSpace={false}
          disabled={busy}
          onClick={openDialog}
        >
          {t.entry}
        </Button>
      )}
      {snapshot === undefined ? null : (
        <Modal
          {...DIALOG_PROPS}
          open
          width={DIALOG.table}
          styles={{ body: DIALOG_BODY }}
          title={done ? t.resultTitle(snapshot.length) : t.title(snapshot.length)}
          destroyOnHidden
          keyboard={!busy}
          closable={!busy}
          onCancel={close}
          footer={
            done ? (
              <Flex justify="end">
                <Button autoInsertSpace={false} type="primary" onClick={close}>
                  {t.close}
                </Button>
              </Flex>
            ) : (
              <Flex justify="end" gap={8}>
                <Button autoInsertSpace={false} disabled={busy} onClick={close}>
                  {t.cancel}
                </Button>
                <Button autoInsertSpace={false} type="primary" disabled={busy} onClick={submit}>
                  {t.submit}
                </Button>
              </Flex>
            )
          }
        >
          <Flex vertical gap={16} ref={content}>
            {done ? <Typography.Text strong>{summary}</Typography.Text> : null}
            {!done && willApprove.length === 0 ? (
              <Alert type="warning" showIcon message={t.allBlocked} />
            ) : null}
            <Table<WithdrawalRow>
              rowKey="withdrawal_id"
              size="small"
              columns={columns}
              dataSource={snapshot as WithdrawalRow[]}
              pagination={false}
              // The total row: what will be approved and what it pays; blocked rows are not counted.
              summary={() =>
                done ? null : (
                  <Table.Summary.Row>
                    <Table.Summary.Cell index={0} colSpan={columns.length}>
                      <Typography.Text strong>
                        {t.willSummary(
                          willApprove.length,
                          netTotal(willApprove),
                          snapshot.length - willApprove.length,
                        )}
                      </Typography.Text>
                    </Table.Summary.Cell>
                  </Table.Summary.Row>
                )
              }
            />
            {done ? null : <Typography.Text type="secondary">{t.consequence}</Typography.Text>}
            {done ? null : <WriteNotice failure={failure} earlier={earlier} />}
          </Flex>
        </Modal>
      )}
      <StepUpModal
        open={snapshot !== undefined && phase === 'verify'}
        tier="totp"
        operation={t.operation}
        details={[t.stepUpTarget(snapshot?.length ?? 0), ...(again ? [review.stepUpAgain] : [])]}
        onSubmit={verify}
        onClose={cancelVerify}
        onVerified={onVerified}
      />
    </>
  );
}
