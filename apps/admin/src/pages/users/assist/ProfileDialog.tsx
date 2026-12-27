// 【编辑会员信息】（adminEditUserProfile，权限点 user.phone_change，不需要二次验证）：填写 → 核对 →
// 一次 PATCH，只带填了的项。改手机号会让该用户全部设备退出登录，核对时写明。
import type { Schema } from '@couli/contracts-ts';
import { Alert, Button, Flex, Form, Input } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { usersTexts } from '../../../texts/users.ts';
import type { UserDetail } from '../model.ts';
import {
  ReasonField,
  Summary,
  fieldsOf,
  reasonError,
  type WriteFailure,
} from '../relations/parts.tsx';
import {
  NICKNAME_MAX,
  codeOf,
  commonFailure,
  maskMobile,
  mobileOf,
  nicknameLength,
  reasonOf,
  refusal,
} from './model.ts';
import type { AssistDialogProps } from './types.ts';
import { useReturnFocus } from './useReturnFocus.ts';
import { useWrite } from './useWrite.ts';
import { WriteDialog } from './WriteDialog.tsx';

const t = usersTexts.assist.profile;

type Payload = Schema<'AdminUserProfileEditRequest'>;
type Result = Schema<'AdminUserProfileEditResult'>;

interface Errors {
  readonly phone?: string | undefined;
  readonly nickname?: string | undefined;
  readonly reason?: string | undefined;
}

export function ProfileDialog({
  user,
  notify,
  onClose,
  onUserChange,
  onStale,
}: AssistDialogProps): ReactElement {
  useReturnFocus();
  const phoneId = useId();
  const nicknameId = useId();
  const reasonId = useId();
  const [phone, setPhone] = useState('');
  const [nickname, setNickname] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [failure, setFailure] = useState<WriteFailure>();
  /** 核对这一步要发出的内容；undefined 时在填写。 */
  const [checked, setChecked] = useState<Payload>();
  const [phoneShown, setPhoneShown] = useState(false);

  const backToFill = (next: Errors = {}) => {
    setChecked(undefined);
    setPhoneShown(false);
    setErrors(next);
  };

  const write = useWrite<Payload, Result>({
    url: `/admin/v1/users/${encodeURIComponent(user.user_id)}/profile`,
    method: 'patch',
    onSaved: ({ changed_fields: changed, ...next }) => {
      void notify.success(changed?.length === 0 ? t.nothingChanged : t.saved);
      onUserChange(next satisfies UserDetail);
      onClose();
    },
    onFailed: (cause) => {
      const code = codeOf(cause);
      const fields = code === 20001 ? fieldsOf(cause) : [];
      if (code === 30411) backToFill({ phone: t.phoneTaken });
      else if (code === 44001) setFailure(refusal(t.refused));
      else if (fields.includes('phone') && fields.includes('nickname')) {
        backToFill();
        setFailure(refusal(t.nothing));
      } else if (fields.includes('phone')) backToFill({ phone: t.phoneInvalid });
      else if (fields.includes('nickname'))
        backToFill({
          nickname:
            reasonOf(cause) === 'nickname_sensitive'
              ? t.nicknameSensitive
              : t.nicknameInvalid(NICKNAME_MAX),
        });
      else if (fields.includes('reason')) backToFill({ reason: usersTexts.assist.reasonRefused });
      else setFailure(commonFailure(cause));
    },
  });

  const check = () => {
    setFailure(undefined);
    const mobile = mobileOf(phone);
    const length = nicknameLength(nickname);
    const next: Errors = {
      phone: phone.trim() !== '' && mobile === undefined ? t.phoneInvalid : undefined,
      nickname: length > NICKNAME_MAX ? t.nicknameInvalid(NICKNAME_MAX) : undefined,
      reason: reasonError(reason),
    };
    setErrors(next);
    if (phone.trim() === '' && length === 0) {
      setFailure(refusal(t.nothing));
      return;
    }
    if (Object.values(next).some((error) => error !== undefined)) return;
    setChecked({
      ...(mobile === undefined ? {} : { phone: mobile }),
      ...(length === 0 ? {} : { nickname: nickname.trim() }),
      reason: reason.trim(),
    });
  };

  const submit = () => {
    if (checked === undefined) {
      check();
      return;
    }
    setFailure(undefined);
    write.send(checked);
  };

  const close = () => {
    if (failure?.unknown === true) onStale();
    onClose();
  };

  const who = [
    { key: 'nickname', label: usersTexts.relations.nickname, value: user.nickname },
    { key: 'uid', label: usersTexts.relations.uid, value: user.user_id },
  ];

  return (
    <WriteDialog
      title={usersTexts.assist.entries.profile}
      dirty={phone !== '' || nickname !== '' || reason !== ''}
      busy={write.busy}
      failure={failure}
      submitText={checked === undefined ? t.next : t.submit}
      back={
        checked === undefined ? null : (
          <Button
            autoInsertSpace={false}
            disabled={write.busy}
            onClick={() => {
              setFailure(undefined);
              backToFill();
            }}
          >
            {t.back}
          </Button>
        )
      }
      onSubmit={submit}
      onClose={close}
    >
      {checked === undefined ? (
        <>
          <Summary items={who} />
          <Form.Item
            label={t.phoneLabel}
            htmlFor={phoneId}
            validateStatus={errors.phone === undefined ? '' : 'error'}
            help={errors.phone}
            style={{ marginBottom: 0 }}
          >
            <Input
              id={phoneId}
              value={phone}
              inputMode="tel"
              autoComplete="off"
              placeholder={t.phonePlaceholder}
              onChange={(event) => setPhone(event.target.value)}
            />
          </Form.Item>
          <Form.Item
            label={t.nicknameLabel}
            htmlFor={nicknameId}
            validateStatus={errors.nickname === undefined ? '' : 'error'}
            help={errors.nickname}
            style={{ marginBottom: 0 }}
          >
            <Input
              id={nicknameId}
              value={nickname}
              autoComplete="off"
              placeholder={t.nicknamePlaceholder}
              count={{ show: true, max: NICKNAME_MAX, strategy: nicknameLength }}
              onChange={(event) => setNickname(event.target.value)}
            />
          </Form.Item>
          <ReasonField
            id={reasonId}
            value={reason}
            error={errors.reason}
            disabled={write.busy || failure?.unknown === true}
            onChange={setReason}
          />
        </>
      ) : (
        <>
          <Summary
            items={[
              ...who,
              {
                key: 'newPhone',
                label: t.phoneLabel,
                value:
                  checked.phone === undefined ? (
                    t.unchanged
                  ) : phoneShown ? (
                    checked.phone
                  ) : (
                    <Flex align="center" gap={8} wrap>
                      <span>{maskMobile(checked.phone)}</span>
                      <Button
                        type="link"
                        size="small"
                        style={{ padding: 0 }}
                        onClick={() => setPhoneShown(true)}
                      >
                        {t.showPhone}
                      </Button>
                    </Flex>
                  ),
              },
              {
                key: 'newNickname',
                label: t.nicknameLabel,
                value: checked.nickname ?? t.unchanged,
              },
              { key: 'reason', label: t.reason, value: checked.reason },
            ]}
          />
          {checked.phone === undefined ? null : (
            <Alert type="warning" showIcon message={t.phoneWarning} />
          )}
        </>
      )}
    </WriteDialog>
  );
}
