// Claim review page (design-hifi AdmClaimReview; design/specs/admin-claims.md §2, §4, §6; 01
// F-ADM-06, F1-07f): the claim as GET /admin/v1/claims/{claim_id} returns it, the evidence view
// (what the user filled in against what the union reported, the server's verdict per field, the
// link records counted as evidence) and one review card per child order. Each child order is
// approved or rejected on its own with a note (≥ 5 characters after trimming) and, to reject,
// one of the six staff reasons; the returned claim replaces the whole view. Attribution is never
// decided here: a child order the system closed (attributed before the review, or the order
// voided) is only reported as the server returned it. 20902 means another reviewer was first:
// the claim is read again once and nothing is resent.
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Col,
  Descriptions,
  Flex,
  Form,
  Input,
  Result,
  Row,
  Select,
  Table,
  Tag,
  Typography,
  theme,
  type TableColumnsType,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { plannedButtonProps, usePlanned } from '../../components/planned/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { useAdminTier } from '../../layout/viewport.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { claimsTexts as t } from '../../texts/claims.ts';
import type { ClaimsBackState } from './ClaimsPage.tsx';
import { FROM_LIST } from '../../layout/list-memory.tsx';
import {
  NOTE_MAX,
  STAFF_REJECT_REASONS,
  beijingTime,
  canOpenOrder,
  canOpenUser,
  claimUrl,
  createRequestGate,
  evidenceText,
  evidenceTitle,
  evidenceTone,
  failureOf,
  itemActionUrl,
  matchFieldLabel,
  noteLength,
  noteProblem,
  orderSearch,
  outcomeOf,
  platformLabel,
  rejectReasonLabel,
  sceneLabel,
  statusLabel,
  statusTone,
  userSearch,
  validNote,
  type ClaimDetail,
  type ClaimItem,
  type ReviewOutcome,
  type StaffRejectReason,
} from './model.ts';

export interface ClaimReviewPageProps {
  readonly access: AccessControl;
  readonly claimId: string;
}

type PageStatus = 'loading' | 'ready' | 'failed' | 'invalid' | 'forbidden';
type Mode = 'approve' | 'reject';
type Match = ClaimItem['matches'][number];
type EvidenceLink = ClaimItem['evidence_links'][number];

interface ItemDraft {
  readonly note: string;
  readonly mode: Mode;
  readonly reason: StaffRejectReason | undefined;
  readonly error: string | undefined;
}

const EMPTY_DRAFT: ItemDraft = { note: '', mode: 'approve', reason: undefined, error: undefined };

function backSearchOf(state: unknown): string {
  if (typeof state !== 'object' || state === null || !('claimsSearch' in state)) return '';
  const search = (state as ClaimsBackState).claimsSearch;
  return typeof search === 'string' ? search : '';
}

export function ClaimReviewPage({ access, claimId }: ClaimReviewPageProps): ReactElement {
  const navigate = useNavigate();
  const location = useLocation();
  // 后台体验 X-1 / B-1: opened from a list (FROM_LIST: the claims list, a user's 找回 tab) it goes
  // back to that very history entry; otherwise to the list address it was handed (or the list).
  const fromList =
    typeof location.state === 'object' &&
    location.state !== null &&
    'fromList' in location.state &&
    location.state.fromList === FROM_LIST.fromList;
  const back = () =>
    void (fromList ? navigate(-1) : navigate(`/claims${backSearchOf(location.state)}`));
  return (
    <Flex vertical gap={16}>
      {access.can('order.claim') ? (
        <ReviewContent access={access} claimId={claimId} onBack={back} />
      ) : (
        <>
          <Header onBack={back} />
          <ReviewForbidden />
        </>
      )}
    </Flex>
  );
}

function Header({
  onBack,
  claim,
}: {
  readonly onBack: () => void;
  readonly claim?: ClaimDetail | undefined;
}): ReactElement {
  return (
    <PageHeader
      back={{ label: t.review.back, onClick: onBack }}
      title={t.review.title}
      tags={claim === undefined ? null : <StatusTag status={claim.status} />}
    />
  );
}

function ReviewForbidden(): ReactElement {
  return (
    <Card>
      <Forbidden
        name={t.title}
        title={t.review.forbiddenTitle}
        description={t.review.forbiddenDescription}
      />
    </Card>
  );
}

function StatusTag({ status }: { readonly status: string }): ReactElement {
  return (
    <Tag bordered={false} color={statusTone(status)} style={{ marginInlineEnd: 0 }}>
      {statusLabel(status)}
    </Tag>
  );
}

