// 原路退款对话框（画板 AdmPayRefund / AdmPayRefundInvalid；支付单与异常收款共用）：金额按元输入、
// 经 @couli/money 转成整数分（最多两位小数，不用浮点），必选原因码（pay_refund_reason，中文名取
// 后台字典），选填备注（≤200 字）。可退金额前端先查，超出在金额旁提示、不发请求；服务端 20001
// [amount_fen] 也提示在金额旁。不弹动态码。请求由 useRefund 发出，这里只收输入、显示错误。金额合法
// 且不超过可退金额时，提交按钮左侧复述本次金额（如「本次退回 ¥0.50」），便于提交前再核对一眼；按钮
// 名保持【确认退款】。有过结果未知的提交之后内容锁定（同一请求号只能原样重发），仍可再提交或取消。
import {
  Alert,
  Button,
  ConfigProvider,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Typography,
  theme,
} from 'antd';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import {
  DIALOG,
  DIALOG_BODY,
  DIALOG_PROPS,
  useDiscard,
  useRevealNotices,
} from '../../components/dialog/index.ts';
import { codePointLength } from '../../text-length.ts';
import { payOrdersTexts } from '../../texts/pay-orders.ts';
import {
  REFUND_NOTE_MAX,
  REFUND_REASONS,
  fenToNumber,
  moneyOf,
  parseRefundAmount,
  refundReasonLabel,
  type PayRefundCreateRequest,
  type PayRefundReason,
} from './model.ts';

const t = payOrdersTexts.refund;

interface RefundValues {
  readonly amount?: string;
  readonly reason?: PayRefundReason;
  readonly note?: string;
}

export interface RefundModalProps {
  /** What is refunded (支付单 / 异常收款 and its number). */
  readonly target: string;
  /** Refundable fen as the page knows it (the server checks again). */
  readonly refundable: bigint;
  /** How the refundable amount is computed. */
  readonly refundableNote: string;
  /** An earlier dialog may have refunded already: shown first, to be checked before submitting. */
  readonly repeatWarning?: string | undefined;
  readonly sending: boolean;
  /** A submit of this dialog may have taken effect: the content stays as sent. */
  readonly locked?: boolean;
  /** Bumped each time the server refuses the amount (20001 [amount_fen]). */
  readonly amountRejected: number;
  /** Shown next to the refused amount instead of the usual text; changes only with a new refusal. */
  readonly amountRejectedText?: string | undefined;
  /** Outcome of the last submit that keeps the dialog open (20901, 40901, an unknown outcome, …). */
  readonly error: string | undefined;
  /** False after an answer that must not be resent from this dialog (20901, 10403). */
  readonly canSubmit: boolean;
  readonly onCancel: () => void;
  readonly onSubmit: (body: PayRefundCreateRequest) => void;
}

/** The amount repeated next to the submit button: a valid amount not above the refundable one, else none. */
export function refundSubmitFen(text: string | undefined, refundable: bigint): bigint | undefined {
  const fen = parseRefundAmount(text ?? '');
  return typeof fen === 'bigint' && fen > 0n && fen <= refundable ? fen : undefined;
}

