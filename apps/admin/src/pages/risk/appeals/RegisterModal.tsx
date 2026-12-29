// 代登记申诉 (contract adminRegisterAppeal; the lookups are adminListBlockedRequests and, with
// order.view, the order list): who is appealing what, the person's own words and why customer
// service registers it. There is no idempotency key: the server answers a target that already has a
// processing appeal with that appeal, so submitting again after a missing answer registers nothing
// twice. The phone number typed here is sent to the lookup only and never kept.
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Flex,
  Form,
  Input,
  Modal,
  Radio,
  Segmented,
  Space,
  Table,
  Typography,
  type TableColumnsType,
  type TablePaginationConfig,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  NoteField,
  useDiscard,
} from '../../../components/dialog/index.ts';
import { IdText } from '../../../components/id-text/index.ts';
import { MoneyText, fenOrMissing } from '../../../components/money-text/index.ts';
import { AdminApiError } from '../../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../../providers/data/write-outcome.ts';
import { appealsTexts } from '../../../texts/appeals.ts';
import { beijingTime, fieldsOf } from '../model.ts';
import {
  APPEALS_URL,
  BLOCKED_REQUESTS_URL,
  LOOKUP_SIZE,
  NOTE_MAX,
  ORDERS_URL,
  TARGETS,
  causeLabel,
  isId,
  isPhone,
  noteLength,
  noteProblem,
  platformLabel,
  rebateStatusLabel,
  requestTypeLabel,
  type AppealDetail,
  type AppealTarget,
  type BlockedRequest,
  type BlockedRequestPage,
  type RegisterRequest,
} from './model.ts';

const t = appealsTexts.form;

type OrderPage = Schema<'AdminOrderPage'>;
type OrderRow = OrderPage['items'][number];
type LookupBy = 'phone' | 'user' | 'request';
interface Problems {
  readonly target?: string;
  readonly content?: string;
  readonly reason?: string;
}
type Found =
  | { readonly kind: 'orders'; readonly page: OrderPage }
  | { readonly kind: 'requests'; readonly page: BlockedRequestPage };

export interface RegisterModalProps {
  readonly canFindOrders: boolean;
  readonly onClose: () => void;
  /** The registered appeal, or the processing one the target already had. */
  readonly onRegistered: (appealId: string) => void;
}

