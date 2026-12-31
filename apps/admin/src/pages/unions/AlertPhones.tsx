// 告警手机号（画板 AdmUnionAlertPhoneAdd / AdmUnionAlertPhoneRemove，未定稿）：只显示脱敏号
// phone_masked；新增 POST、删除 DELETE ?phone_id=&expected_version=（无请求体），每次都先动态码，
// expected_version 用整组 version。20902 提示已被他人修改并重新读取，不自动重写。
import type { Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Card, Flex, Form, Input, Modal, Typography, message } from 'antd';
import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { HelpTip } from '../../components/help-tip/index.ts';
import { FirstLoad } from '../../components/list-state/index.ts';
import { ROW_ACTION } from '../../components/table-preset/index.ts';
import { useStepUpWaived } from '../../components/step-up/index.ts';
import { codePointLength } from '../../text-length.ts';
import { unionsTexts as t } from '../../texts/unions.ts';
import {
  PHONES_URL,
  REASON_MAX,
  codeOf,
  fieldsOf,
  isNetwork,
  outcomeUnknown,
  reasonOf,
  refusalType,
  type AlertPhone,
  type AlertPhones,
  fieldStatus,
  customOf,
} from './model.ts';
import type { StepUp } from './useStepUp.tsx';

type LoadStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

interface Notice {
  readonly type: 'error' | 'warning';
  readonly text: string;
}

export interface AlertPhonesBlockProps {
  readonly stepUp: StepUp;
  /** 每次读到或写成功后的整组号码；读不到为 undefined。 */
  readonly onPhones: (phones: AlertPhones | undefined) => void;
}

