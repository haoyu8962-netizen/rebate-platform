// 联盟账号与推广位（/unions；契约 tag admin-unions，CT-24h；01 F-ADM-16，BR-ID-24）。页内两个页签：
// 「联盟账号」（本页：全量只读列表、按 reauth_mode 的更新入口、告警手机号）与「推广位」（PidsTab.tsx，
// F1-10gb）。列表读取不要动态码；写都先直接提交，要不要验证由服务端回 10003 决定（增删告警手机号不验证）。缺 union.account_auth 时联盟账号页签不发
// 任何请求；缺 union.pid 时推广位页签显示无权限、不发任何 union-pids 请求。
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  Button,
  Card,
  Flex,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  message,
  theme,
} from 'antd';
import type { TableColumnsType } from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPanel, usePlanned } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import type { AuthClock } from '../../providers/auth/index.ts';
import { unionsTexts as t } from '../../texts/unions.ts';
import { AlertPhonesBlock } from './AlertPhones.tsx';
import { CredentialDialog } from './CredentialDialog.tsx';
import {
  ACCOUNTS_URL,
  PID_PERMISSION,
  attentionFirst,
  authStatusMapping,
  beijingTime,
  codeOf,
  needsAttention,
  platformLabel,
  probeMapping,
  type AlertPhones,
  type UnionAccount,
  customOf,
} from './model.ts';
import { PidForbidden, PidsTab } from './PidsTab.tsx';
import { ReauthDialog } from './ReauthDialog.tsx';
import { useStepUp } from './useStepUp.tsx';

export interface UnionsPageProps {
  readonly access: AccessControl;
  readonly clock?: AuthClock | undefined;
}

export const UNION_PERMISSION = 'union.account_auth';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const SYSTEM_CLOCK: AuthClock = { now: () => Date.now() };

type LoadStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

type Editing =
  | { readonly kind: 'oauth'; readonly account: UnionAccount }
  | { readonly kind: 'manual'; readonly account: UnionAccount };

const TAB_ADDRESS = { keys: ['tab'] } as const;

export function UnionsPage({ access, clock }: UnionsPageProps): ReactElement {
  const permitted = access.can(UNION_PERMISSION);
  const pidPermitted = access.can(PID_PERMISSION);
  const now = clock ?? SYSTEM_CLOCK;
  // 联盟账号列表或告警手机号的读接口还没上线（planned，D10-284）：联盟账号页签显示占位、不发请求；
  // 推广位页签照常（它的账号选项来自 account-options，F1-10gc）。
  const accountsPlanned = usePlanned('adminListUnionAccounts', 'adminListUnionAlertPhones');
  // 后台体验 X-1：所在页签记在网址里（tab=pids），后退、刷新回来仍是同一页签。
  const address = useListAddress(TAB_ADDRESS);
  const [tab, setTab] = useState<'accounts' | 'pids'>(() =>
    address.initial['tab'] === 'pids' ? 'pids' : 'accounts',
  );
  useEffect(() => {
    address.write({ tab: tab === 'pids' ? 'pids' : undefined });
  }, [address, tab]);
  let accountsTab: ReactElement;
  if (!permitted) accountsTab = <AccountsForbidden />;
  else if (accountsPlanned) accountsTab = <PlannedPanel />;
  else accountsTab = <AccountsTab clock={now} />;
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} />
      <Tabs
        activeKey={tab}
        onChange={(key) => setTab(key === 'pids' ? 'pids' : 'accounts')}
        items={[
          {
            key: 'accounts',
            label: t.tabs.accounts,
            children: accountsTab,
          },
          {
            key: 'pids',
            label: t.tabs.pids,
            children: pidPermitted ? <PidsTab clock={now} /> : <PidForbidden />,
          },
        ]}
      />
    </Flex>
  );
}

export function AccountsForbidden(): ReactElement {
  return (
    <Card>
      <Forbidden name={t.accountsName} />
    </Card>
  );
}

