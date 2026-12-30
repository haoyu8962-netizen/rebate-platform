// One appeal (/risk/appeals/<appeal_id>; contract adminGetAppeal, adminClaimAppeal,
// adminResolveAppeal): what is appealed, the person's statement, the related risk records, and
// closing it. Claiming only marks the handler. Revoking may need one more permission
// (`revoke_permission`); only when the server answers 10003 is a code asked for, and the same
// request is then sent again with it. A refused version (20902) or a missing answer reads the
// appeal again and keeps what was typed; nothing is resent by itself.
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Flex,
  Form,
  Modal,
  Radio,
  Result,
  Row,
  Table,
  Tag,
  Typography,
  theme,
  type DescriptionsProps,
  type TableColumnsType,
} from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_PROPS, NoteField } from '../../../components/dialog/index.ts';
import { IdText } from '../../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../../components/list-state/index.ts';
import { MoneyText, fenOrMissing } from '../../../components/money-text/index.ts';
import { PageHeader } from '../../../components/page-header/index.ts';
import { StatusTag } from '../../../components/status-tag/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../../components/unknown-marker/index.ts';
import { useBackToList } from '../../../layout/list-memory.tsx';
import { useAdminTier } from '../../../layout/viewport.ts';
import type { AccessControl } from '../../../providers/access-control/index.ts';
import { AdminApiError } from '../../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../../providers/data/write-outcome.ts';
import { appealsTexts as t } from '../../../texts/appeals.ts';
import { useStepUp } from '../../messages/useStepUp.tsx';
import { actionLabel, beijingTime, fieldsOf } from '../model.ts';
import {
  APPEALS_PATH,
  APPEALS_PERMISSION,
  NOTE_MAX,
  STATUS_TAGS,
  appealUrl,
  causeLabel,
  deadlineText,
  decisionLabel,
  effectOf,
  isOverdue,
  noteLength,
  noteProblem,
  readFailureOf,
  refLabel,
  requestTypeLabel,
  riskStateLabel,
  sourceLabel,
  targetLabel,
  type AppealDecision,
  type AppealDetail,
  type ReadFailure,
} from './model.ts';

export interface AppealDetailPageProps {
  readonly access: AccessControl;
  readonly appealId: string;
  /** The signed-in account: an appeal it already handles has no 【改由我处理】. */
  readonly adminId?: string | undefined;
  readonly clock?: MarkerClock | undefined;
}

interface Notice {
  readonly type: 'success' | 'warning' | 'error';
  readonly text: string;
}
type Hit = AppealDetail['risk_hits'][number];
type Writing = 'claim' | 'resolve';

export function AppealDetailPage({
  access,
  appealId,
  adminId,
  clock = CONSOLE_CLOCK,
}: AppealDetailPageProps): ReactElement {
  const back = useBackToList(APPEALS_PATH);
  if (!access.can(APPEALS_PERMISSION))
    return (
      <Flex vertical gap={16}>
        <PageHeader back={{ label: t.detail.back, onClick: back }} title={t.detail.title} />
        <Card>
          <Forbidden name={t.title} description={t.forbidden} />
        </Card>
      </Flex>
    );
  return (
    <Content access={access} appealId={appealId} adminId={adminId} clock={clock} onBack={back} />
  );
}

