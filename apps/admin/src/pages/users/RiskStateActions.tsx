// 用户详情标题行的【冻结】【解冻】（risk.freeze）与【封禁】【解封】（risk.ban）（design-hifi
// AdmUserFreeze / AdmUserUnfreeze；封禁 / 解封照同款去掉期限；契约 adminUpdateUserRiskState）：
// 确认框 → 一次 PUT …/users/{user_id}/risk-state，不带 Idempotency-Key；只有【解冻】是 sudo
// 档（BR-ID-34）：确认后先提交，服务端回 10003 才验证、带 X-Step-Up-Token 重发，其余三种不验证；body 照契约四种形态，
// expected_row_version 取详情 risk.row_version（无风控行时为 null）。成功、20902、44004 之后重新拉详情；其余失败在按钮上方说明并保留已填内容，不自动重发。
import { risk_reason_category, type RiskReasonCategory, type Schema } from '@couli/contracts-ts';
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Flex, Form, Modal, Radio, message, theme } from 'antd';
import { useId, useState, type ReactElement, type ReactNode } from 'react';
import { DayField } from '../../components/date-range/index.ts';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { errorIdOf } from '../../components/filter-card/index.ts';
import { AccountStepUpModal } from '../../components/step-up/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { codePointLength } from '../../text-length.ts';
import { usersTexts } from '../../texts/users.ts';
import { REASON_MAX, riskLabel, type UserDetail } from './model.ts';
import {
  DialogFooter,
  FailureNotice,
  ReasonField,
  Summary,
  fieldsOf,
  type WriteFailure,
} from './relations/parts.tsx';
import { useVerifiedWrite } from './relations/useVerifiedWrite.ts';
import { refreshDetail } from './UnionBindingActions.tsx';

const t = usersTexts.riskState;
const USERS_URL = '/admin/v1/users';
const FREEZE_PERMISSION = 'risk.freeze';
const BAN_PERMISSION = 'risk.ban';
// antd's Radio.Group takes a role but does not type it; without one its name is not read out.
const RADIO_GROUP = { role: 'radiogroup' } as const;

export type RiskAction = Schema<'AdminUserRiskStateAction'>;
type RiskPayload = Schema<'AdminUserRiskStateUpdateRequest'>;
type RiskRow = Schema<'AdminUserRiskState'>;
type Period = 'none' | 'until';

/** 标题行的按钮顺序（画板：冻结 / 解冻 在前，封禁 / 解封 在后）。 */
const ENTRY_SEQUENCE: readonly RiskAction[] = ['freeze', 'unfreeze', 'ban', 'unban'];

const BEIJING_OFFSET = '+08:00';

/**
 * 契约的状态规则：freeze 从 normal（冻结中再冻结改期限本页不提供）、unfreeze 只从 frozen、
 * ban 从 normal / frozen、unban 只从 banned；申诉中的用户任何操作都不提供（申诉在风控申诉页办结）。
 */
export function riskEntries(
  state: string,
  canFreeze: boolean,
  canBan: boolean,
): readonly RiskAction[] {
  const entries: RiskAction[] = [];
  if (canFreeze && state === 'normal') entries.push('freeze');
  if (canFreeze && state === 'frozen') entries.push('unfreeze');
  if (canBan && (state === 'normal' || state === 'frozen')) entries.push('ban');
  if (canBan && state === 'banned') entries.push('unban');
  return ENTRY_SEQUENCE.filter((action) => entries.includes(action));
}

/** 原因：去首尾空白后 1–200 字（AdminUserReason）；不合规时的提示写明规则。 */
function reasonProblem(reason: string): string | undefined {
  const trimmed = reason.trim();
  if (trimmed === '') return t.reasonEmpty;
  if (codePointLength(trimmed) > REASON_MAX) return t.reasonTooLong;
  return undefined;
}

