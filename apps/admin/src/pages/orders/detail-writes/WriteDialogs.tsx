// Dialogs of the order detail writes (F1-07ee). Each one is mounted only while open (unmounted on
// close, nothing kept between openings) and sends through useOrderWrite: the body carries the
// row_version of the shown detail (expected_row_version), or, for 【指定归属】, what the operator
// saw of the attribution (expected_user_id null, expected_locked = flags.locked). While a result
// is unknown the dialog cannot be closed (no 【取消】, close button or Esc) and its inputs stay
// locked. Nothing of a body is kept once the dialog is unmounted (no form is ever restored); while
// the shown detail has a status this console does not know (`suspended`, BR-TEXT-05) the dialog
// stays mounted with its inputs but shows nothing and sends nothing: only the page's
// result-unknown prompt is visible, and the dialog comes back with the same body and value only
// after a reread shows known statuses again. Notes and reasons are checked and sent after
// trimming (sentText).
import {
  Alert,
  Button,
  Descriptions,
  Flex,
  Form,
  Input,
  Modal,
  Radio,
  type DescriptionsProps,
} from 'antd';
import { useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  useDiscard,
  useRevealNotices,
} from '../../../components/dialog/index.ts';
import { IdText } from '../../../components/id-text/index.ts';
import type { MarkerClock } from '../../../components/unknown-marker/index.ts';
import type { AccessControl } from '../../../providers/access-control/index.ts';
import { codePointLength } from '../../../text-length.ts';
import { ordersTexts } from '../../../texts/orders.ts';
import { money, userText, type OrderDetail } from '../model.ts';
import { CodeName, NamedCode } from '../parts.tsx';
import {
  ASSIGN_REASON_LIMIT,
  NONE,
  NOTE_LIMIT,
  STAFF_HOLD_REASONS,
  USER_ID,
  assignReasonValid,
  derivedHoldReason,
  dialogClosable,
  noteValid,
  sentText,
  subReasonName,
  subReasonsOf,
  writeUrl,
  type AssignBody,
  type HoldBody,
  type ReasonSubChoice,
  type ReasonSubBody,
  type StaffHoldReason,
  type UnholdBody,
} from './model.ts';
import { useOrderWrite, type OrderWrite, type WriteDone } from './useOrderWrite.tsx';

const w = ordersTexts.writes;
// antd's Radio.Group takes a role but does not type it; without one its name is not read out.
const RADIO_GROUP = { role: 'radiogroup' } as const;

export interface DialogProps {
  readonly order: OrderDetail;
  readonly onDone: (done: WriteDone) => void;
  /** Closed by the operator (only while editing; never while a result is unknown). */
  readonly onClose: () => void;
  /** The console clock of the result-unknown marker. */
  readonly clock: MarkerClock;
  /** The shown detail has a status this console does not know: show nothing, send nothing. */
  readonly suspended: boolean;
}

type Items = NonNullable<DescriptionsProps['items']>;

const LABEL_WIDTH = 72;

function WriteModal<B>(props: {
  readonly title: string;
  readonly submitText: string;
  /** The write stops something. */
  readonly danger?: boolean | undefined;
  readonly order: OrderDetail;
  /** What else the write acts on, after the order's number, product and amounts. */
  readonly target?: Items | undefined;
  /** What the write does, before the fields. */
  readonly consequence: string;
  readonly write: OrderWrite<B>;
  readonly suspended: boolean;
  /** Something was entered: Esc no longer closes the dialog (规划/03 §9.2), 【取消】 asks. */
  readonly filled: boolean;
  readonly onSubmit: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}): ReactElement | null {
  const { title, submitText, danger = false, order, target = [], consequence } = props;
  const { write, suspended, filled, onSubmit, onClose, children } = props;
  const notices = useRef<HTMLDivElement>(null);
  const unknown = write.phase === 'unknown';
  useRevealNotices(notices, {
    covered: suspended || write.stepUpModal !== null,
    unknown,
    error: write.error,
  });
  const closable = dialogClosable(write.phase);
  const discard = useDiscard({ dirty: filled, disabled: !closable, text: w.cancel, onClose });
  if (suspended) return null;
  const footer = (
    <Flex justify="flex-end" gap={8} wrap>
      {discard.button}
      {unknown ? (
        <Button type="primary" onClick={write.retry}>
          {w.retry}
        </Button>
      ) : null}
      <Button
        type={unknown ? 'default' : 'primary'}
        danger={danger}
        disabled={write.locked}
        loading={write.phase === 'sending'}
        onClick={onSubmit}
      >
        {submitText}
      </Button>
    </Flex>
  );
  // While the 动态码 dialog is open this dialog is taken down (its inputs live in the caller's
  // state and come back unchanged): one dialog at a time, so the accessible name and the focus
  // belong to the 动态码 dialog only (same as the unions / risk-state pages).
  if (write.stepUpModal !== null) return write.stepUpModal;
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={title}
      footer={footer}
      closable={closable}
      keyboard={closable && !filled}
      onCancel={discard.close}
    >
      <Flex vertical gap={16}>
        <Descriptions
          column={1}
          size="small"
          colon={false}
          styles={{ label: { width: LABEL_WIDTH, flex: 'none' } }}
          items={[
            {
              key: 'orderNo',
              label: w.target.orderNo,
              children: <IdText value={order.sub_order_id} full copyable={false} />,
            },
            { key: 'product', label: w.target.product, children: order.title ?? ordersTexts.dash },
            {
              key: 'payAmount',
              label: w.target.payAmount,
              children: money(order.pay_amount_fen),
            },
            {
              key: 'commission',
              label: w.target.commission,
              children: money(order.est_commission_fen),
            },
            ...target,
          ]}
        />
        <Alert type="warning" showIcon message={consequence} />
        <Form layout="vertical" component="div">
          <Flex vertical gap={16}>
            {children}
          </Flex>
        </Form>
        {unknown || write.error !== undefined ? (
          <div ref={notices}>
            {unknown ? <Alert type="warning" showIcon message={w.result.unknown} /> : null}
            {write.error === undefined ? null : (
              <Alert type="error" showIcon message={write.error} />
            )}
          </div>
        ) : null}
      </Flex>
    </Modal>
  );
}