function Content({
  access,
  appealId,
  adminId,
  clock,
  onBack,
}: {
  readonly access: AccessControl;
  readonly appealId: string;
  readonly adminId: string | undefined;
  readonly clock: MarkerClock;
  readonly onBack: () => void;
}): ReactElement {
  const getProvider = useDataProvider();
  const stepUp = useStepUp();
  const { token } = theme.useToken();
  const [status, setStatus] = useState<'loading' | 'ready' | ReadFailure>('loading');
  const [appeal, setAppeal] = useState<AppealDetail>();
  const [now, setNow] = useState(() => clock.now());
  const [notice, setNotice] = useState<Notice>();
  const [writing, setWriting] = useState<Writing>();
  const [decision, setDecision] = useState<AppealDecision>();
  const [note, setNote] = useState('');
  const [problems, setProblems] = useState<{ decision?: string; note?: string }>({});
  const [confirming, setConfirming] = useState(false);
  const busy = useRef(false);
  /** Only the latest read or write may replace what is on screen. */
  const sequence = useRef(0);

  const customOf = useCallback(() => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  }, [getProvider]);

  const read = useCallback((): Promise<void> => {
    const request = ++sequence.current;
    return Promise.resolve()
      .then(() => customOf()<AppealDetail>({ url: appealUrl(appealId), method: 'get' }))
      .then(
        (response) => {
          if (request !== sequence.current) return;
          setNow(clock.now());
          setAppeal(response.data);
          setStatus('ready');
        },
        (cause: unknown) => {
          if (request !== sequence.current) return;
          setAppeal(undefined);
          setStatus(readFailureOf(cause));
        },
      );
  }, [customOf, appealId, clock]);

  useEffect(() => {
    void read();
    return () => {
      sequence.current += 1;
    };
  }, [read]);

  const write = async (
    kind: Writing,
    payload: Record<string, unknown>,
    stepUpToken?: string,
  ): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setWriting(kind);
    setNotice(undefined);
    const request = ++sequence.current;
    try {
      const response = await customOf()<AppealDetail>({
        url: `${appealUrl(appealId)}/${kind}`,
        method: 'post',
        payload,
        ...(stepUpToken === undefined ? {} : { meta: { stepUpToken } }),
      });
      if (request !== sequence.current) return;
      setNow(clock.now());
      setAppeal(response.data);
      setNotice({
        type: 'success',
        text:
          kind === 'claim' || response.data.status === 'processing'
            ? t.detail.claimed
            : t.resolve.done(decisionLabel(response.data.status)),
      });
    } catch (cause) {
      if (request !== sequence.current) return;
      const code = cause instanceof AdminApiError ? cause.code : undefined;
      if (kind === 'resolve' && code === 10003) {
        stepUp.ask({
          operation: t.resolve.stepUp,
          again: stepUpToken !== undefined,
          run: (proof) => void write(kind, payload, proof),
        });
      } else if (code === 20902) {
        setNotice({
          type: 'warning',
          text: kind === 'claim' ? t.errors.claimConflict : t.errors.resolveConflict,
        });
        await read();
      } else if (code === 20001 && cause instanceof AdminApiError) {
        if (fieldsOf(cause).includes('note')) setProblems({ note: t.errors.note });
        else {
          setNotice({ type: 'error', text: t.errors.failed });
          await read();
        }
      } else if (code === 10403) setNotice({ type: 'error', text: t.errors.forbidden });
      else if (code === 42901) setNotice({ type: 'error', text: t.errors.rate });
      else if (writeOutcomeUnknown(cause)) {
        setNotice({
          type: 'warning',
          text: kind === 'claim' ? t.errors.claimUnknown : t.errors.resolveUnknown,
        });
        await read();
      } else setNotice({ type: 'error', text: t.errors.failed });
    } finally {
      busy.current = false;
      setWriting(undefined);
    }
  };

  const header = (
    <PageHeader
      back={{ label: t.detail.back, onClick: onBack }}
      title={t.detail.title}
      tags={
        appeal === undefined ? null : (
          <>
            <StatusTag value={appeal.status} mapping={STATUS_TAGS} />
            {isOverdue(appeal, now) ? (
              <Tag bordered={false} color="error">
                {t.overdue}
              </Tag>
            ) : null}
          </>
        )
      }
      extra={
        appeal?.status === 'processing' &&
        (appeal.handler_id === null || appeal.handler_id !== adminId) ? (
          <Button
            loading={writing === 'claim'}
            disabled={writing !== undefined}
            onClick={() => void write('claim', { expected_row_version: appeal.row_version })}
          >
            {appeal.handler_id === null ? t.detail.claim : t.detail.claimAgain}
          </Button>
        ) : null
      }
    />
  );
  const shownNotice =
    notice === undefined ? null : (
      <Alert
        type={notice.type}
        showIcon
        closable
        message={notice.text}
        onClose={() => setNotice(undefined)}
      />
    );

  if (appeal === undefined) {
    const retry = () => {
      setStatus('loading');
      void read();
    };
    return (
      <Flex vertical gap={16}>
        {header}
        {shownNotice}
        <Card>
          {status === 'forbidden' ? (
            <Forbidden name={t.title} description={t.forbidden} />
          ) : status === 'invalid' ? (
            <Result status="404" title={t.detail.notFoundTitle} subTitle={t.detail.notFound} />
          ) : status === 'failed' ? (
            <ListFailed name={t.detail.title} onRetry={retry} />
          ) : (
            <FirstLoad rows={6} />
          )}
        </Card>
      </Flex>
    );
  }

  const startResolve = () => {
    const invalid = noteProblem(note);
    const found = {
      ...(decision === undefined ? { decision: t.resolve.decisionMissing } : {}),
      ...(invalid === undefined
        ? {}
        : {
            note: invalid === 'missing' ? t.resolve.noteMissing : t.resolve.noteTooLong(NOTE_MAX),
          }),
    };
    setProblems(found);
    if (decision !== undefined && invalid === undefined) setConfirming(true);
  };

  return (
    <Flex vertical gap={16}>
      {header}
      {shownNotice}
      <Row gutter={[16, 16]}>
        <Col xs={24} xl={15}>
          <Flex vertical gap={16}>
            <Info appeal={appeal} access={access} />
            {appeal.blocked_request === null ? null : (
              <BlockedCard request={appeal.blocked_request} />
            )}
            <Card title={t.detail.statement}>
              <Typography.Paragraph
                style={{ marginBottom: 0, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}
              >
                {appeal.content}
              </Typography.Paragraph>
            </Card>
            <Hits hits={appeal.risk_hits} />
          </Flex>
        </Col>
        <Col xs={24} xl={9}>
          {appeal.status === 'processing' ? (
            <ResolveForm
              appeal={appeal}
              access={access}
              decision={decision}
              note={note}
              problems={problems}
              busy={writing !== undefined || stepUp.open}
              sending={writing === 'resolve'}
              onDecision={(value) => {
                setDecision(value);
                setProblems((previous) =>
                  previous.note === undefined ? {} : { note: previous.note },
                );
              }}
              onNote={(value) => {
                setNote(value);
                setProblems((previous) =>
                  previous.decision === undefined ? {} : { decision: previous.decision },
                );
              }}
              onSubmit={startResolve}
            />
          ) : (
            <Card title={t.resolve.result}>
              <Descriptions
                column={1}
                colon={false}
                items={[
                  {
                    key: 'decision',
                    label: t.resolve.decision,
                    children: decisionLabel(appeal.status),
                  },
                  {
                    key: 'by',
                    label: t.detail.fields.closedBy,
                    children: appeal.handler_name ?? t.dash,
                  },
                  {
                    key: 'at',
                    label: t.detail.fields.closedAt,
                    children: appeal.closed_at === null ? t.dash : beijingTime(appeal.closed_at),
                  },
                ]}
              />
              <Typography.Text type="secondary">{effectOf(appeal, appeal.status)}</Typography.Text>
            </Card>
          )}
        </Col>
      </Row>
      <Modal
        open={confirming && decision !== undefined}
        {...DIALOG_PROPS}
        width={DIALOG.confirm}
        title={decision === undefined ? '' : t.resolve.confirmTitle(decisionLabel(decision))}
        okText={t.resolve.confirm}
        okButtonProps={{ danger: decision === 'revoked' }}
        cancelText={t.resolve.cancel}
        onCancel={() => setConfirming(false)}
        onOk={() => {
          if (decision === undefined) return;
          setConfirming(false);
          void write('resolve', {
            decision,
            note: note.trim(),
            expected_row_version: appeal.row_version,
          });
        }}
      >
        {decision === undefined ? null : (
          <Flex vertical gap={8}>
            <Typography.Text>{effectOf(appeal, decision)}</Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
              {appeal.target_type === 'blocked_request'
                ? t.resolve.noticeManual
                : t.resolve.noticeSent}
            </Typography.Text>
          </Flex>
        )}
      </Modal>
      {stepUp.modal}
    </Flex>
  );
}