export function AlertPhonesBlock({ stepUp, onPhones }: AlertPhonesBlockProps): ReactElement {
  const getProvider = useDataProvider();
  const [toast, toastHolder] = message.useMessage();
  const [phones, setPhonesState] = useState<AlertPhones>();
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [notice, setNotice] = useState<Notice>();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<AlertPhone>();
  const phonesRef = useRef<AlertPhones | undefined>(undefined);
  const sequence = useRef(0);

  const setPhones = useCallback((next: AlertPhones | undefined) => {
    phonesRef.current = next;
    setPhonesState(next);
  }, []);

  useEffect(() => {
    onPhones(phones);
  }, [phones, onPhones]);

  const custom = useCallback(() => customOf(getProvider()), [getProvider]);

  const load = useCallback(() => {
    const request = ++sequence.current;
    return custom()<AlertPhones>({ url: PHONES_URL, method: 'get' }).then(
      (response) => {
        if (request !== sequence.current) return;
        setPhones(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (request !== sequence.current) return;
        setPhones(undefined);
        setStatus(codeOf(cause) === 10403 ? 'forbidden' : 'failed');
      },
    );
  }, [custom, setPhones]);

  useEffect(() => {
    void load();
    return () => {
      sequence.current += 1;
    };
  }, [load]);

  const reload = () => {
    setStatus('loading');
    void load();
  };

  /** 写成功：用响应里的整组号码替换。 */
  const applied = (next: AlertPhones, text: string) => {
    sequence.current += 1;
    setPhones(next);
    setStatus('ready');
    setNotice(undefined);
    void toast.success(text);
  };

  /** 写失败的公共处理；返回 true 表示已处理（对话框关闭）。 */
  const refused = (cause: unknown): boolean => {
    const code = codeOf(cause);
    if (code === 20902) {
      setAdding(false);
      setRemoving(undefined);
      setNotice({ type: 'warning', text: t.phones.conflict });
      void load();
      return true;
    }
    if (isNetwork(cause)) {
      // 结果未知：不重发，重新读取看服务端现在的号码。
      setAdding(false);
      setRemoving(undefined);
      setNotice({ type: 'warning', text: t.phones.unknown });
      void load();
      return true;
    }
    return false;
  };

  const add = async (phone: string, note: string, stepUpToken: string): Promise<AddOutcome> => {
    const payload: Schema<'AdminUnionAlertPhoneAddRequest'> = {
      phone,
      expected_version: phonesRef.current?.version ?? 0,
      ...(note === '' ? {} : { reason: note }),
    };
    try {
      const response = await custom()<AlertPhones>({
        url: PHONES_URL,
        method: 'post',
        payload,
        meta: { stepUpToken },
      });
      setAdding(false);
      applied(response.data, t.phones.added);
      return { kind: 'done' };
    } catch (cause) {
      const code = codeOf(cause);
      if (code === 10003) return { kind: 'again' };
      if (refused(cause)) return { kind: 'done' };
      if (code === 10403) return { kind: 'message', text: t.noPermissionAction };
      if (code === 20001) {
        const fields = fieldsOf(cause);
        if (fields.includes('phone'))
          return {
            kind: 'phone',
            text: reasonOf(cause) === 'phone_invalid' ? t.phones.phoneInvalid : t.phones.phonesFull,
          };
        if (fields.includes('reason')) return { kind: 'reason', text: t.reasonInvalid };
      }
      return { kind: 'message', text: outcomeUnknown(cause) ? t.networkUnknown : t.failed };
    }
  };

  const remove = async (target: AlertPhone, stepUpToken: string): Promise<RemoveOutcome> => {
    try {
      const response = await custom()<AlertPhones>({
        url: PHONES_URL,
        method: 'delete',
        query: {
          phone_id: target.phone_id,
          expected_version: String(phonesRef.current?.version ?? 0),
        },
        meta: { stepUpToken },
      });
      setRemoving(undefined);
      applied(response.data, t.phones.removed);
      return { kind: 'done' };
    } catch (cause) {
      const code = codeOf(cause);
      if (code === 10003) return { kind: 'again' };
      if (refused(cause)) return { kind: 'done' };
      if (code === 20001 && fieldsOf(cause).includes('phone_id')) {
        setRemoving(undefined);
        setNotice({ type: 'warning', text: t.phones.removeUnknown });
        void load();
        return { kind: 'done' };
      }
      return {
        kind: 'message',
        text:
          code === 10403
            ? t.noPermissionAction
            : outcomeUnknown(cause)
              ? t.networkUnknown
              : t.failed,
      };
    }
  };

  let content: ReactElement;
  if (status === 'loading') {
    content = <FirstLoad rows={1} />;
  } else if (status === 'forbidden') {
    content = <Typography.Text type="secondary">{t.noPermissionAction}</Typography.Text>;
  } else if (status === 'failed' || phones === undefined) {
    content = (
      <Flex align="center" gap={8}>
        <Typography.Text type="danger">{t.phones.loadFailed}</Typography.Text>
        <Button size="small" onClick={reload}>
          {t.phones.reload}
        </Button>
      </Flex>
    );
  } else if (phones.items.length === 0) {
    content = <Typography.Text type="secondary">{t.phones.empty}</Typography.Text>;
  } else {
    // Each number keeps its 【删除】 beside it instead of at the far end of a wide row.
    content = (
      <Flex wrap role="list" gap="0 var(--space-6)">
        {phones.items.map((phone) => (
          <Flex key={phone.phone_id} role="listitem" align="center" gap={8} style={{ height: 36 }}>
            <Typography.Text>{phone.phone_masked}</Typography.Text>
            <Button
              {...ROW_ACTION}
              aria-label={t.phones.removeOf(phone.phone_masked)}
              onClick={() => {
                setNotice(undefined);
                setRemoving(phone);
              }}
            >
              {t.phones.remove}
            </Button>
          </Flex>
        ))}
      </Flex>
    );
  }

  return (
    <Card
      title={
        <Flex align="center" gap={4}>
          {t.phones.title}
          <HelpTip label={t.phones.title} text={t.phones.description} />
        </Flex>
      }
      extra={
        status === 'ready' ? (
          <Button
            onClick={() => {
              setNotice(undefined);
              setAdding(true);
            }}
          >
            {t.phones.add}
          </Button>
        ) : null
      }
    >
      <Flex vertical gap={12}>
        {toastHolder}
        {notice === undefined ? null : (
          <Alert
            type={notice.type}
            showIcon
            closable
            message={notice.text}
            onClose={() => setNotice(undefined)}
          />
        )}
        {content}
      </Flex>
      {adding ? (
        <AddPhoneDialog stepUp={stepUp} onClose={() => setAdding(false)} onAdd={add} />
      ) : null}
      {removing === undefined ? null : (
        <RemovePhoneDialog
          phone={removing}
          stepUp={stepUp}
          onClose={() => setRemoving(undefined)}
          onRemove={remove}
        />
      )}
    </Card>
  );
}

type AddOutcome =
  | { readonly kind: 'done' | 'again' }
  | { readonly kind: 'phone' | 'reason' | 'message'; readonly text: string };
type RemoveOutcome =
  { readonly kind: 'done' | 'again' } | { readonly kind: 'message'; readonly text: string };

function useAlive() {
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return alive;
}

function AddPhoneDialog({
  stepUp,
  onClose,
  onAdd,
}: {
  readonly stepUp: StepUp;
  readonly onClose: () => void;
  readonly onAdd: (phone: string, note: string, stepUpToken: string) => Promise<AddOutcome>;
}): ReactElement | null {
  const phoneId = useId();
  const reasonId = useId();
  const [phone, setPhone] = useState('');
  const [reason, setReason] = useState('');
  const [phoneError, setPhoneError] = useState<string>();
  const [reasonError, setReasonError] = useState<string>();
  const [refusal, setRefusal] = useState<string>();
  const [busy, setBusy] = useState(false);
  const alive = useAlive();
  const waived = useStepUpWaived();

  const run = async (value: string, note: string, stepUpToken: string) => {
    if (!alive.current) return;
    setBusy(true);
    const outcome = await onAdd(value, note, stepUpToken);
    if (!alive.current) return;
    if (outcome.kind === 'again') {
      stepUp.ask({
        operation: t.phones.addOperation,
        again: true,
        run: (token) => void run(value, note, token),
        onCancel: () => setBusy(false),
      });
      return;
    }
    setBusy(false);
    if (outcome.kind === 'phone') setPhoneError(outcome.text);
    else if (outcome.kind === 'reason') setReasonError(outcome.text);
    else if (outcome.kind === 'message') setRefusal(outcome.text);
  };

  const submit = () => {
    if (busy) return;
    const value = phone.trim();
    const note = reason.trim();
    setRefusal(undefined);
    setPhoneError(value === '' ? t.phones.phoneRequired : undefined);
    setReasonError(codePointLength(note) > REASON_MAX ? t.reasonInvalid : undefined);
    if (value === '' || codePointLength(note) > REASON_MAX) return;
    stepUp.ask({
      operation: t.phones.addOperation,
      confirmed: true,
      run: (token) => void run(value, note, token),
    });
  };

  const filled = phone !== '' || reason !== '';
  // 结果未知后直接关闭（可能已经生效）；又改过才问。
  const discard = useDiscard({
    dirty: filled,
    unanswered: refusal === t.networkUnknown,
    content: JSON.stringify([phone, reason]),
    disabled: busy,
    text: t.cancel,
    onClose,
  });

  // 动态码对话框打开时先收起（见 StepUp.open）。
  if (stepUp.open) return null;
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.confirm}
      styles={{ body: DIALOG_BODY }}
      title={t.phones.addTitle}
      destroyOnHidden
      closable={!busy}
      keyboard={!busy && !filled}
      onCancel={discard.close}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button type="primary" disabled={busy} onClick={submit}>
            {waived ? t.phones.addSubmitWaived : t.phones.addSubmit}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={12}>
        {refusal === undefined ? null : (
          <Alert type={refusalType(refusal)} showIcon message={refusal} />
        )}
        <Form layout="vertical" component={false}>
          <Form.Item
            label={t.phones.phoneLabel}
            htmlFor={phoneId}
            required
            {...fieldStatus(phoneError)}
          >
            <Input
              id={phoneId}
              value={phone}
              inputMode="numeric"
              autoComplete="off"
              maxLength={20}
              placeholder={t.phones.phonePlaceholder}
              onChange={(event) => {
                setPhone(event.target.value);
                setPhoneError(undefined);
              }}
            />
          </Form.Item>
          <Form.Item
            label={t.reasonLabel}
            htmlFor={reasonId}
            {...fieldStatus(reasonError)}
            style={{ marginBottom: 0 }}
          >
            <Input.TextArea
              id={reasonId}
              value={reason}
              rows={2}
              placeholder={t.reasonPlaceholder}
              onChange={(event) => setReason(event.target.value)}
            />
          </Form.Item>
        </Form>
      </Flex>
    </Modal>
  );
}

