// 【个人信息副本】抽屉（adminListUserDataExports）与【登记副本】（adminCreateUserDataExport）：权限点
// user.data_export，不需要二次验证。列表只有状态与时刻，没有链接、提取码和密码。
import type { Schema } from '@couli/contracts-ts';
import { Button, Flex, Form, Radio, Tag, Typography, type TableColumnsType } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { StatusTag, type StatusMapping } from '../../../components/status-tag/index.ts';
import { plannedButtonProps, usePlanned } from '../../../components/planned/index.ts';
import { ROW_ACTION, timeColumn } from '../../../components/table-preset/index.ts';
import { useMarkerAccount, type MarkerClock } from '../../../components/unknown-marker/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import { beijingTime } from '../model.ts';
import {
  ReasonField,
  Summary,
  fieldsOf,
  reasonError,
  type WriteFailure,
} from '../relations/parts.tsx';
import { CopyDownloadDialog } from './CopyDownloadDialog.tsx';
import type { AssistDrawerProps } from './DevicesDrawer.tsx';
import { ListDrawer } from './ListDrawer.tsx';
import {
  codeOf,
  commonFailure,
  copyDeliveryName,
  copyStatusName,
  reasonOf,
  refusal,
} from './model.ts';
import { usePagedList } from './usePagedList.ts';
import { useReturnFocus } from './useReturnFocus.ts';
import { useWrite } from './useWrite.ts';
import { WriteDialog } from './WriteDialog.tsx';

const t = usersTexts.assist.copies;

type Copy = Schema<'AdminUserDataExport'>;
type Payload = Schema<'AdminUserDataExportCreateRequest'>;

const STATUS = {
  pending: { label: copyStatusName('pending'), color: 'default' },
  running: { label: copyStatusName('running'), color: 'processing' },
  ready: { label: copyStatusName('ready'), color: 'warning' },
  delivered: { label: copyStatusName('delivered'), color: 'success' },
  failed: { label: copyStatusName('failed'), color: 'error' },
  expired: { label: copyStatusName('expired'), color: 'default' },
  cancelled: { label: copyStatusName('cancelled'), color: 'default' },
} satisfies StatusMapping;

/** setTimeout 只收 32 位毫秒；更远的时刻到点前再排一次。 */
const MAX_TIMER_MS = 2_147_483_647;

/** 这一页里 `now` 之后最近的一个到期或最迟交付时刻：到时超期标签与下载入口要跟着变。 */
function nextChange(items: readonly Copy[], now: number): number | undefined {
  const moments = items
    .flatMap((copy) => [copy.expires_at, copy.due_at])
    .map((at) => (at === null ? Number.NaN : Date.parse(at)))
    .filter((at) => at > now);
  return moments.length === 0 ? undefined : Math.min(...moments);
}

/** 还没交付而最迟交付时刻已过（失败与过期后要重新登记，时限不变）。 */
function overdue(copy: Copy, now: number): boolean {
  return (
    copy.delivered_at === null && copy.status !== 'cancelled' && Date.parse(copy.due_at) <= now
  );
}

/** 企业微信会话交付、已生成且没过期的才能下载（服务端仍会再判）。 */
function downloadable(copy: Copy, now: number): boolean {
  return (
    copy.delivery === 'wecom_session' &&
    (copy.status === 'ready' || copy.status === 'delivered') &&
    copy.expires_at !== null &&
    Date.parse(copy.expires_at) > now
  );
}

export interface CopiesDrawerProps extends AssistDrawerProps {
  /** 持 pii.reveal_phone（下载还要求 user.data_export，抽屉本身已要求）。 */
  readonly canDownload: boolean;
  readonly clock: MarkerClock;
}