const INFO_COLUMNS = { wide: 2, standard: 2, compact: 2, narrow: 1 } as const;

function Info({
  appeal,
  access,
}: {
  readonly appeal: AppealDetail;
  readonly access: AccessControl;
}): ReactElement {
  const f = t.detail.fields;
  const c = t.columns;
  const toUser = access.can('user.list') || access.can('user.lookup');
  const toOrder = access.can('order.view');
  const items: NonNullable<DescriptionsProps['items']> = [
    { key: 'id', label: c.id, children: <IdText value={appeal.appeal_id} /> },
    { key: 'target', label: c.target, children: targetLabel(appeal) },
    {
      key: 'user',
      label: c.user,
      children:
        appeal.user === null ? (
          t.noAccount
        ) : (
          <Flex vertical align="flex-start">
            <IdText
              value={appeal.user.user_id}
              to={
                toUser
                  ? {
                      pathname: '/users',
                      search: `?${String(new URLSearchParams({ user_id: appeal.user.user_id }))}`,
                    }
                  : undefined
              }
            />
            <Typography.Text type="secondary">{appeal.user.phone_masked ?? t.dash}</Typography.Text>
          </Flex>
        ),
    },
    ...(appeal.target_type === 'order'
      ? [
          {
            key: 'targetNo',
            label: c.targetNo,
            children: (
              <IdText
                value={appeal.target_no}
                full
                to={toOrder ? `/orders/${encodeURIComponent(appeal.target_id)}` : undefined}
              />
            ),
          },
        ]
      : []),
    ...(appeal.prev_risk_state === null
      ? []
      : [{ key: 'before', label: c.before, children: riskStateLabel(appeal.prev_risk_state) }]),
    ...(appeal.risk_state === null
      ? []
      : [{ key: 'current', label: f.current, children: riskStateLabel(appeal.risk_state) }]),
    { key: 'source', label: f.source, children: sourceLabel(appeal.source) },
    ...(appeal.registered_by === null
      ? []
      : [
          {
            key: 'registrant',
            label: f.registrant,
            children: appeal.registered_by_name ?? t.dash,
          },
        ]),
    { key: 'createdAt', label: c.createdAt, children: beijingTime(appeal.created_at) },
    { key: 'deadline', label: c.deadline, children: deadlineText(appeal.deadline_at) },
    ...(appeal.status === 'processing'
      ? [
          {
            key: 'handler',
            label: c.handler,
            children: appeal.handler_id === null ? t.unclaimed : (appeal.handler_name ?? t.dash),
          },
          ...(appeal.claimed_at === null
            ? []
            : [
                {
                  key: 'claimedAt',
                  label: f.claimedAt,
                  children: beijingTime(appeal.claimed_at),
                },
              ]),
        ]
      : []),
  ];
  return (
    <Card title={t.detail.info}>
      <Descriptions column={INFO_COLUMNS[useAdminTier()]} colon={false} items={items} />
    </Card>
  );
}