function RemovePhoneDialog({
  phone,
  stepUp,
  onClose,
  onRemove,
}: {
  readonly phone: AlertPhone;
  readonly stepUp: StepUp;
  readonly onClose: () => void;
  readonly onRemove: (phone: AlertPhone, stepUpToken: string) => Promise<RemoveOutcome>;
}): ReactElement | null {
  const [refusal, setRefusal] = useState<string>();
  const [busy, setBusy] = useState(false);
  const alive = useAlive();
  const waived = useStepUpWaived();

  const run = async (stepUpToken: string) => {
    if (!alive.current) return;
    setBusy(true);
    const outcome = await onRemove(phone, stepUpToken);
    if (!alive.current) return;
    if (outcome.kind === 'again') {
      stepUp.ask({
        operation: t.phones.removeOperation(phone.phone_masked),
        again: true,
        run: (token) => void run(token),
        onCancel: () => setBusy(false),
      });
      return;
    }
    setBusy(false);
    if (outcome.kind === 'message') setRefusal(outcome.text);
  };

  const submit = () => {
    if (busy) return;
    setRefusal(undefined);
    stepUp.ask({
      operation: t.phones.removeOperation(phone.phone_masked),
      confirmed: true,
      run: (token) => void run(token),
    });
  };

  // 动态码对话框打开时先收起（见 StepUp.open）。
  if (stepUp.open) return null;
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.confirm}
      styles={{ body: DIALOG_BODY }}
      title={t.phones.removeTitle}
      destroyOnHidden
      closable={!busy}
      keyboard={!busy}
      onCancel={() => {
        if (!busy) onClose();
      }}
      footer={[
        <Button key="cancel" disabled={busy} onClick={onClose}>
          {t.cancel}
        </Button>,
        <Button key="submit" type="primary" danger disabled={busy} onClick={submit}>
          {waived ? t.phones.removeSubmitWaived : t.phones.removeSubmit}
        </Button>,
      ]}
    >
      <Flex vertical gap={12}>
        {refusal === undefined ? null : (
          <Alert type={refusalType(refusal)} showIcon message={refusal} />
        )}
        <Typography.Paragraph style={{ margin: 0 }}>
          {t.phones.removeConfirm(phone.phone_masked)}
        </Typography.Paragraph>
      </Flex>
    </Modal>
  );
}