/** For fields without a character count, which antd draws in the margin below its field. */
const FIELD = { marginBottom: 0 } as const;

function NoteField(props: {
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly locked: boolean;
  readonly invalid: boolean;
}): ReactElement {
  const id = useId();
  const h = w.hold;
  return (
    <Form.Item
      label={h.note}
      htmlFor={id}
      required
      validateStatus={props.invalid ? 'error' : ''}
      help={props.invalid ? h.noteRequired : undefined}
    >
      <Input.TextArea
        id={id}
        value={props.value}
        disabled={props.locked}
        placeholder={h.notePlaceholder}
        autoSize={{ minRows: 3, maxRows: 6 }}
        count={{ show: true, max: NOTE_LIMIT, strategy: codePointLength }}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </Form.Item>
  );
}

/** 【暂停结算】 / 【恢复结算】: reason (derived from the points for a hold when it can be) and note. */
export function HoldDialog(
  props: DialogProps & {
    readonly mode: 'hold' | 'unhold';
    readonly access: AccessControl;
  },
): ReactElement | null {
  const { order, mode, access, onDone, onClose, clock, suspended } = props;
  const h = w.hold;
  const title = mode === 'hold' ? w.entries.hold : w.entries.unhold;
  const derived = mode === 'hold' ? derivedHoldReason(access) : undefined;
  const [reason, setReason] = useState<StaffHoldReason>();
  const [note, setNote] = useState('');
  const [tried, setTried] = useState(false);
  const write = useOrderWrite<HoldBody | UnholdBody>({
    url: writeUrl(order, mode),
    operation: title,
    onDone,
    orderId: order.order_id,
    clock,
    blocked: suspended,
  });
  const chosen = derived ?? reason;
  const noteOk = noteValid(note);

  const submit = () => {
    setTried(true);
    if (chosen === undefined || !noteOk) return;
    write.submit({
      reason_code: chosen,
      note: sentText(note),
      expected_row_version: order.row_version,
    });
  };

  return (
    <WriteModal
      title={title}
      submitText={mode === 'hold' ? w.submit.hold : w.submit.unhold}
      danger={mode === 'hold'}
      order={order}
      consequence={mode === 'hold' ? h.holdIntro : h.unholdIntro}
      target={
        derived === undefined
          ? []
          : [
              {
                key: 'reason',
                label: h.holdReason,
                children: <CodeName kind="order_hold_reason" code={derived} codeShown={false} />,
              },
            ]
      }
      write={write}
      suspended={suspended}
      filled={reason !== undefined || note !== ''}
      onSubmit={submit}
      onClose={onClose}
    >
      {derived === undefined ? (
        <Form.Item
          style={FIELD}
          label={mode === 'hold' ? h.holdReason : h.unholdReason}
          required
          validateStatus={tried && reason === undefined ? 'error' : ''}
          help={tried && reason === undefined ? h.reasonRequired : undefined}
        >
          <Radio.Group
            {...RADIO_GROUP}
            aria-label={mode === 'hold' ? h.holdReason : h.unholdReason}
            value={reason}
            disabled={write.locked}
            options={STAFF_HOLD_REASONS.map((code) => ({
              value: code,
              label: <CodeName kind="order_hold_reason" code={code} codeShown={false} />,
            }))}
            onChange={(event) => setReason(event.target.value as StaffHoldReason)}
          />
        </Form.Item>
      ) : null}
      <NoteField value={note} onChange={setNote} locked={write.locked} invalid={tried && !noteOk} />
    </WriteModal>
  );
}