function BlockedCard({
  request,
}: {
  readonly request: NonNullable<AppealDetail['blocked_request']>;
}): ReactElement {
  const f = t.detail.fields;
  return (
    <Card title={t.detail.blocked}>
      <Descriptions
        column={INFO_COLUMNS[useAdminTier()]}
        colon={false}
        items={[
          {
            key: 'no',
            label: f.requestNo,
            children: <IdText value={request.blocked_request_id} />,
          },
          {
            key: 'type',
            label: f.requestType,
            children: requestTypeLabel(request.request_type),
          },
          { key: 'phone', label: f.phone, children: request.phone_masked ?? t.dash },
          { key: 'at', label: f.blockedAt, children: beijingTime(request.blocked_at) },
          { key: 'cause', label: f.cause, children: causeLabel(request) },
          ...(request.amount_fen === null
            ? []
            : [
                {
                  key: 'amount',
                  label: f.amount,
                  children: <MoneyText fen={fenOrMissing(request.amount_fen)} />,
                },
              ]),
        ]}
      />
    </Card>
  );
}

function Hits({ hits }: { readonly hits: readonly Hit[] }): ReactElement {
  const c = t.detail.hitColumns;
  const columns: TableColumnsType<Hit & { readonly key: string }> = [
    { key: 'at', title: c.at, width: 152, render: (_, hit) => beijingTime(hit.created_at) },
    {
      key: 'rule',
      title: c.rule,
      render: (_, hit) => <span title={hit.rule_id}>{hit.rule_name}</span>,
    },
    { key: 'action', title: c.action, width: 96, render: (_, hit) => actionLabel(hit.risk_action) },
    {
      key: 'ref',
      title: c.ref,
      width: 176,
      render: (_, hit) => (
        <Flex vertical align="flex-start">
          <span>{refLabel(hit.ref_type)}</span>
          <IdText value={hit.ref_id} />
        </Flex>
      ),
    },
  ];
  return (
    <Card title={t.detail.hits}>
      {hits.length === 0 ? (
        <Typography.Text type="secondary">{t.detail.noHits}</Typography.Text>
      ) : (
        <Table
          size="small"
          columns={columns}
          dataSource={hits.map((hit, index) => ({ ...hit, key: `${String(index)}:${hit.ref_id}` }))}
          pagination={false}
        />
      )}
    </Card>
  );
}

