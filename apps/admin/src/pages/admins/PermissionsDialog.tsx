// 【调整权限点】（adminSaveAdminPermissions，仅超管，每次都验证动态码）：打开时先读一次最新账号，按组
// 勾选，提交的是勾选后的整组权限点，带读到的 row_version；别人先改过则 20902，重新读取后再勾。
import type { Schema } from '@couli/contracts-ts';
import { Alert, Checkbox, Flex, Typography, theme } from 'antd';
import { useEffect, useEffectEvent, useState, type ReactElement } from 'react';
import { DIALOG } from '../../components/dialog/index.ts';
import { FirstLoad, ListFailed } from '../../components/list-state/index.ts';
import { StepUpModal } from '../../components/step-up/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { codeOf } from '../users/assist/model.ts';
import { useReturnFocus } from '../users/assist/useReturnFocus.ts';
import { WriteDialog } from '../users/assist/WriteDialog.tsx';
import { Summary, fieldsOf } from '../users/relations/parts.tsx';
import { useVerifiedWrite } from '../users/relations/useVerifiedWrite.ts';
import { accountSummary } from './InitialPasswordResult.tsx';
import {
  permissionChange,
  permissionGroups,
  permissionName,
  type PermissionGroup,
} from './model.ts';
import type { Account, AccountDialogProps } from './types.ts';
import { useAccountFailure } from './useAccountFailure.ts';

const t = adminsTexts.permissionsEdit;

type Payload = Schema<'AdminPermissionsSaveRequest'>;

/** 打开时读到的权限点与版本：差异和提交都以它为准。 */
interface Base {
  readonly permissions: readonly string[];
  readonly rowVersion: number;
}

export function PermissionsDialog(props: AccountDialogProps): ReactElement {
  const { account, notify, onClose, onSaved, reread } = props;
  useReturnFocus();
  const [base, setBase] = useState<Base | 'loading' | 'failed'>('loading');
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const { failure, locked, clear, refuse, fail } = useAccountFailure(props);

  const load = useEffectEvent((live: () => boolean) => {
    void reread().then((latest) => {
      if (!live()) return;
      if (latest?.row_version === undefined) {
        setBase('failed');
        return;
      }
      setBase({ permissions: latest.permissions, rowVersion: latest.row_version });
      setTicked(new Set(latest.permissions));
    });
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    load(() => live);
    return () => {
      live = false;
    };
  }, [attempt]);

  const write = useVerifiedWrite<Payload, Account>({
    url: `/admin/v1/admins/${encodeURIComponent(account.admin_id)}/permissions`,
    method: 'put',
    onSaved: (saved) => {
      void notify.success(t.saved);
      onSaved(saved);
      onClose();
    },
    onFailed: (cause) => {
      if (codeOf(cause) === 20001 && fieldsOf(cause).includes('permissions')) refuse(t.refused);
      else
        fail(cause, (now) => {
          const { added, removed } = permissionChange(now.permissions, ticked);
          return t.now(now.permissions.length, added.length + removed.length === 0);
        });
    },
  });
  const busy = write.phase !== 'idle';
  const ready = typeof base === 'object' ? base : undefined;
  const change = ready === undefined ? undefined : permissionChange(ready.permissions, ticked);
  const lines =
    change === undefined
      ? []
      : [
          ...(change.added.length === 0 ? [] : [t.added(change.added.map(permissionName))]),
          ...(change.removed.length === 0 ? [] : [t.removed(change.removed.map(permissionName))]),
        ];

  const submit = () => {
    if (busy || ready === undefined) return;
    clear();
    if (lines.length === 0) {
      refuse(t.unchanged);
      return;
    }
    write.start({
      permissions: permissionGroups(ready.permissions)
        .flatMap(({ points }) => points)
        .filter((point) => ticked.has(point)) as Payload['permissions'],
      expected_row_version: ready.rowVersion,
    });
  };

  const tick = (points: readonly string[], on: boolean) => {
    clear();
    const next = new Set(ticked);
    for (const point of points)
      if (on) next.add(point);
      else next.delete(point);
    setTicked(next);
  };

  return (
    <>
      <WriteDialog
        title={t.action}
        width={DIALOG.table}
        dirty={lines.length > 0}
        busy={busy}
        failure={failure}
        submitText={t.submit}
        submitDisabled={ready === undefined}
        onSubmit={submit}
        onClose={onClose}
      >
        <Summary items={accountSummary(account)} />
        {base === 'loading' ? <FirstLoad rows={6} /> : null}
        {base === 'failed' ? (
          <ListFailed
            name={t.loadName}
            onRetry={() => {
              setBase('loading');
              setAttempt((value) => value + 1);
            }}
          />
        ) : null}
        {ready === undefined
          ? null
          : permissionGroups(ready.permissions).map((group) => (
              <Group
                key={group.title}
                group={group}
                ticked={ticked}
                disabled={busy || locked}
                onTick={tick}
              />
            ))}
        {lines.length === 0 ? null : (
          <Alert
            type="info"
            showIcon
            message={
              <Flex vertical>
                {lines.map((line) => (
                  <span key={line}>{line}</span>
                ))}
              </Flex>
            }
          />
        )}
      </WriteDialog>
      <StepUpModal
        open={write.phase === 'verify'}
        tier="totp"
        operation={t.action}
        details={[
          adminsTexts.account.title(account.username),
          ...lines,
          ...(write.again ? [adminsTexts.account.stepUpAgain] : []),
        ]}
        onSubmit={write.verify}
        onClose={write.cancel}
        onVerified={write.onVerified}
      />
    </>
  );
}

interface GroupProps {
  readonly group: PermissionGroup;
  readonly ticked: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly onTick: (points: readonly string[], on: boolean) => void;
}

function Group({ group, ticked, disabled, onTick }: GroupProps): ReactElement {
  const { token } = theme.useToken();
  const count = group.points.filter((point) => ticked.has(point)).length;
  const all = count === group.points.length;
  return (
    <Flex vertical gap={8} role="group" aria-label={group.title}>
      <Checkbox
        checked={all}
        indeterminate={count > 0 && !all}
        disabled={disabled}
        onChange={(event) => onTick(group.points, event.target.checked)}
      >
        <Typography.Text strong>{group.title}</Typography.Text>
      </Checkbox>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
          gap: token.paddingXS,
          paddingInlineStart: token.paddingLG,
        }}
      >
        {group.points.map((point) => (
          <Checkbox
            key={point}
            checked={ticked.has(point)}
            disabled={disabled}
            onChange={(event) => onTick([point], event.target.checked)}
          >
            {permissionName(point)}{' '}
            {permissionName(point) === point ? null : (
              <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                {point}
              </Typography.Text>
            )}
          </Checkbox>
        ))}
      </div>
    </Flex>
  );
}