export function RefundModal({
  target,
  refundable,
  refundableNote,
  repeatWarning,
  sending,
  locked = false,
  amountRejected,
  amountRejectedText = t.amountRejected,
  error,
  canSubmit,
  onCancel,
  onSubmit,
}: RefundModalProps): ReactElement {
  const { token } = theme.useToken();
  const [form] = Form.useForm<RefundValues>();
  const typed = Form.useWatch('amount', form);
  const [typedIn, setTypedIn] = useState(false);
  const content = useRef<HTMLElement>(null);
  useRevealNotices(content, { covered: false, unknown: false, error });
  // A double click must not validate (and send) twice before the page marks the dialog sending.
  const lock = useRef(false);

  useEffect(() => {
    if (amountRejected > 0) form.setFields([{ name: 'amount', errors: [amountRejectedText] }]);
  }, [amountRejected, amountRejectedText, form]);

  const checkAmount = (_: unknown, value: string | undefined): Promise<void> => {
    const fen = parseRefundAmount(value ?? '');
    if (fen === 'empty') return Promise.reject(new Error(t.amountRequired));
    if (fen === 'invalid') return Promise.reject(new Error(t.amountInvalid));
    if (fen > refundable) return Promise.reject(new Error(t.amountOver(moneyOf(refundable))));
    return Promise.resolve();
  };

  const checkNote = (_: unknown, value: string | undefined): Promise<void> =>
    codePointLength(value ?? '') > REFUND_NOTE_MAX
      ? Promise.reject(new Error(t.noteTooLong))
      : Promise.resolve();

  // What was sent with an unknown outcome, or can no longer be sent, is not input to lose.
  const filled = typedIn && !sending && !locked && canSubmit;
  // F1-13d pins it: after a refusal 【取消】 closes at once (Esc still does not).
  const dirty = filled && error === undefined;
  const discard = useDiscard({
    dirty,
    disabled: sending,
    text: t.cancel,
    onClose: onCancel,
  });

  const shownFen = refundSubmitFen(typed, refundable);

  const submit = () => {
    if (lock.current || sending || !canSubmit) return;
    lock.current = true;
    form.validateFields().then(
      (values) => {
        lock.current = false;
        const fen = parseRefundAmount(values.amount ?? '');
        if (typeof fen !== 'bigint' || values.reason === undefined) return;
        const note = (values.note ?? '').trim();
        onSubmit({
          amount_fen: fenToNumber(fen),
          reason_code: values.reason,
          ...(note === '' ? {} : { note }),
        });
      },
      () => {
        lock.current = false;
      },
    );
  };

  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={t.title}
      destroyOnHidden
      keyboard={!filled}
      onCancel={discard.close}
      footer={
        <Flex justify="end" align="center" gap={8}>
          {shownFen === undefined ? null : (
            <Typography.Text strong style={{ marginInlineEnd: 'auto' }}>
              {t.submitAmount(moneyOf(shownFen))}
            </Typography.Text>
          )}
          {discard.button}
          <Button type="primary" danger loading={sending} disabled={!canSubmit} onClick={submit}>
            {t.submit}
          </Button>
        </Flex>
      }
    >
      <Flex ref={content} vertical gap={16}>
        <Flex vertical gap={4}>
          <Typography.Text style={{ wordBreak: 'break-all' }}>{target}</Typography.Text>
          <Typography.Text strong style={{ fontVariantNumeric: 'tabular-nums' }}>
            {t.refundable} {moneyOf(refundable)}
          </Typography.Text>
          <Typography.Text type="secondary">{refundableNote}</Typography.Text>
        </Flex>
        {repeatWarning === undefined ? null : (
          <Alert role="alert" type="error" showIcon message={repeatWarning} />
        )}
        <Alert role="note" type="warning" showIcon message={t.note} />
        {/* Locked content stays readable. */}
        <ConfigProvider theme={locked ? { token: { colorTextDisabled: token.colorText } } : {}}>
          <Form<RefundValues>
            form={form}
            layout="vertical"
            disabled={sending || locked}
            requiredMark
            onValuesChange={(_, values) => {
              setTypedIn(Object.values(values).some((value) => (value ?? '').trim() !== ''));
            }}
          >
            <Form.Item
              name="amount"
              label={t.amount}
              required
              validateFirst
              rules={[{ validator: checkAmount }]}
            >
              <Input inputMode="decimal" autoComplete="off" placeholder={t.amountPlaceholder} />
            </Form.Item>
            <Form.Item
              name="reason"
              label={t.reason}
              rules={[{ required: true, message: t.reasonRequired }]}
            >
              <Select<PayRefundReason>
                virtual={false}
                placeholder={t.reasonPlaceholder}
                options={REFUND_REASONS.map((code) => ({
                  value: code,
                  label: refundReasonLabel(code),
                }))}
              />
            </Form.Item>
            <Form.Item name="note" label={t.noteLabel} rules={[{ validator: checkNote }]}>
              <Input.TextArea
                rows={3}
                showCount
                count={{ max: REFUND_NOTE_MAX, strategy: codePointLength }}
                placeholder={t.notePlaceholder}
              />
            </Form.Item>
          </Form>
        </ConfigProvider>
        {error === undefined ? null : <Alert type="error" showIcon message={error} />}
      </Flex>
    </Modal>
  );
}