function ResolveForm({
  appeal,
  access,
  decision,
  note,
  problems,
  busy,
  sending,
  onDecision,
  onNote,
  onSubmit,
}: {
  readonly appeal: AppealDetail;
  readonly access: AccessControl;
  readonly decision: AppealDecision | undefined;
  readonly note: string;
  readonly problems: { readonly decision?: string; readonly note?: string };
  readonly busy: boolean;
  readonly sending: boolean;
  readonly onDecision: (value: AppealDecision) => void;
  readonly onNote: (value: string) => void;
  readonly onSubmit: () => void;
}): ReactElement {
  const needed = appeal.revoke_permission;
  const canRevoke = needed === null || access.isSuper || access.can(needed);
  return (
    <Card title={t.resolve.title}>
      <Flex vertical gap={16}>
        <Form layout="vertical" component="div">
          <Form.Item
            label={t.resolve.decision}
            required
            style={{ marginBottom: 0 }}
            {...(problems.decision === undefined
              ? {}
              : { validateStatus: 'error' as const, help: problems.decision })}
          >
            <Radio.Group
              aria-label={t.resolve.decision}
              value={decision}
              disabled={busy}
              onChange={(event) => onDecision(event.target.value as AppealDecision)}
            >
              <Flex vertical gap={12}>
                {(['upheld', 'revoked'] as const).map((value) => (
                  <Radio key={value} value={value} disabled={value === 'revoked' && !canRevoke}>
                    <Flex vertical>
                      <span>{decisionLabel(value)}</span>
                      <Typography.Text type="secondary">
                        {value === 'revoked' && !canRevoke
                          ? t.resolve.noPermission(t.resolve.permissions[needed] ?? needed)
                          : effectOf(appeal, value)}
                      </Typography.Text>
                    </Flex>
                  </Radio>
                ))}
              </Flex>
            </Radio.Group>
          </Form.Item>
        </Form>
        <NoteField
          label={t.resolve.note}
          required
          placeholder={t.resolve.notePlaceholder}
          value={note}
          max={NOTE_MAX}
          count={noteLength}
          error={problems.note}
          disabled={busy}
          onChange={onNote}
        />
        <Typography.Text type="secondary">{t.resolve.noteHint}</Typography.Text>
        <Flex justify="end">
          <Button type="primary" loading={sending} disabled={busy} onClick={onSubmit}>
            {t.resolve.submit}
          </Button>
        </Flex>
      </Flex>
    </Card>
  );
}