export function RegisterModal({
  canFindOrders,
  onClose,
  onRegistered,
}: RegisterModalProps): ReactElement {
  const getProvider = useDataProvider();
  const keyId = useId();
  const [target, setTarget] = useState<AppealTarget>('blocked_request');
  const [by, setBy] = useState<LookupBy>('phone');
  const [key, setKey] = useState('');
  const [found, setFound] = useState<Found>();
  const [picked, setPicked] = useState<string>();
  const [finding, setFinding] = useState(false);
  const [content, setContent] = useState('');
  const [reason, setReason] = useState('');
  const [problems, setProblems] = useState<Problems>({});
  const [failure, setFailure] = useState<{ type: 'error' | 'warning'; text: string }>();
  const [sending, setSending] = useState(false);
  const busy = useRef(false);
  /** Drops the answer of a lookup whose conditions have changed, and any answer after closing. */
  const lookup = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      lookup.current += 1;
    };
  }, []);

  const customOf = () => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    return custom;
  };

  const looksUp = target === 'blocked_request' || (target === 'order' && canFindOrders);

  const clearLookup = () => {
    lookup.current += 1;
    setFinding(false);
    setFound(undefined);
    setPicked(undefined);
    setProblems(({ content: c, reason: r }) => ({
      ...(c === undefined ? {} : { content: c }),
      ...(r === undefined ? {} : { reason: r }),
    }));
  };
  const pick = (id: string | undefined) => {
    setPicked(id);
    setProblems(({ content: c, reason: r }) => ({
      ...(c === undefined ? {} : { content: c }),
      ...(r === undefined ? {} : { reason: r }),
    }));
  };
  const setTargetProblem = (text: string) =>
    setProblems((previous) => ({ ...previous, target: text }));

  /**
   * Reads one page of the lookup; without a page a new lookup. The conditions are those on screen: changing any of them clears
   * the lookup, so another page is always one of the same conditions. The rows shown stay until
   * the new page is there; the row picked on the old one is dropped at once.
   */
  const find = async (other?: number) => {
    const value = key.trim();
    if (other === undefined) clearLookup();
    else pick(undefined);
    if (target === 'order') {
      if (value === '') return setTargetProblem(t.errors.pickOrder);
    } else if (by === 'phone') {
      if (!isPhone(value)) return setTargetProblem(t.errors.phone);
    } else if (!isId(value))
      return setTargetProblem(by === 'user' ? t.errors.uid : t.errors.requestNo);
    const request = ++lookup.current;
    setFinding(true);
    const page = { page: other ?? 1, page_size: LOOKUP_SIZE };
    try {
      let next: Found;
      if (target === 'order') {
        const response = await customOf()<OrderPage>({
          url: ORDERS_URL,
          method: 'get',
          query: { ...page, q: value },
        });
        next = { kind: 'orders', page: response.data };
      } else {
        const condition =
          by === 'phone'
            ? { phone: value.replace(/\s/g, '') }
            : by === 'user'
              ? { user_id: value }
              : { blocked_request_id: value };
        const response = await customOf()<BlockedRequestPage>({
          url: BLOCKED_REQUESTS_URL,
          method: 'get',
          query: { ...page, ...condition },
        });
        next = { kind: 'requests', page: response.data };
      }
      if (request !== lookup.current) return;
      setFound(next);
      // A single hit that can be registered needs no second click.
      const only = next.page.total === 1 ? next.page.items[0] : undefined;
      if (only !== undefined) {
        if ('order_id' in only) setPicked(only.order_id);
        else if (only.processing_appeal_id === null) setPicked(only.blocked_request_id);
      }
    } catch (cause) {
      if (request !== lookup.current) return;
      const invalid = cause instanceof AdminApiError && cause.code === 20001;
      setTargetProblem(
        invalid && target === 'blocked_request' && by === 'phone' ? t.errors.phone : t.errors.find,
      );
    } finally {
      if (request === lookup.current) setFinding(false);
    }
  };

  const submit = async () => {
    if (busy.current) return;
    const typed = key.trim();
    const targetId = looksUp ? picked : isId(typed) ? typed : undefined;
    const long = noteProblem(reason);
    const next: Problems = {
      ...(targetId !== undefined
        ? {}
        : {
            target:
              target === 'account'
                ? t.errors.uid
                : target === 'blocked_request'
                  ? t.errors.pickRequest
                  : canFindOrders
                    ? t.errors.pickOrder
                    : t.errors.orderId,
          }),
      ...(content.trim() === '' ? { content: t.errors.content } : {}),
      ...(long === undefined
        ? {}
        : { reason: long === 'missing' ? t.errors.reason : t.errors.reasonTooLong(NOTE_MAX) }),
    };
    setProblems(next);
    if (targetId === undefined || Object.keys(next).length > 0) return;
    busy.current = true;
    setSending(true);
    setFailure(undefined);
    const payload: RegisterRequest = {
      target_type: target,
      target_id: targetId,
      content: content.trim(),
      reason: reason.trim(),
    };
    try {
      const response = await customOf()<AppealDetail>({
        url: APPEALS_URL,
        method: 'post',
        payload,
      });
      if (alive.current) onRegistered(response.data.appeal_id);
    } catch (cause) {
      if (!alive.current) return;
      const code = cause instanceof AdminApiError ? cause.code : undefined;
      if (code === 20001 && cause instanceof AdminApiError) {
        const fields = fieldsOf(cause);
        if (fields.includes('content')) setProblems({ content: t.errors.content });
        else if (fields.includes('reason')) setProblems({ reason: t.errors.reason });
        else setProblems({ target: t.errors.target });
      } else if (code === 30418) setFailure({ type: 'error', text: t.errors.usedUp });
      else if (code === 10403) setFailure({ type: 'error', text: appealsTexts.errors.forbidden });
      else if (code === 42901) setFailure({ type: 'error', text: appealsTexts.errors.rate });
      else if (writeOutcomeUnknown(cause)) setFailure({ type: 'warning', text: t.errors.unknown });
      else setFailure({ type: 'error', text: appealsTexts.errors.failed });
    } finally {
      busy.current = false;
      if (alive.current) setSending(false);
    }
  };

  const dirty = key.trim() !== '' || content.trim() !== '' || reason.trim() !== '';
  const discard = useDiscard({ dirty, disabled: sending, text: t.cancel, onClose });

  let label: string = t.uid;
  let placeholder: string = t.uidPlaceholder;
  if (target === 'order') {
    label = canFindOrders ? t.order : t.orderIdOnly;
    placeholder = canFindOrders ? t.orderPlaceholder : t.orderIdPlaceholder;
  } else if (target === 'blocked_request') {
    if (by === 'phone') {
      label = t.byPhone;
      placeholder = t.phonePlaceholder;
    } else if (by === 'request') {
      label = t.byRequest;
      placeholder = t.requestPlaceholder;
    }
  }
  const targetError = problems.target;

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.table}
      styles={{ body: DIALOG_BODY }}
      title={appealsTexts.register}
      keyboard={!dirty && !sending}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button type="primary" loading={sending} onClick={() => void submit()}>
            {t.submit}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {failure === undefined ? null : (
          <Alert type={failure.type} showIcon message={failure.text} />
        )}
        <Form layout="vertical" component="div">
          <Form.Item label={t.target} required extra={t.targetHints[target]}>
            <Radio.Group
              aria-label={t.target}
              value={target}
              disabled={sending}
              options={TARGETS.map((value) => ({
                value,
                label: appealsTexts.targets[value] ?? value,
              }))}
              onChange={(event) => {
                setTarget(event.target.value as AppealTarget);
                setKey('');
                clearLookup();
              }}
            />
          </Form.Item>
          {target === 'blocked_request' ? (
            <Form.Item label={t.by}>
              <Segmented<LookupBy>
                value={by}
                disabled={sending}
                options={[
                  { value: 'phone', label: t.byPhone },
                  { value: 'user', label: t.byUser },
                  { value: 'request', label: t.byRequest },
                ]}
                onChange={(value) => {
                  setBy(value);
                  setKey('');
                  clearLookup();
                }}
              />
            </Form.Item>
          ) : null}
          <Form.Item
            label={label}
            htmlFor={keyId}
            required
            style={{ marginBottom: 0 }}
            {...(targetError === undefined
              ? {}
              : { validateStatus: 'error' as const, help: targetError })}
          >
            <Space.Compact block>
              <Input
                id={keyId}
                autoComplete="off"
                value={key}
                disabled={sending}
                placeholder={placeholder}
                onChange={(event) => {
                  setKey(event.target.value);
                  clearLookup();
                }}
                onPressEnter={() => {
                  if (looksUp) void find();
                }}
              />
              {looksUp ? (
                <Button loading={finding} disabled={sending} onClick={() => void find()}>
                  {t.find}
                </Button>
              ) : null}
            </Space.Compact>
          </Form.Item>
        </Form>
        {found === undefined ? null : (
          <Results
            found={found}
            picked={picked}
            disabled={sending}
            reading={finding}
            onPick={pick}
            onPage={(page) => void find(page)}
            onOpen={onRegistered}
          />
        )}
        <Form layout="vertical" component="div">
          <Form.Item
            label={t.content}
            htmlFor={`${keyId}-content`}
            required
            style={{ marginBottom: 0 }}
            {...(problems.content === undefined
              ? {}
              : { validateStatus: 'error' as const, help: problems.content })}
          >
            <Input.TextArea
              id={`${keyId}-content`}
              rows={4}
              value={content}
              disabled={sending}
              placeholder={t.contentPlaceholder}
              onChange={(event) => {
                setContent(event.target.value);
                setProblems(({ target: a, reason: r }) => ({
                  ...(a === undefined ? {} : { target: a }),
                  ...(r === undefined ? {} : { reason: r }),
                }));
              }}
            />
          </Form.Item>
        </Form>
        <NoteField
          label={t.reason}
          required
          placeholder={t.reasonPlaceholder}
          value={reason}
          max={NOTE_MAX}
          count={noteLength}
          error={problems.reason}
          disabled={sending}
          onChange={(value) => {
            setReason(value);
            setProblems(({ target: a, content: c }) => ({
              ...(a === undefined ? {} : { target: a }),
              ...(c === undefined ? {} : { content: c }),
            }));
          }}
        />
      </Flex>
    </Modal>
  );
}

