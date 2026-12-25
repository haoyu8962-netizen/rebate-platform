// 【调等级】对话框（design-hifi AdmUserLevelChange；adminChangeUserLevel，权限点 user.level）：
// 选新等级、填原因 → 动态码 → 一次 POST /admin/v1/users/{user_id}/level；成功后用返回的用户详情
// 刷新页面并关闭。20001 [level]（当前等级或已停用等级）提示在等级选择旁；网络 / 服务异常用
// message.error，按钮上方也留一条，已选等级与原因保留。卸载式（DSX-107）：父组件只在打开时渲染，
// 每次打开都是一张空白表单。
import { user_level } from '@couli/contracts-ts';
import { Alert, Flex, Form, Modal, Select, message, theme } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../../components/dialog/index.ts';
import { StepUpModal } from '../../../components/step-up/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import type { UserDetail } from '../model.ts';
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
import type { RelationChangeDialogProps } from './types.ts';
import { useVerifiedWrite } from './useVerifiedWrite.ts';

const t = usersTexts.relations;
const USERS_URL = '/admin/v1/users';

type Level = UserDetail['level'];

interface LevelPayload {
  readonly level: Level;
  readonly reason: string;
}

export function LevelChangeDialog({
  user,
  onClose,
  onUserChange,
}: RelationChangeDialogProps): ReactElement {
  const { token } = theme.useToken();
  const [notice, contextHolder] = message.useMessage();
  const levelId = useId();
  const reasonId = useId();
  const [level, setLevel] = useState<Level>();
  const [reason, setReason] = useState('');
  const [levelError, setLevelError] = useState<string>();
  const [reasonFieldError, setReasonFieldError] = useState<string>();
  const [failure, setFailure] = useState<WriteFailure>();
  const [pending, setPending] = useState<LevelPayload>();

  const write = useVerifiedWrite<LevelPayload>({
    url: `${USERS_URL}/${encodeURIComponent(user.user_id)}/level`,
    onSaved: (next) => {
      onUserChange(next);
      onClose();
    },
    onFailed: (cause) => {
      const fields = fieldsOf(cause);
      if (fields.includes('level')) {
        setLevelError(t.level.invalid(t.errors.invalid));
        return;
      }
      if (fields.includes('reason')) {
        setReasonFieldError(t.errors.invalid);
        return;
      }
      const next = failureOf(cause);
      setFailure(next);
      void notice.error(next.text);
    },
  });

  const busy = write.phase !== 'idle';

  const submit = () => {
    if (busy) return;
    const nextLevelError = level === undefined ? t.level.empty : undefined;
    const nextReasonError = reasonError(reason);
    setLevelError(nextLevelError);
    setReasonFieldError(nextReasonError);
    setFailure(undefined);
    if (level === undefined || nextLevelError !== undefined || nextReasonError !== undefined)
      return;
    const payload: LevelPayload = { level, reason };
    setPending(payload);
    write.start(payload);
  };

  // 结果未知后内容已经发出，直接关闭；又改过才问。
  const discard = useDiscard({
    dirty: level !== undefined || reason !== '',
    unanswered: failure?.unknown === true,
    content: JSON.stringify([level, reason]),
    disabled: busy,
    text: t.cancel,
    onClose,
  });

  const inviter = user.inviter_user_id;
  const code = { fontFamily: token.fontFamilyCode } as const;
  return (
    <>
      {contextHolder}
      <Modal
        open
        {...DIALOG_PROPS}
        width={DIALOG.form}
        styles={{ body: DIALOG_BODY }}
        title={t.level.title}
        keyboard={!busy}
        closable={!busy}
        // Esc 按 AC-DSX-51a-RELATIONS#2 直接关闭；右上角与【取消】先问。
        onCancel={(event) => (event.type === 'keydown' ? onClose() : discard.close())}
        footer={<DialogFooter busy={busy} cancel={discard.button} onSubmit={submit} />}
      >
        <Form layout="vertical" component={false}>
          <Flex vertical gap={16}>
            <Summary
              items={[
                { key: 'nickname', label: t.nickname, value: user.nickname },
                { key: 'uid', label: t.uid, value: <span style={code}>{user.user_id}</span> },
                { key: 'level', label: t.level.current, value: user.level },
                {
                  key: 'inviter',
                  label: t.currentInviter,
                  value: inviter === null ? t.noInviter : <span style={code}>{inviter}</span>,
                },
              ]}
            />
            <Alert type="info" showIcon message={t.level.note} />
            <Form.Item
              label={t.level.label}
              htmlFor={levelId}
              required
              validateStatus={levelError === undefined ? '' : 'error'}
              help={levelError}
              style={{ marginBottom: 0 }}
            >
              <Select<Level>
                id={levelId}
                value={level ?? null}
                placeholder={t.level.placeholder}
                disabled={busy}
                options={user_level.map((value) => ({
                  value,
                  label: value,
                  disabled: value === user.level,
                }))}
                onChange={(value) => {
                  setLevel(value);
                  setLevelError(undefined);
                }}
              />
            </Form.Item>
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
      </Modal>
      <StepUpModal
        open={write.phase === 'verify'}
        tier="totp"
        operation={t.level.title}
        details={[
          t.stepUpUser(user.user_id),
          ...(pending === undefined ? [] : [t.level.change(user.level, pending.level)]),
          ...(write.again ? [t.stepUpAgain] : []),
        ]}
        onSubmit={write.verify}
        onClose={write.cancel}
        onVerified={write.onVerified}
      />
    </>
  );
}