/** `YYYY-MM-DD HH:mm:ss` in Beijing time as the ISO time sent, with its offset. */
export function beijingInstant(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return undefined;
  const iso = `${value.replace(' ', 'T')}${BEIJING_OFFSET}`;
  return Number.isNaN(Date.parse(iso)) ? undefined : iso;
}

function untilProblem(value: string, now: number): string | undefined {
  const iso = beijingInstant(value);
  if (iso === undefined) return t.untilEmpty;
  if (Date.parse(iso) <= now) return t.untilPast;
  return undefined;
}

function categoryName(code: string): string {
  return t.categories[code] ?? code;
}

function failureText(cause: unknown): string {
  if (cause instanceof AdminApiError && cause.code === 10403) return t.forbidden;
  if (cause instanceof AdminApiError && cause.code === 20001) {
    if (fieldsOf(cause).includes('user_id')) return t.userMissing;
    return t.invalid;
  }
  return writeOutcomeUnknown(cause) ? t.unknown : t.failed;
}

export interface RiskStateActions {
  /** 标题行的按钮组；没有可用操作时为 null。 */
  readonly buttons: ReactNode;
  /** 确认框、动态码与提示的挂载点。 */
  readonly element: ReactElement;
}

export interface RiskStateActionsOptions {
  readonly user: UserDetail | undefined;
  readonly access: AccessControl;
  readonly onUserChange: (user: UserDetail) => void;
}

export function useRiskStateActions({
  user,
  access,
  onUserChange,
}: RiskStateActionsOptions): RiskStateActions {
  const getProvider = useDataProvider();
  const [notice, contextHolder] = message.useMessage();
  const [target, setTarget] = useState<RiskAction>();
  // TODO(规划/11 §7.1): 注销中 / 已注销隐藏标题行按钮 — blocked on 契约补 deletion_status
  const entries =
    user === undefined
      ? []
      : riskEntries(user.risk.state, access.can(FREEZE_PERMISSION), access.can(BAN_PERMISSION));

  /** 静默重新拉详情（不切到加载态，提示留着）；拉取失败时提示手动刷新页面。 */
  const refresh = (userId: string): void => {
    void refreshDetail(
      () =>
        getProvider()
          .getOne<UserDetail>({ resource: 'users', id: userId })
          .then((response) => response.data),
      onUserChange,
      () => void notice.error(t.refreshFailed),
    );
  };

  const buttons =
    entries.length === 0 ? null : (
      <Flex gap={8} wrap>
        {entries.map((action) => (
          <Button
            key={action}
            autoInsertSpace={false}
            danger={action === 'ban'}
            onClick={() => {
              if (target !== undefined) return;
              setTarget(action);
            }}
          >
            {t.actions[action]}
          </Button>
        ))}
      </Flex>
    );

  const element = (
    <>
      {contextHolder}
      {target === undefined || user === undefined ? null : (
        <RiskDialog
          key={target}
          user={user}
          action={target}
          notify={notice}
          onClose={() => setTarget(undefined)}
          onSaved={(risk) => {
            onUserChange({ ...user, risk });
            refresh(user.user_id);
          }}
          onRefresh={() => refresh(user.user_id)}
        />
      )}
    </>
  );

  return { buttons, element };
}

type Notify = ReturnType<typeof message.useMessage>[0];

interface RiskDialogProps {
  readonly user: UserDetail;
  readonly action: RiskAction;
  readonly notify: Notify;
  readonly onClose: () => void;
  readonly onSaved: (risk: RiskRow) => void;
  readonly onRefresh: () => void;
}