function Results({
  found,
  picked,
  disabled,
  reading,
  onPick,
  onPage,
  onOpen,
}: {
  readonly found: Found;
  readonly picked: string | undefined;
  readonly disabled: boolean;
  readonly reading: boolean;
  readonly onPick: (id: string) => void;
  readonly onPage: (page: number) => void;
  readonly onOpen: (appealId: string) => void;
}): ReactElement {
  const { total, page } = found.page;
  if (total === 0) return <Typography.Text type="secondary">{t.foundNone}</Typography.Text>;
  const paging = {
    loading: reading,
    pagination: {
      current: page,
      total,
      pageSize: LOOKUP_SIZE,
      hideOnSinglePage: true,
      showSizeChanger: false,
      disabled,
    },
    onChange: ({ current }: TablePaginationConfig) => {
      if (current !== undefined && current !== page) onPage(current);
    },
  } as const;
  const pick = (id: string, name: string): ReactNode => (
    <Radio
      checked={picked === id}
      disabled={disabled}
      aria-label={`${t.pick} ${name}`}
      onChange={() => onPick(id)}
    />
  );
  const f = appealsTexts.detail.fields;
  const orderColumns: TableColumnsType<OrderRow> = [
    { key: 'pick', width: 48, render: (_, row) => pick(row.order_id, row.sub_order_id) },
    {
      key: 'no',
      title: t.orderColumns.no,
      width: 208,
      render: (_, row) => <IdText value={row.sub_order_id} full copyable={false} />,
    },
    {
      key: 'platform',
      title: t.orderColumns.platform,
      width: 88,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'title',
      title: t.orderColumns.title,
      ellipsis: true,
      render: (_, row) => row.title ?? appealsTexts.dash,
    },
    {
      key: 'status',
      title: t.orderColumns.status,
      width: 112,
      render: (_, row) => rebateStatusLabel(row.rebate_status),
    },
  ];
  const requestColumns: TableColumnsType<BlockedRequest> = [
    {
      key: 'pick',
      width: 48,
      render: (_, row) =>
        row.processing_appeal_id === null
          ? pick(row.blocked_request_id, row.blocked_request_id)
          : null,
    },
    {
      key: 'no',
      title: t.byRequest,
      width: 152,
      render: (_, row) => <IdText value={row.blocked_request_id} full copyable={false} />,
    },
    { key: 'type', title: f.requestType, render: (_, row) => requestTypeLabel(row.request_type) },
    { key: 'phone', title: f.phone, render: (_, row) => row.phone_masked ?? appealsTexts.dash },
    { key: 'at', title: f.blockedAt, width: 144, render: (_, row) => beijingTime(row.blocked_at) },
    { key: 'cause', title: f.cause, render: (_, row) => causeLabel(row) },
    {
      key: 'amount',
      title: f.amount,
      render: (_, row) => <MoneyText fen={fenOrMissing(row.amount_fen)} />,
    },
    {
      key: 'appeal',
      width: 96,
      render: (_, { processing_appeal_id: open }) =>
        open === null ? null : (
          <Button
            type="link"
            size="small"
            title={t.alreadyProcessing}
            disabled={disabled}
            onClick={() => onOpen(open)}
          >
            {t.openAppeal}
          </Button>
        ),
    },
  ];
  return (
    <Flex vertical gap={8}>
      {found.kind === 'orders' ? (
        <Table<OrderRow>
          size="small"
          rowKey="order_id"
          columns={orderColumns}
          dataSource={found.page.items}
          {...paging}
        />
      ) : (
        <Table<BlockedRequest>
          size="small"
          rowKey="blocked_request_id"
          columns={requestColumns}
          dataSource={found.page.items}
          {...paging}
        />
      )}
    </Flex>
  );
}