/** 【原因细分】: one sub-reason of the order's reason (the contract groups) or 「无」 (none). */
export function ReasonSubDialog(props: DialogProps): ReactElement | null {
  const { order, onDone, onClose, clock, suspended } = props;
  const s = w.reasonSub;
  const subs = subReasonsOf(order.reason);
  const current = order.reason_sub ?? null;
  const saved = current === null ? NONE : subs.find((sub) => sub === current);
  const [value, setValue] = useState<ReasonSubChoice | undefined>(saved);
  const [tried, setTried] = useState(false);
  const write = useOrderWrite<ReasonSubBody>({
    url: writeUrl(order, 'reason-sub'),
    operation: w.entries.reasonSub,
    onDone,
    orderId: order.order_id,
    clock,
    blocked: suspended,
  });

  const submit = () => {
    setTried(true);
    if (value === undefined) return;
    write.submit({ reason_sub: value, expected_row_version: order.row_version });
  };

  return (
    <WriteModal
      title={w.entries.reasonSub}
      submitText={w.submit.reasonSub}
      order={order}
      consequence={s.intro}
      target={[
        {
          key: 'reason',
          label: s.current,
          children:
            order.reason === null ? (
              ordersTexts.dash
            ) : (
              <NamedCode
                name={userText('order_reason', order.reason)}
                code={order.reason}
                codeShown={false}
              />
            ),
        },
      ]}
      write={write}
      suspended={suspended}
      filled={value !== saved}
      onSubmit={submit}
      onClose={onClose}
    >
      <Form.Item
        style={FIELD}
        label={s.field}
        required
        validateStatus={tried && value === undefined ? 'error' : ''}
        help={tried && value === undefined ? w.hold.reasonRequired : undefined}
      >
        <Radio.Group
          {...RADIO_GROUP}
          aria-label={s.field}
          value={value}
          disabled={write.locked}
          options={[
            ...subs.map((sub) => ({
              value: sub,
              label: <NamedCode name={subReasonName(sub)} code={sub} codeShown={false} />,
            })),
            { value: NONE, label: s.none },
          ]}
          onChange={(event) => setValue(event.target.value as ReasonSubChoice)}
        />
      </Form.Item>
    </WriteModal>
  );
}

/** 【指定归属】 of an unattributed order: target UID and reason; totp step-up only on 10003. */
export function AssignDialog(props: DialogProps): ReactElement | null {
  const { order, onDone, onClose, clock, suspended } = props;
  const a = w.assign;
  const userId = useId();
  const reasonId = useId();
  const [user, setUser] = useState('');
  const [reason, setReason] = useState('');
  const [tried, setTried] = useState(false);
  const write = useOrderWrite<AssignBody>({
    url: writeUrl(order, 'reassign'),
    operation: a.stepUpOperation,
    onDone,
    orderId: order.order_id,
    clock,
    blocked: suspended,
  });
  const userValid = USER_ID.test(user.trim());
  const reasonValid = assignReasonValid(reason);

  const submit = () => {
    setTried(true);
    if (!userValid || !reasonValid) return;
    write.submit({
      user_id: user.trim(),
      expected_user_id: null,
      expected_locked: order.flags.locked,
      reason: sentText(reason),
    });
  };

  return (
    <WriteModal
      title={w.entries.assign}
      submitText={w.submit.assign}
      order={order}
      consequence={a.intro}
      write={write}
      suspended={suspended}
      filled={user !== '' || reason !== ''}
      onSubmit={submit}
      onClose={onClose}
    >
      <Form.Item
        style={FIELD}
        label={a.user}
        htmlFor={userId}
        required
        validateStatus={tried && !userValid ? 'error' : ''}
        help={tried && !userValid ? a.userInvalid : undefined}
      >
        <Input
          id={userId}
          value={user}
          disabled={write.locked}
          placeholder={a.userPlaceholder}
          autoComplete="off"
          onChange={(event) => setUser(event.target.value)}
        />
      </Form.Item>
      <Form.Item
        label={a.reason}
        htmlFor={reasonId}
        required
        validateStatus={tried && !reasonValid ? 'error' : ''}
        help={tried && !reasonValid ? a.reasonInvalid : undefined}
      >
        <Input.TextArea
          id={reasonId}
          value={reason}
          disabled={write.locked}
          placeholder={a.reasonPlaceholder}
          autoSize={{ minRows: 3, maxRows: 6 }}
          count={{ show: true, max: ASSIGN_REASON_LIMIT, strategy: codePointLength }}
          onChange={(event) => setReason(event.target.value)}
        />
      </Form.Item>
    </WriteModal>
  );
}