export function CopiesDrawer({
  user,
  notify,
  canDownload,
  clock,
  onClose,
}: CopiesDrawerProps): ReactElement {
  useReturnFocus();
  const list = usePagedList<Copy>(
    `/admin/v1/users/${encodeURIComponent(user.user_id)}/data-exports`,
  );
  const [registering, setRegistering] = useState(false);
  const [downloading, setDownloading] = useState<Copy>();
  const downloadPlanned = usePlanned('adminDownloadUserDataExport');
  const account = useMarkerAccount();
  const [tick, setTick] = useState(0);
  // 每次渲染都按注入的时钟重新判断，不停在打开抽屉的那一刻。
  const now = clock.now();
  const { items } = list;
  useEffect(() => {
    const next = nextChange(items, now);
    if (next === undefined) return;
    const timer = setTimeout(
      () => setTick((value) => value + 1),
      Math.min(Math.max(next - clock.now(), 0), MAX_TIMER_MS),
    );
    return () => clearTimeout(timer);
  }, [items, clock, now, tick]);

  const download = (copy: Copy) => {
    // 休眠后定时器会迟到：点的这一刻再判一次，过期的只更新入口。
    if (downloadable(copy, clock.now())) setDownloading(copy);
    else setTick((value) => value + 1);
  };

  const columns: TableColumnsType<Copy> = [
    {
      key: 'createdAt',
      title: t.columns.createdAt,
      ...timeColumn<Copy>(),
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'delivery',
      title: t.columns.delivery,
      width: 108,
      render: (_, row) => copyDeliveryName(row.delivery),
    },
    {
      key: 'status',
      title: t.columns.status,
      width: 96,
      render: (_, row) => <StatusTag value={row.status} mapping={STATUS} />,
    },
    {
      key: 'dueAt',
      title: t.columns.dueAt,
      ...timeColumn<Copy>(),
      render: (_, row) => (
        <Flex vertical gap={4} align="flex-start">
          <span>{beijingTime(row.due_at)}</span>
          {overdue(row, now) ? (
            <Tag bordered={false} color="error" style={{ marginInlineEnd: 0 }}>
              {t.overdue}
            </Tag>
          ) : null}
        </Flex>
      ),
    },
    {
      key: 'expiresAt',
      title: t.columns.expiresAt,
      ...timeColumn<Copy>(),
      render: (_, row) => beijingTime(row.expires_at),
    },
    {
      key: 'requestedBy',
      title: t.columns.requestedBy,
      width: 96,
      ellipsis: true,
      render: (_, row) => row.requested_by_name ?? usersTexts.dash,
    },
    {
      key: 'result',
      title: t.columns.result,
      width: 140,
      render: (_, row) => {
        const lines = [
          row.failure_reason,
          row.delivered_at === null ? null : t.deliveredAt(beijingTime(row.delivered_at)),
          row.retry_of === null ? null : t.retried,
        ].filter((line) => line !== null);
        return lines.length === 0 ? (
          usersTexts.dash
        ) : (
          <Flex vertical>
            {lines.map((line) => (
              <Typography.Text key={line}>{line}</Typography.Text>
            ))}
          </Flex>
        );
      },
    },
  ];
  if (canDownload)
    columns.push({
      key: 'actions',
      title: t.actions,
      width: 64,
      fixed: 'right',
      render: (_, row) => {
        if (!downloadable(row, now)) return usersTexts.dash;
        // 还没读到当前账号时照常可点，由服务端判断。
        const others = account !== undefined && account !== row.requested_by;
        return (
          <Button
            {...ROW_ACTION}
            aria-label={t.download.actionName(beijingTime(row.created_at))}
            {...(others ? { disabled: true, title: t.download.notRegistrant } : {})}
            onClick={() => download(row)}
            {...plannedButtonProps(downloadPlanned)}
          >
            {t.download.action}
          </Button>
        );
      },
    });

  return (
    <>
      <ListDrawer
        name={t.name}
        empty={t.empty}
        rowKey="export_id"
        columns={columns}
        minWidth={canDownload ? 816 : 752}
        list={list}
        extra={
          <Button autoInsertSpace={false} onClick={() => setRegistering(true)}>
            {t.register}
          </Button>
        }
        onClose={onClose}
      />
      {registering ? (
        <RegisterDialog
          user={user}
          notify={notify}
          onClose={() => setRegistering(false)}
          onStale={list.restart}
        />
      ) : null}
      {downloading === undefined ? null : (
        <CopyDownloadDialog
          user={user}
          copy={downloading}
          clock={clock}
          onClose={() => setDownloading(undefined)}
          onStale={list.reload}
        />
      )}
    </>
  );
}