function RiskDialog({
  user,
  action,
  notify,
  onClose,
  onSaved,
  onRefresh,
}: RiskDialogProps): ReactElement {
  const { token } = theme.useToken();
  const reasonId = useId();
  const untilId = useId();
  const categoryId = useId();
  const holds = action === 'freeze' || action === 'ban';
  /** BR-ID-34：四种操作里只有解冻要二次验证（解除提现冻结）。 */
  const verified = action === 'unfreeze';
  const [category, setCategory] = useState<RiskReasonCategory>();
  const [categoryError, setCategoryError] = useState<string>();
  const [period, setPeriod] = useState<Period>('none');
  const [until, setUntil] = useState('');
  const [untilError, setUntilError] = useState<string>();
  const [reason, setReason] = useState('');
  const [edited, setEdited] = useState(false);
  const [reasonError, setReasonError] = useState<string>();
  const [failure, setFailure] = useState<WriteFailure>();

  const write = useVerifiedWrite<RiskPayload, RiskRow>({
    url: `${USERS_URL}/${encodeURIComponent(user.user_id)}/risk-state`,
    method: 'put',
    stepUp: verified ? 'sudo' : 'none',
    onSaved: (risk) => {
      void notify.success(t.success[action]);
      onClose();
      onSaved(risk);
    },
    onFailed: (cause) => {
      if (cause instanceof AdminApiError && (cause.code === 20902 || cause.code === 44004)) {
        void notify.warning(cause.code === 20902 ? t.changed : t.notAllowed);
        onClose();
        onRefresh();
        return;
      }
      if (cause instanceof AdminApiError && cause.code === 20001) {
        const fields = fieldsOf(cause);
        if (fields.includes('reason')) {
          setReasonError(t.reasonRefused);
          return;
        }
        if (fields.includes('reason_category') && holds) {
          setCategoryError(t.categoryRefused);
          return;
        }
        if (fields.includes('frozen_until') && action === 'freeze') {
          setPeriod('until');
          setUntilError(t.untilRefused);
          return;
        }
      }
      setFailure({ unknown: writeOutcomeUnknown(cause), text: failureText(cause) });
    },
  });

  const busy = write.phase !== 'idle';
  const filled = category !== undefined || period !== 'none' || reason !== '';

  const payloadOf = (): RiskPayload | undefined => {
    const reasonIssue = reasonProblem(reason);
    const categoryIssue = holds && category === undefined ? t.categoryEmpty : undefined;
    const end = action === 'freeze' && period === 'until' ? beijingInstant(until) : undefined;
    const untilIssue =
      action === 'freeze' && period === 'until' ? untilProblem(until, Date.now()) : undefined;
    setReasonError(reasonIssue);
    setCategoryError(categoryIssue);
    setUntilError(untilIssue);
    setFailure(undefined);
    if (reasonIssue !== undefined || categoryIssue !== undefined || untilIssue !== undefined)
      return undefined;
    const base = { reason: reason.trim(), expected_row_version: user.risk.row_version };
    if (action === 'unfreeze' || action === 'unban') return { action, ...base };
    if (category === undefined) return undefined;
    if (action === 'ban') return { action, reason_category: category, ...base };
    return { action, reason_category: category, ...base, frozen_until: end ?? null };
  };

  const submit = () => {
    if (busy) return;
    setEdited(false);
    const payload = payloadOf();
    if (payload !== undefined) write.start(payload);
  };

  // 点过提交之后，再改动内容前关闭不再询问。
  const dirty =
    edited && (category !== undefined || (period === 'until' && until !== '') || reason !== '');
  const discard = useDiscard({
    dirty,
    disabled: busy,
    text: usersTexts.relations.cancel,
    onClose,
  });

  return (
    <>
      {/* 发送期间确认框留着、锁住；解冻要验证时先收起（已填内容保留），验证结束后再回来。 */}
      {write.phase === 'verify' ? null : (
        <Modal
          open
          {...DIALOG_PROPS}
          width={DIALOG.form}
          styles={{ body: DIALOG_BODY }}
          title={t.operations[action]}
          destroyOnHidden
          keyboard={!filled}
          closable={!busy}
          onCancel={discard.close}
          footer={
            <DialogFooter
              busy={busy}
              submitText={t.submits[action]}
              danger={holds}
              cancel={discard.button}
              onSubmit={submit}
            />
          }
        >
          <Form layout="vertical" component={false}>
            <Flex vertical gap={16}>
              <Summary
                items={[
                  { key: 'nickname', label: t.summary.nickname, value: user.nickname },
                  {
                    key: 'uid',
                    label: t.summary.uid,
                    value: <span style={{ fontFamily: token.fontFamilyCode }}>{user.user_id}</span>,
                  },
                  { key: 'state', label: t.summary.state, value: riskLabel(user.risk.state) },
                ]}
              />
              <Alert type={holds ? 'warning' : 'info'} showIcon message={t.consequences[action]} />
              {holds ? (
                <Form.Item
                  label={<span id={categoryId}>{t.categoryLabel}</span>}
                  required
                  validateStatus={categoryError === undefined ? '' : 'error'}
                  help={categoryError}
                  extra={t.categoryExtra}
                  style={{ marginBottom: 0 }}
                >
                  <Radio.Group
                    {...RADIO_GROUP}
                    aria-labelledby={categoryId}
                    value={category}
                    disabled={busy}
                    onChange={(event) => {
                      setCategory(event.target.value as RiskReasonCategory);
                      setEdited(true);
                      setCategoryError(undefined);
                    }}
                  >
                    <Flex gap={8} wrap>
                      {risk_reason_category.map((code) => (
                        <Radio key={code} value={code}>
                          {categoryName(code)}
                        </Radio>
                      ))}
                    </Flex>
                  </Radio.Group>
                </Form.Item>
              ) : null}
              {action === 'freeze' ? (
                <Form.Item label={t.periodLabel} required style={{ marginBottom: 0 }}>
                  <Radio.Group
                    {...RADIO_GROUP}
                    aria-label={t.periodLabel}
                    value={period}
                    disabled={busy}
                    onChange={(event) => {
                      setPeriod(event.target.value as Period);
                      setEdited(true);
                      setUntilError(undefined);
                    }}
                  >
                    <Radio value="none">{t.periodNone}</Radio>
                    <Radio value="until">{t.periodUntil}</Radio>
                  </Radio.Group>
                </Form.Item>
              ) : null}
              {action === 'freeze' && period === 'until' ? (
                <Form.Item
                  label={t.untilLabel}
                  htmlFor={untilId}
                  required
                  validateStatus={untilError === undefined ? '' : 'error'}
                  help={
                    untilError === undefined ? undefined : (
                      <span id={errorIdOf(untilId)}>{untilError}</span>
                    )
                  }
                  style={{ marginBottom: 0 }}
                >
                  <DayField
                    id={untilId}
                    showTime
                    placeholder={t.untilPlaceholder}
                    value={until}
                    disabled={busy}
                    describedBy={untilError === undefined ? undefined : errorIdOf(untilId)}
                    onChange={(value) => {
                      setUntil(value);
                      setEdited(true);
                      if (untilError !== undefined) setUntilError(untilProblem(value, Date.now()));
                    }}
                  />
                </Form.Item>
              ) : null}
              <ReasonField
                id={reasonId}
                value={reason}
                error={reasonError}
                extra={t.reasonExtra}
                disabled={busy}
                onChange={(value) => {
                  setReason(value);
                  setEdited(true);
                  if (reasonError !== undefined) setReasonError(reasonProblem(value));
                }}
              />
              {failure === undefined ? null : <FailureNotice failure={failure} />}
            </Flex>
          </Form>
        </Modal>
      )}
      {verified ? (
        <AccountStepUpModal
          open={write.phase === 'verify'}
          operation={t.operations[action]}
          details={[t.stepUpTarget(user.user_id), ...(write.again ? [t.stepUpAgain] : [])]}
          onSubmit={write.verify}
          onClose={write.cancel}
          onVerified={write.onVerified}
        />
      ) : null}
    </>
  );
}
