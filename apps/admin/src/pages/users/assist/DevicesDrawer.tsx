// 【登录设备】抽屉（adminListUserDevices）与行操作【记为已加验】（adminAddUserReverifiedDevice）：
// 权限点都是 user.phone_change，不需要二次验证。
import type { Schema } from '@couli/contracts-ts';
import { Alert, Button, type TableColumnsType } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { IdText } from '../../../components/id-text/index.ts';
import { StatusTag, type StatusMapping } from '../../../components/status-tag/index.ts';
import { ROW_ACTION, timeColumn } from '../../../components/table-preset/index.ts';
import { dictName } from '../../../providers/dict/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import { beijingTime, type UserDetail } from '../model.ts';
import {
  ReasonField,
  Summary,
  fieldsOf,
  reasonError,
  type WriteFailure,
} from '../relations/parts.tsx';
import { ListDrawer } from './ListDrawer.tsx';
import { codeOf, commonFailure, reasonOf, refusal } from './model.ts';
import type { Notify } from './types.ts';
import { usePagedList } from './usePagedList.ts';
import { useReturnFocus } from './useReturnFocus.ts';
import { useWrite } from './useWrite.ts';
import { WriteDialog } from './WriteDialog.tsx';

const t = usersTexts.assist.devices;

type Device = Schema<'AdminUserDevice'>;

const REVERIFIED = {
  self: { label: t.reverified.self, color: 'success' },
  admin: { label: t.reverified.admin, color: 'success' },
  none: { label: t.reverified.none, color: 'default' },
} satisfies StatusMapping;

const clientName = (platform: string): string => dictName('client_platform', platform) ?? platform;

export interface AssistDrawerProps {
  readonly user: UserDetail;
  readonly notify: Notify;
  readonly onClose: () => void;
}

export function DevicesDrawer({ user, notify, onClose }: AssistDrawerProps): ReactElement {
  useReturnFocus();
  const list = usePagedList<Device>(`/admin/v1/users/${encodeURIComponent(user.user_id)}/devices`);
  const [target, setTarget] = useState<Device>();

  const columns: TableColumnsType<Device> = [
    {
      key: 'platform',
      title: t.columns.platform,
      width: 100,
      render: (_, row) => clientName(row.platform),
    },
    { key: 'version', title: t.columns.version, dataIndex: 'app_version', width: 80 },
    {
      key: 'device',
      title: t.columns.device,
      width: 124,
      render: (_, row) => <IdText value={row.device_id} />,
    },
    {
      key: 'firstSeen',
      title: t.columns.firstSeen,
      ...timeColumn<Device>(),
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'lastSeen',
      title: t.columns.lastSeen,
      ...timeColumn<Device>(),
      render: (_, row) => beijingTime(row.last_seen_at),
    },
    {
      key: 'reverified',
      title: t.columns.reverified,
      width: 112,
      render: (_, row) => (
        <StatusTag value={row.reverified?.source ?? 'none'} mapping={REVERIFIED} />
      ),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      width: 104,
      fixed: 'right',
      render: (_, row) =>
        row.reverified === null ? (
          <Button
            {...ROW_ACTION}
            aria-label={t.addName(row.device_id)}
            onClick={() => setTarget(row)}
          >
            {t.add}
          </Button>
        ) : (
          usersTexts.dash
        ),
    },
  ];

  return (
    <>
      <ListDrawer
        name={t.name}
        empty={t.empty}
        rowKey="device_id"
        columns={columns}
        minWidth={728}
        list={list}
        onClose={onClose}
      />
      {target === undefined ? null : (
        <ReverifiedDialog
          user={user}
          device={target}
          notify={notify}
          onClose={() => setTarget(undefined)}
          onStale={list.reload}
        />
      )}
    </>
  );
}

interface ReverifiedDialogProps extends AssistDrawerProps {
  readonly device: Device;
  readonly onStale: () => void;
}

function ReverifiedDialog({
  user,
  device,
  notify,
  onClose,
  onStale,
}: ReverifiedDialogProps): ReactElement {
  useReturnFocus();
  const reasonId = useId();
  const [reason, setReason] = useState('');
  const [reasonFieldError, setReasonFieldError] = useState<string>();
  const [failure, setFailure] = useState<WriteFailure>();

  const write = useWrite<Schema<'AdminReverifiedDeviceRequest'>, Schema<'AdminReverifiedDevice'>>({
    url: `/admin/v1/users/${encodeURIComponent(user.user_id)}/reverified-devices`,
    method: 'post',
    onSaved: (saved) => {
      void notify.success(saved.created ? t.saved : t.already);
      onClose();
      onStale();
    },
    onFailed: (cause) => {
      const code = codeOf(cause);
      const fields = code === 20001 ? fieldsOf(cause) : [];
      if (fields.includes('reason')) setReasonFieldError(usersTexts.assist.reasonRefused);
      else if (fields.includes('device_id')) setFailure(refusal(t.deviceMissing));
      else if (code === 30419 && reasonOf(cause) === 'reverify_not_pending')
        setFailure(refusal(t.notPending));
      else setFailure(commonFailure(cause));
    },
  });

  const submit = () => {
    const problem = reasonError(reason);
    setReasonFieldError(problem);
    setFailure(undefined);
    if (problem === undefined) write.send({ device_id: device.device_id, reason: reason.trim() });
  };

  return (
    <WriteDialog
      title={t.add}
      dirty={reason !== ''}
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
          { key: 'uid', label: usersTexts.relations.uid, value: user.user_id },
          {
            key: 'platform',
            label: t.columns.platform,
            value: `${clientName(device.platform)} ${device.app_version}`,
          },
          { key: 'device', label: t.columns.device, value: device.device_id },
          { key: 'lastSeen', label: t.columns.lastSeen, value: beijingTime(device.last_seen_at) },
        ]}
      />
      <Alert type="info" showIcon message={t.note} />
      <ReasonField
        id={reasonId}
        value={reason}
        error={reasonFieldError}
        disabled={write.busy || failure?.unknown === true}
        onChange={setReason}
      />
    </WriteDialog>
  );
}
