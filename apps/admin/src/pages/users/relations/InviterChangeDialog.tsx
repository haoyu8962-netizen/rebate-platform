// 【改上级】对话框（design-hifi AdmUserInviterChangeOk / AdmUserInviterChange；adminChangeInviter，
// 权限点 user.inviter）：改为新上级（填 UID）或解绑（inviter_user_id = null），填原因 → 动态码 →
// 一次 POST /admin/v1/users/{user_id}/inviter；成功后用返回的用户详情刷新页面并关闭。
// 卸载式（DSX-107）：父组件只在打开时渲染，每次打开都是一张空白表单。
// 30409：对话框只给不可改的说明、没有提交按钮，关闭再开仍是说明（父组件保存）；30401 / 30403 提示在新上级输入
// 旁并保留输入；网络 / 服务异常用 message.error，按钮上方也留一条，输入保留。
import { Alert, Button, Flex, Form, Input, Modal, Radio, message, theme } from 'antd';
import { useId, useState, type ReactElement, type ReactNode } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../../components/dialog/index.ts';
import { StepUpModal } from '../../../components/step-up/index.ts';
import { AdminApiError } from '../../../providers/data/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import {
  DialogFooter,
  FailureNotice,
  ReasonField,
  Summary,
  failureOf,
  fieldsOf,
  reasonError,
  type WriteFailure,
} from './parts.tsx';
import type { InviterChangeDialogProps } from './types.ts';
import { useVerifiedWrite } from './useVerifiedWrite.ts';

const t = usersTexts.relations;
const USERS_URL = '/admin/v1/users';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const LOCKED = 30409;
const UNAVAILABLE = 30401;
const CONFLICT = 30403;
// antd's Radio.Group takes a role but does not type it; without one its name is not read out.
const RADIO_GROUP = { role: 'radiogroup' } as const;

type Mode = 'set' | 'remove';

interface InviterPayload {
  readonly inviter_user_id: string | null;
  readonly reason: string;
}