function EvidenceTag({ level }: { readonly level: string | null }): ReactElement {
  return (
    <Tag
      bordered={false}
      color={evidenceTone(level)}
      title={evidenceTitle(level)}
      style={{ marginInlineEnd: 0 }}
    >
      {evidenceText(level)}
    </Tag>
  );
}

function ReviewContent({
  access,
  claimId,
  onBack,
}: {
  readonly access: AccessControl;
  readonly claimId: string;
  readonly onBack: () => void;
}): ReactElement {
  const getProvider = useDataProvider();
  const [status, setStatus] = useState<PageStatus>('loading');
  const [claim, setClaim] = useState<ClaimDetail>();
  const [attempt, setAttempt] = useState(0);
  const [drafts, setDrafts] = useState<Readonly<Record<string, ItemDraft>>>({});
  const [submitting, setSubmitting] = useState<string>();
  const [outcome, setOutcome] = useState<{ itemId: string; kind: ReviewOutcome }>();
  const [conflict, setConflict] = useState(false);
  // After a 20902 the claim is read again; review actions stay locked until that read settles.
  const [refreshing, setRefreshing] = useState(false);
  const submittingRef = useRef(false);
  const refreshingRef = useRef(false);
  const [gate] = useState(createRequestGate);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    const token = gate.issue();
    const settle = (): boolean => {
      if (!current) return false;
      refreshingRef.current = false;
      setRefreshing(false);
      // A write sent after this read already put a newer claim on screen.
      return gate.isLatest(token);
    };
    custom<ClaimDetail>({ url: claimUrl(claimId), method: 'get' }).then(
      (response) => {
        if (!settle()) return;
        setClaim(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!settle()) return;
        const kind = failureOf(cause);
        // Nothing of the claim stays on screen after a failed read.
        setClaim(undefined);
        if (kind === 'forbidden') setStatus('forbidden');
        else if (kind === 'invalid') setStatus('invalid');
        else setStatus('failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, gate, claimId, attempt]);

  const retry = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  const draftOf = (itemId: string): ItemDraft => drafts[itemId] ?? EMPTY_DRAFT;
  const patch = (itemId: string, change: Partial<ItemDraft>) =>
    setDrafts((previous) => ({
      ...previous,
      [itemId]: { ...(previous[itemId] ?? EMPTY_DRAFT), ...change },
    }));

  const submit = async (item: ClaimItem, mode: Mode) => {
    if (submittingRef.current || refreshingRef.current) return;
    const draft = draftOf(item.item_id);
    if (mode === 'reject' && draft.reason === undefined) {
      patch(item.item_id, { error: t.review.rejectReasonMissing });
      return;
    }
    const problem = noteProblem(draft.note);
    const note = validNote(draft.note);
    if (problem !== undefined || note === undefined) {
      patch(item.item_id, {
        error: problem === 'long' ? t.review.noteTooLong : t.review.noteTooShort,
      });
      return;
    }
    submittingRef.current = true;
    setSubmitting(item.item_id);
    setConflict(false);
    setOutcome(undefined);
    patch(item.item_id, { error: undefined });
    const token = gate.issue();
    try {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      const payload =
        mode === 'reject'
          ? { expected_row_version: item.row_version, reason: note, reject_reason: draft.reason }
          : { expected_row_version: item.row_version, reason: note };
      const response = await custom<ClaimDetail>({
        url: itemActionUrl(claimId, item.item_id, mode),
        method: 'post',
        payload,
      });
      if (!alive.current || !gate.isLatest(token)) return;
      // The whole returned claim replaces the view (status, note and every child order).
      setClaim(response.data);
      setDrafts((previous) => {
        const next = { ...previous };
        delete next[item.item_id];
        return next;
      });
      const kind = outcomeOf(response.data.items.find((entry) => entry.item_id === item.item_id));
      setOutcome(kind === 'reviewed' ? undefined : { itemId: item.item_id, kind });
    } catch (cause) {
      if (!alive.current || !gate.isLatest(token)) return;
      const kind = failureOf(cause);
      if (kind === 'forbidden') {
        setClaim(undefined);
        setStatus('forbidden');
      } else if (kind === 'conflict') {
        // Another reviewer was first: close the stale form and read the claim once more.
        setConflict(true);
        patch(item.item_id, { mode: 'approve', error: undefined });
        refreshingRef.current = true;
        setRefreshing(true);
        setAttempt((value) => value + 1);
      } else {
        patch(item.item_id, {
          error:
            kind === 'invalid'
              ? t.review.invalid
              : writeOutcomeUnknown(cause)
                ? t.review.unknown
                : t.review.failed,
        });
      }
    } finally {
      submittingRef.current = false;
      if (alive.current) setSubmitting(undefined);
    }
  };

  if (status === 'forbidden')
    return (
      <>
        <Header onBack={onBack} />
        <ReviewForbidden />
      </>
    );
  if (claim === undefined)
    return (
      <>
        <Header onBack={onBack} />
        <Card>
          {status === 'loading' ? (
            <FirstLoad rows={6} />
          ) : status === 'invalid' ? (
            <Result
              status="warning"
              title={t.review.invalidTitle}
              subTitle={t.review.invalidDescription}
            />
          ) : (
            <ListFailed
              name={t.name}
              title={t.review.loadFailedTitle}
              description={t.review.loadFailedDescription}
              onRetry={retry}
            />
          )}
        </Card>
      </>
    );

  const groups = [
    {
      key: 'pending',
      title: t.review.pendingGroup,
      items: claim.items.filter((item) => item.decision === null),
    },
    {
      key: 'decided',
      title: t.review.decidedGroup,
      items: claim.items.filter((item) => item.decision !== null),
    },
  ];
  return (
    <>
      <Header onBack={onBack} claim={claim} />
      {conflict ? <Alert type="warning" showIcon message={t.review.conflict} /> : null}
      <ClaimInfo claim={claim} access={access} />
      {groups.map((group) =>
        group.items.length === 0 ? null : (
          <Flex key={group.key} vertical gap={12}>
            <Typography.Title level={5} style={{ margin: 0 }}>
              {group.title(group.items.length)}
            </Typography.Title>
            {group.items.map((item) => (
              <ItemCard
                key={item.item_id}
                item={item}
                draft={draftOf(item.item_id)}
                busy={submitting !== undefined || refreshing}
                outcome={outcome?.itemId === item.item_id ? outcome.kind : undefined}
                onChange={(change) => patch(item.item_id, change)}
                onSubmit={(mode) => void submit(item, mode)}
              />
            ))}
          </Flex>
        ),
      )}
    </>
  );
}

const INFO_COLUMNS = { wide: 4, standard: 4, compact: 2, narrow: 1 } as const;

function ClaimInfo({
  claim,
  access,
}: {
  readonly claim: ClaimDetail;
  readonly access: AccessControl;
}): ReactElement {
  const { token } = theme.useToken();
  const column = INFO_COLUMNS[useAdminTier()];
  const f = t.review.fields;
  return (
    <Card title={t.review.infoTitle}>
      <Descriptions
        column={column}
        colon={false}
        items={[
          { key: 'status', label: f.status, children: statusLabel(claim.status) },
          { key: 'platform', label: f.platform, children: platformLabel(claim.platform) },
          {
            key: 'orderNo',
            label: f.orderNo,
            children: (
              <IdText
                value={claim.order_no}
                full
                to={
                  canOpenOrder(access)
                    ? { pathname: '/orders', search: orderSearch(claim.order_no) }
                    : undefined
                }
              />
            ),
          },
          { key: 'paidDate', label: f.paidDate, children: claim.paid_date },
          { key: 'claimId', label: f.claimId, children: <IdText value={claim.claim_id} /> },
          {
            key: 'applicant',
            label: f.applicant,
            children: (
              <Flex vertical align="flex-start">
                <IdText
                  value={claim.user.user_id}
                  to={
                    canOpenUser(access)
                      ? { pathname: '/users', search: userSearch(claim.user.user_id) }
                      : undefined
                  }
                />
                <Typography.Text
                  type="secondary"
                  style={{ fontFamily: token.fontFamilyCode, fontSize: token.fontSizeSM }}
                >
                  {claim.user.phone_masked ?? t.dash}
                </Typography.Text>
              </Flex>
            ),
          },
          { key: 'submittedAt', label: f.submittedAt, children: beijingTime(claim.submitted_at) },
          {
            key: 'evidence',
            label: f.evidence,
            children: <EvidenceTag level={claim.evidence_level} />,
          },
          { key: 'reason', label: f.reason, span: 'filled', children: claim.reason ?? t.dash },
        ]}
      />
    </Card>
  );
}

/** What the user filled in against the union's answer, and the link records of one child order. */
function ItemEvidence({ item }: { readonly item: ClaimItem }): ReactElement {
  const { token } = theme.useToken();
  const code = { fontFamily: token.fontFamilyCode, wordBreak: 'break-all' } as const;
  const c = t.review.compareColumns;
  const compareColumns: TableColumnsType<Match> = [
    {
      key: 'compareField',
      title: c.field,
      width: 96,
      render: (_, row) => matchFieldLabel(row.field),
    },
    {
      key: 'user',
      title: c.user,
      render: (_, row) => <span style={code}>{row.user_value ?? t.dash}</span>,
    },
    {
      key: 'union',
      title: c.union,
      render: (_, row) => <span style={code}>{row.union_value ?? t.dash}</span>,
    },
    {
      key: 'verdict',
      title: c.verdict,
      width: 96,
      // The server's verdict only; the strings are never compared here.
      render: (_, row) => (
        <Tag
          bordered={false}
          color={row.matched ? 'success' : 'error'}
          style={{ marginInlineEnd: 0 }}
        >
          {row.matched ? t.review.matched : t.review.mismatched}
        </Tag>
      ),
    },
  ];
  const l = t.review.linkColumns;
  const linkColumns: TableColumnsType<EvidenceLink & { readonly key: string }> = [
    {
      key: 'at',
      title: l.at,
      width: 164,
      render: (_, row) => <span style={{ whiteSpace: 'nowrap' }}>{beijingTime(row.at)}</span>,
    },
    {
      key: 'scene',
      title: l.scene,
      render: (_, row) => {
        const name = sceneLabel(row.scene);
        return (
          <span title={row.scene ?? undefined}>
            <span>{name}</span>
            {row.scene === null || name === row.scene ? null : (
              <VisuallyHidden>{row.scene}</VisuallyHidden>
            )}
          </span>
        );
      },
    },
  ];
  return (
    <Flex vertical gap={16}>
      <Flex vertical gap={8}>
        <Typography.Text strong>{t.review.compareHeading}</Typography.Text>
        <Table<Match>
          size="small"
          rowKey={(row) => row.field}
          columns={compareColumns}
          dataSource={item.matches}
          pagination={false}
        />
      </Flex>
      <Flex vertical gap={8}>
        <Typography.Text strong>{t.review.linksHeading}</Typography.Text>
        {item.evidence_links.length === 0 ? (
          <Typography.Text type="secondary">{t.review.noLinks}</Typography.Text>
        ) : (
          <Table<EvidenceLink & { readonly key: string }>
            size="small"
            columns={linkColumns}
            dataSource={item.evidence_links.map((link, position) => ({
              ...link,
              key: `${String(position)}:${link.at}`,
            }))}
            pagination={false}
          />
        )}
      </Flex>
    </Flex>
  );
}

interface ItemCardProps {
  readonly item: ClaimItem;
  readonly draft: ItemDraft;
  readonly busy: boolean;
  readonly outcome: ReviewOutcome | undefined;
  readonly onChange: (change: Partial<ItemDraft>) => void;
  readonly onSubmit: (mode: Mode) => void;
}

function ItemCard({ item, draft, busy, outcome, onChange, onSubmit }: ItemCardProps): ReactElement {
  const { token } = theme.useToken();
  let notice: ReactElement | null = null;
  if (outcome === 'auto_attributed')
    notice = (
      <Alert
        type="warning"
        showIcon
        message={t.review.autoAttributed}
        description={t.review.autoAttributedDescription}
      />
    );
  else if (outcome === 'order_invalid')
    notice = <Alert type="warning" showIcon message={t.review.orderInvalid} />;

  return (
    <Card
      title={
        <Flex align="center" gap={8} wrap>
          {t.review.itemHeading}
          <span style={{ fontFamily: token.fontFamilyCode, fontWeight: 'normal' }}>
            {item.sub_order_id}
          </span>
        </Flex>
      }
      extra={
        <Flex align="center" gap={8}>
          <Typography.Text type="secondary">{t.review.fields.evidence}</Typography.Text>
          <EvidenceTag level={item.evidence} />
        </Flex>
      }
    >
      <Row gutter={[24, 24]}>
        <Col xs={24} xl={14}>
          <ItemEvidence item={item} />
        </Col>
        <Col xs={24} xl={10}>
          {item.decision === null ? (
            <DecisionForm draft={draft} busy={busy} onChange={onChange} onSubmit={onSubmit} />
          ) : (
            <Flex vertical gap={16}>
              {notice}
              <Descriptions
                column={1}
                colon={false}
                items={[
                  {
                    key: 'decision',
                    label: t.review.decision,
                    children: <StatusTag status={item.decision} />,
                  },
                  ...(item.reject_reason === null
                    ? []
                    : [
                        {
                          key: 'rejectReason',
                          label: t.review.rejectReason,
                          children: rejectReasonLabel(item.reject_reason),
                        },
                      ]),
                  {
                    key: 'decidedBy',
                    label: t.review.decidedBy,
                    children:
                      item.decided_by === null ? t.review.system : (item.decided_by_name ?? t.dash),
                  },
                  {
                    key: 'decidedAt',
                    label: t.review.decidedAt,
                    children: beijingTime(item.decided_at),
                  },
                ]}
              />
            </Flex>
          )}
        </Col>
      </Row>
    </Card>
  );
}

function DecisionForm({
  draft,
  busy,
  onChange,
  onSubmit,
}: Pick<ItemCardProps, 'draft' | 'busy' | 'onChange' | 'onSubmit'>): ReactElement {
  const { token } = theme.useToken();
  // 子项通过 / 驳回接口还没上线（planned，D10-284）：两个按钮各自置灰并标「功能开发中」，不发请求。
  const approvePlanned = usePlanned('adminApproveClaimItem');
  const rejectPlanned = usePlanned('adminRejectClaimItem');
  const noteId = useId();
  const reasonId = useId();
  const rejecting = draft.mode === 'reject';
  return (
    <Form layout="vertical" component="div">
      {rejecting ? (
        <Form.Item label={t.review.rejectReason} htmlFor={reasonId} required>
          <Select<StaffRejectReason | undefined>
            id={reasonId}
            value={draft.reason}
            placeholder={t.review.rejectReasonPlaceholder}
            disabled={busy}
            onChange={(reason) => onChange({ reason, error: undefined })}
            options={STAFF_REJECT_REASONS.map((value) => ({
              value,
              label: rejectReasonLabel(value),
            }))}
          />
        </Form.Item>
      ) : null}
      {/* 后台体验 N-3: the character count hangs below the box; 24 keeps it clear of the buttons. */}
      <Form.Item
        label={t.review.noteLabel}
        htmlFor={noteId}
        required
        style={{ marginBottom: 24 }}
        validateStatus={draft.error === undefined ? '' : 'error'}
        help={
          draft.error === undefined ? undefined : (
            <span role="alert" style={{ color: token.colorError }}>
              {draft.error}
            </span>
          )
        }
      >
        <Input.TextArea
          id={noteId}
          rows={3}
          value={draft.note}
          // Counted as the contract counts it (code points after trimming); not cut off, so a
          // pasted note over the limit stays visible and is refused with noteTooLong.
          count={{ show: true, max: NOTE_MAX, strategy: noteLength }}
          placeholder={rejecting ? t.review.rejectNotePlaceholder : t.review.notePlaceholder}
          onChange={(event) => onChange({ note: event.target.value, error: undefined })}
        />
      </Form.Item>
      {rejecting ? null : (
        <Alert
          type="warning"
          showIcon
          message={t.review.approveWarning}
          style={{ marginBottom: 16 }}
        />
      )}
      <Flex align="center" justify="space-between" gap={12} wrap>
        {rejecting ? null : (
          <Button
            type="text"
            size="small"
            disabled={busy}
            onClick={() => onChange({ note: t.review.prefill, error: undefined })}
          >
            {t.review.prefillName}
          </Button>
        )}
        {rejecting ? (
          <Flex gap={8} style={{ marginInlineStart: 'auto' }}>
            <Button
              disabled={busy}
              onClick={() => onChange({ mode: 'approve', reason: undefined, error: undefined })}
            >
              {t.review.cancel}
            </Button>
            <Button
              type="primary"
              danger
              disabled={busy}
              onClick={() => onSubmit('reject')}
              {...plannedButtonProps(rejectPlanned)}
            >
              {t.review.confirmReject}
            </Button>
          </Flex>
        ) : (
          <Flex gap={8} style={{ marginInlineStart: 'auto' }}>
            <Button
              danger
              disabled={busy}
              onClick={() => onChange({ mode: 'reject', error: undefined })}
              {...plannedButtonProps(rejectPlanned)}
            >
              {t.review.reject}
            </Button>
            <Button
              type="primary"
              disabled={busy}
              onClick={() => onSubmit('approve')}
              {...plannedButtonProps(approvePlanned)}
            >
              {t.review.approve}
            </Button>
          </Flex>
        )}
      </Flex>
    </Form>
  );
}