function RegisterDialog({
  user,
  notify,
  onClose,
  onStale,
}: AssistDrawerProps & { readonly onStale: () => void }): ReactElement {
  useReturnFocus();
  const loginId = useId();
  const smsId = useId();
  const reasonId = useId();
  // 两问都没有默认值：由客服向用户确认后选。
  const [login, setLogin] = useState<boolean>();
  const [sms, setSms] = useState<boolean>();
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{
    readonly login?: string | undefined;
    readonly sms?: string | undefined;
    readonly reason?: string | undefined;
  }>({});
  const [failure, setFailure] = useState<WriteFailure>();

  const write = useWrite<Payload, Schema<'AdminUserDataExportCreateResult'>>({
    url: `/admin/v1/users/${encodeURIComponent(user.user_id)}/data-exports`,
    method: 'post',
    onSaved: (saved) => {
      if (saved.reused) void notify.info(t.reused);
      else void notify.success(t.saved);
      onClose();
      onStale();
    },
    onFailed: (cause) => {
      const code = codeOf(cause);
      const fields = code === 20001 ? fieldsOf(cause) : [];
      const refused = reasonOf(cause);
      if (fields.includes('reason')) setErrors({ reason: usersTexts.assist.reasonRefused });
      else if (fields.includes('phone_sms_ok')) setErrors({ sms: t.noPhone });
      else if (code === 10403 && login === false && sms === false)
        setFailure(refusal(t.wecomForbidden));
      else if (code === 30419 && refused === 'delivery_undecided') setFailure(refusal(t.undecided));
      else if (code === 30419 && refused !== 'account_deleting' && refused !== 'account_deleted')
        setFailure(refusal(t.notAllowed));
      else setFailure(commonFailure(cause));
    },
  });

  const submit = () => {
    const next = {
      login: login === undefined ? t.choose : undefined,
      sms: sms === undefined ? t.choose : undefined,
      reason: reasonError(reason),
    };
    setErrors(next);
    setFailure(undefined);
    if (login === undefined || sms === undefined || next.reason !== undefined) return;
    write.send({ reason: reason.trim(), app_login_ok: login, phone_sms_ok: sms });
  };

  const question = (
    id: string,
    label: string,
    value: boolean | undefined,
    error: string | undefined,
    onPick: (value: boolean) => void,
  ) => (
    <Form.Item
      label={<span id={id}>{label}</span>}
      required
      validateStatus={error === undefined ? '' : 'error'}
      help={error}
      style={{ marginBottom: 0 }}
    >
      <Radio.Group
        aria-labelledby={id}
        value={value}
        options={[
          { label: t.yes, value: true },
          { label: t.no, value: false },
        ]}
        onChange={(event) => onPick(event.target.value as boolean)}
      />
    </Form.Item>
  );

  return (
    <WriteDialog
      title={t.dialogTitle}
      dirty={login !== undefined || sms !== undefined || reason !== ''}
      busy={write.busy}
      failure={failure}
      submitText={t.submit}
      onSubmit={submit}
      onClose={() => {
        if (failure?.unknown === true) onStale();
        onClose();
      }}
    >
      <Summary
        items={[
          { key: 'nickname', label: usersTexts.relations.nickname, value: user.nickname },
          { key: 'uid', label: usersTexts.relations.uid, value: user.user_id },
        ]}
      />
      {question(loginId, t.appLoginLabel, login, errors.login, setLogin)}
      {question(smsId, t.phoneSmsLabel, sms, errors.sms, setSms)}
      <ReasonField
        id={reasonId}
        value={reason}
        error={errors.reason}
        disabled={write.busy || failure?.unknown === true}
        onChange={setReason}
      />
    </WriteDialog>
  );
}