export function InviterChangeDialog({
  user,
  onClose,
  onUserChange,
  locked,
  onLocked,
}: InviterChangeDialogProps): ReactElement {
  const { token } = theme.useToken();
  const [notice, contextHolder] = message.useMessage();
  const inviterId = useId();
  const reasonId = useId();
  const [mode, setMode] = useState<Mode>('set');
  const [inviter, setInviter] = useState('');
  const [reason, setReason] = useState('');
  const [inviterError, setInviterError] = useState<string>();
  const [reasonFieldError, setReasonFieldError] = useState<string>();
  const [failure, setFailure] = useState<WriteFailure>();
  const [pending, setPending] = useState<InviterPayload>();

  const write = useVerifiedWrite<InviterPayload>({
    url: `${USERS_URL}/${encodeURIComponent(user.user_id)}/inviter`,
    onSaved: (next) => {
      onUserChange(next);
      onClose();
    },
    onFailed: (cause) => {
      const code = cause instanceof AdminApiError ? cause.code : undefined;
      if (code === LOCKED) {
        // 30409 是目标用户自身的状态：由父组件保存，本次详情里关闭再开仍只给说明。
        onLocked();
        return;
      }
      if (code === UNAVAILABLE) {
        setInviterError(t.errors.inviterUnavailable);
        return;
      }
      if (code === CONFLICT) {
        setInviterError(t.errors.inviterConflict);
        return;
      }
      const fields = fieldsOf(cause);
      if (fields.includes('reason')) {
        setReasonFieldError(t.errors.invalid);
        return;
      }
      if (fields.includes('inviter_user_id')) {
        setInviterError(t.errors.invalid);
        return;
      }
      const next = failureOf(cause);
      setFailure(next);
      void notice.error(next.text);
    },
  });

  const busy = write.phase !== 'idle';

  const submit = () => {
    if (busy || locked) return;
    const value = inviter.trim();
    let nextInviterError: string | undefined;
    if (mode === 'set')
      nextInviterError =
        value === '' ? t.inviter.empty : UUID.test(value) ? undefined : t.inviter.malformed;
    const nextReasonError = reasonError(reason);
    setInviterError(nextInviterError);
    setReasonFieldError(nextReasonError);
    setFailure(undefined);
    if (nextInviterError !== undefined || nextReasonError !== undefined) return;
    const payload: InviterPayload = {
      inviter_user_id: mode === 'set' ? value : null,
      reason,
    };
    setPending(payload);
    write.start(payload);
  };

  // 结果未知后内容已经发出，直接关闭；又改过才问。
  const discard = useDiscard({
    dirty: !locked && (mode !== 'set' || inviter.trim() !== '' || reason !== ''),
    unanswered: failure?.unknown === true,
    content: JSON.stringify([mode, inviter, reason]),
    disabled: busy,
    text: t.cancel,
    onClose,
  });

  const current = user.inviter_user_id;
  const code = { fontFamily: token.fontFamilyCode } as const;
  const summary = (
    <Summary
      items={[
        { key: 'nickname', label: t.nickname, value: user.nickname },
        { key: 'uid', label: t.uid, value: <span style={code}>{user.user_id}</span> },
        {
          key: 'inviter',
          label: t.currentInviter,
          value: current === null ? t.noInviter : <span style={code}>{current}</span>,
        },
      ]}
    />
  );

  let body: ReactNode;
  let footer: ReactNode;
  if (locked) {
    body = (
      <Flex vertical gap={16}>
        {summary}
        <Alert
          type="error"
          showIcon
          message={t.inviter.lockedTitle(t.errors.inviterLocked)}
          description={t.inviter.lockedDetail}
        />
      </Flex>
    );
    footer = (
      <Flex justify="end">
        <Button onClick={onClose}>{t.close}</Button>
      </Flex>
    );
  } else {
    body = (
      <Form layout="vertical" component={false}>
        <Flex vertical gap={16}>
          {summary}
          <Alert
            type="warning"
            showIcon
            message={mode === 'set' ? t.inviter.note : t.inviter.removeNote}
          />
          <Radio.Group
            {...RADIO_GROUP}
            aria-label={t.changeInviter}
            value={mode}
            disabled={busy}
            onChange={(event) => {
              setMode(event.target.value as Mode);
              setInviterError(undefined);
            }}
          >
            <Radio value="set">{t.inviter.modeSet}</Radio>
            <Radio value="remove">{t.inviter.modeRemove}</Radio>
          </Radio.Group>
          {mode === 'set' ? (
            <Form.Item
              label={t.inviter.label}
              htmlFor={inviterId}
              required
              validateStatus={inviterError === undefined ? '' : 'error'}
              help={inviterError}
              style={{ marginBottom: 0 }}
            >
              <Input
                id={inviterId}
                value={inviter}
                disabled={busy}
                aria-required
                autoComplete="off"
                spellCheck={false}
                placeholder={t.inviter.placeholder}
                style={code}
                onChange={(event) => {
                  setInviter(event.target.value);
                  setInviterError(undefined);
                }}
              />
            </Form.Item>
          ) : null}
          <ReasonField
            id={reasonId}
            value={reason}
            error={reasonFieldError}
            disabled={busy}
            onChange={(value) => {
              setReason(value);
              if (reasonFieldError !== undefined) setReasonFieldError(reasonError(value));
            }}
          />
          {failure === undefined ? null : <FailureNotice failure={failure} />}
        </Flex>
      </Form>
    );
    footer = <DialogFooter busy={busy} cancel={discard.button} onSubmit={submit} />;
  }

  const target = pending?.inviter_user_id;
  return (
    <>
      {contextHolder}
      <Modal
        open
        {...DIALOG_PROPS}
        width={DIALOG.form}
        styles={{ body: DIALOG_BODY }}
        title={t.inviter.title}
        keyboard={!busy}
        closable={!busy}
        // Esc 按 AC-DSX-51a-RELATIONS#1 直接关闭；右上角与【取消】先问。
        onCancel={(event) => (event.type === 'keydown' ? onClose() : discard.close())}
        footer={footer}
      >
        {body}
      </Modal>
      <StepUpModal
        open={write.phase === 'verify'}
        tier="totp"
        operation={t.inviter.title}
        details={[
          t.stepUpUser(user.user_id),
          ...(pending === undefined
            ? []
            : [t.inviter.change(current ?? t.noInviter, target ?? t.inviter.removed)]),
          ...(write.again ? [t.stepUpAgain] : []),
        ]}
        onSubmit={write.verify}
        onClose={write.cancel}
        onVerified={write.onVerified}
      />
    </>
  );
}