function AccountsTab({ clock }: { readonly clock: AuthClock }): ReactElement {
  const getProvider = useDataProvider();
  const stepUp = useStepUp();
  const { token } = theme.useToken();
  const [rows, setRows] = useState<UnionAccount[]>([]);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [editing, setEditing] = useState<Editing>();
  const [toast, toastHolder] = message.useMessage();
  const [phones, setPhones] = useState<AlertPhones>();
  const sequence = useRef(0);
  useRestoreScroll(status === 'ready');

  const load = useCallback(() => {
    const request = ++sequence.current;
    return customOf(getProvider())<{ items: UnionAccount[] }>({
      url: ACCOUNTS_URL,
      method: 'get',
    }).then(
      (response) => {
        if (request !== sequence.current) return;
        setRows(response.data.items);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (request !== sequence.current) return;
        // 再查失败不显示旧数据。
        setRows([]);
        setStatus(codeOf(cause) === 10403 ? 'forbidden' : 'failed');
      },
    );
  }, [getProvider]);

  useEffect(() => {
    void load();
    return () => {
      sequence.current += 1;
    };
  }, [load]);

  const retry = () => {
    setStatus('loading');
    void load();
  };

  const open = (kind: Editing['kind'], account: UnionAccount) => {
    setEditing({ kind, account });
  };

  // 告警号码是整个后台的一组：读到了就以它为准，没读到时看账号行的 alert_phones_configured。
  const phonesMissing =
    phones === undefined
      ? rows.some((row) => !row.alert_phones_configured)
      : phones.items.length === 0;

  const small = { fontSize: token.fontSizeSM } as const;
  const nowrap = { whiteSpace: 'nowrap' } as const;

  const columns: TableColumnsType<UnionAccount> = [
    {
      key: 'platform',
      title: t.columns.platform,
      width: 80,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'account',
      title: t.columns.account,
      render: (_, row) => (
        <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>
          {row.account_name}
        </Typography.Text>
      ),
    },
    {
      key: 'auth_status',
      title: t.columns.authStatus,
      width: 92,
      render: (_, row) => (
        <StatusTag value={row.auth_status} mapping={authStatusMapping(row.auth_status)} />
      ),
    },
    {
      key: 'expires',
      title: t.columns.expiresAt,
      width: 160,
      render: (_, row) => (
        <Flex vertical align="flex-start" gap={4}>
          <span style={nowrap}>{beijingTime(row.auth_expires_at)}</span>
          {row.auth_expires_at !== null && row.auth_expires_estimated ? (
            <Tooltip title={t.estimatedHint}>
              <Tag bordered={false} tabIndex={0} style={{ marginInlineEnd: 0 }}>
                {t.estimated}
              </Tag>
            </Tooltip>
          ) : null}
        </Flex>
      ),
    },
    {
      // F1-10gd：只读显示能否自动续期；字段缺省（旧版响应）与 null 一样显示「未知」，不读行里其它字段。
      key: 'refreshable',
      title: t.columns.refreshable,
      width: 104,
      render: (_, row) => {
        const refreshable = row.auth_refreshable ?? null;
        if (refreshable === null) return t.refreshable.unknown;
        return refreshable ? t.refreshable.yes : t.refreshable.no;
      },
    },
    {
      key: 'renewed',
      title: t.columns.renewed,
      width: 160,
      render: (_, row) =>
        row.auth_renewed_at === null ? (
          t.dash
        ) : (
          <Flex vertical align="flex-start">
            <span style={nowrap}>{beijingTime(row.auth_renewed_at)}</span>
            {/* The operator is an account id, or a name written out in full. */}
            {row.auth_renewed_by !== null && UUID.test(row.auth_renewed_by) ? (
              <IdText value={row.auth_renewed_by} />
            ) : (
              <Typography.Text type="secondary" style={{ ...small, overflowWrap: 'anywhere' }}>
                {row.auth_renewed_by ?? t.autoRenewed}
              </Typography.Text>
            )}
          </Flex>
        ),
    },
    {
      key: 'probe',
      title: t.columns.probe,
      width: 160,
      render: (_, row) =>
        row.last_probe_at === null && row.last_probe_ok === null ? (
          <Typography.Text type="secondary">{t.neverProbed}</Typography.Text>
        ) : (
          <Flex vertical align="flex-start" gap={4}>
            <StatusTag
              value={String(row.last_probe_ok)}
              mapping={probeMapping(row.last_probe_ok)}
            />
            <Typography.Text type="secondary" style={{ ...small, ...nowrap }}>
              {beijingTime(row.last_probe_at)}
            </Typography.Text>
            {row.last_probe_error === null ? null : (
              <Typography.Text type="secondary" style={{ ...small, overflowWrap: 'anywhere' }}>
                {row.last_probe_error}
              </Typography.Text>
            )}
          </Flex>
        ),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      width: 128,
      render: (_, row) => {
        if (row.reauth_mode === 'oauth')
          return (
            <Button {...ROW_ACTION} onClick={() => open('oauth', row)}>
              {t.reauthorize}
            </Button>
          );
        if (row.reauth_mode === 'manual')
          return (
            <Button {...ROW_ACTION} onClick={() => open('manual', row)}>
              {t.enterCredential}
            </Button>
          );
        if (!needsAttention(row)) return t.dash;
        return (
          <Tooltip title={t.noEntryHint} placement="topRight">
            <Typography.Text type="warning" tabIndex={0} style={nowrap}>
              {t.noEntry}
            </Typography.Text>
          </Tooltip>
        );
      },
    },
  ];
  const attention = rows.filter(needsAttention).length;
  const warnings = [
    ...(attention > 0 ? [t.attention(attention)] : []),
    ...(phonesMissing ? [t.alertPhonesMissing] : []),
  ];

  let body: ReactElement;
  if (status === 'forbidden') body = <AccountsForbidden />;
  else if (status === 'failed')
    body = (
      <Card>
        <ListFailed name={t.accountsName} onRetry={retry} />
      </Card>
    );
  else if (status === 'loading')
    body = (
      <Card>
        <FirstLoad rows={5} />
      </Card>
    );
  else
    body = (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<UnionAccount>
          {...tablePreset({ pagination: false })}
          rowKey="union_account_id"
          columns={edgePadded(columns)}
          dataSource={attentionFirst(rows)}
          locale={{ emptyText: <ListEmpty name={t.accountsName} /> }}
        />
      </Card>
    );

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      {status === 'ready' && warnings.length > 0 ? (
        <Alert
          role="status"
          type="warning"
          showIcon
          message={warnings.map((warning) => (
            <div key={warning}>{warning}</div>
          ))}
        />
      ) : null}
      {body}
      {status === 'ready' ? <AlertPhonesBlock onPhones={setPhones} /> : null}
      {editing?.kind === 'oauth' ? (
        <ReauthDialog
          key={editing.account.union_account_id}
          account={editing.account}
          clock={clock}
          stepUp={stepUp}
          onClose={() => setEditing(undefined)}
          onSucceeded={() => {
            setEditing(undefined);
            void toast.success(t.reauth.succeeded);
            void load();
          }}
        />
      ) : null}
      {editing?.kind === 'manual' ? (
        <CredentialDialog
          key={editing.account.union_account_id}
          account={editing.account}
          stepUp={stepUp}
          onClose={() => setEditing(undefined)}
          onSaved={(updated) => {
            setEditing(undefined);
            setRows((previous) =>
              previous.map((row) =>
                row.union_account_id === updated.union_account_id ? updated : row,
              ),
            );
            void toast.success(t.credential.saved);
          }}
        />
      ) : null}
      {stepUp.modal}
    </Flex>
  );
}
