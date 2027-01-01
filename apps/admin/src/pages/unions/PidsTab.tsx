// 「推广位」页签（F1-10gb；契约 adminListUnionPids 等，CT-24h；BR-ATTR-02）：全量推广位列表（不分页，
// 顺序同服务端：平台、场景、创建时间）与本地筛选；按状态的入口——pending：修改、启用；active：停用；
// retired：无。任何行都没有删除。列表只读、不要动态码；写都先直接提交，服务端回 10003 才验证，令牌只用一次。
// 联盟账号名与登记 / 修改的账号下拉来自 GET /admin/v1/union/account-options（F1-10gc，CT-24s：
// union.pid 或 union.account_auth 任一即可），不读 GET /admin/v1/union-accounts。读不到（出错、
// 10403、断网）时列表显示账号编号，对话框账号下拉为空并提示；该接口仍是 planned 时不请求，对话框
// 提示「功能开发中」。
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Card, Flex, Select, Table, Tooltip, Typography, theme } from 'antd';
import type { TableColumnsType } from 'antd';
import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { usePlanned } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  COL,
  ROW_ACTION,
  TABLE_CARD_STYLES,
  TABLE_TOOLBAR_STYLE,
  edgePadded,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AuthClock } from '../../providers/auth/index.ts';
import { plannedTexts } from '../../texts/shell.ts';
import { unionsTexts as t } from '../../texts/unions.ts';
import { ActivateDialog } from './ActivateDialog.tsx';
import {
  ACCOUNT_OPTIONS_URL,
  PIDS_URL,
  beijingTime,
  codeOf,
  customOf,
  pidStatusMapping,
  platformLabel,
  sceneLabel,
  type UnionAccountOption,
  type UnionPid,
} from './model.ts';
import { PidFormDialog } from './PidFormDialog.tsx';
import { RetireDialog } from './RetireDialog.tsx';
import { useStepUp } from './useStepUp.tsx';

type LoadStatus = 'loading' | 'ready' | 'failed' | 'forbidden';

type Editing =
  | { readonly kind: 'register' }
  | { readonly kind: 'edit'; readonly row: UnionPid }
  | { readonly kind: 'activate'; readonly row: UnionPid }
  | { readonly kind: 'retire'; readonly row: UnionPid };

interface Notice {
  readonly type: 'success' | 'warning';
  readonly text: string;
}

const ALL = '__all__';
const PID_ADDRESS = { keys: ['platform', 'scene'] } as const;

export interface PidsTabProps {
  readonly clock: AuthClock;
}

/** 联盟账号选项的读取状态：loading 时下拉暂空、不提示；failed / planned 时下拉为空并提示。 */
type ChoicesStatus = 'loading' | 'ready' | 'failed';

export function PidForbidden(): ReactElement {
  return (
    <Card>
      <Forbidden name={t.pidsName} description={t.pids.forbiddenDescription} />
    </Card>
  );
}

export function PidsTab({ clock }: PidsTabProps): ReactElement {
  const getProvider = useDataProvider();
  const stepUp = useStepUp();
  const { token } = theme.useToken();
  const platformFilterId = useId();
  const sceneFilterId = useId();
  const [rows, setRows] = useState<UnionPid[]>([]);
  const [status, setStatus] = useState<LoadStatus>('loading');
  const optionsPlanned = usePlanned('adminListUnionAccountOptions');
  const [accounts, setAccounts] = useState<UnionAccountOption[]>();
  const [choices, setChoices] = useState<ChoicesStatus>('loading');
  // 后台体验 X-1：平台、场景两个筛选记在网址里，后退、刷新回来仍是同样的筛选。
  const address = useListAddress(PID_ADDRESS);
  const [platformFilter, setPlatformFilter] = useState(() => address.initial['platform'] ?? ALL);
  const [sceneFilter, setSceneFilter] = useState(() => address.initial['scene'] ?? ALL);
  const [editing, setEditing] = useState<Editing>();
  const [notice, setNotice] = useState<Notice>();
  const sequence = useRef(0);
  useEffect(() => {
    address.write({
      platform: platformFilter === ALL ? undefined : platformFilter,
      scene: sceneFilter === ALL ? undefined : sceneFilter,
    });
  }, [address, platformFilter, sceneFilter]);
  useRestoreScroll(status === 'ready');

  const load = useCallback(() => {
    const request = ++sequence.current;
    return customOf(getProvider())<{ items: UnionPid[] }>({ url: PIDS_URL, method: 'get' }).then(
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

  useEffect(() => {
    if (optionsPlanned) return;
    let alive = true;
    // 一次取全部平台的选项（不带 platform），对话框里按所选平台筛选。
    customOf(getProvider())<{ items: UnionAccountOption[] }>({
      url: ACCOUNT_OPTIONS_URL,
      method: 'get',
    }).then(
      (response) => {
        if (!alive) return;
        setAccounts(response.data.items);
        setChoices('ready');
      },
      () => {
        // 读不到选项时列表显示账号编号，登记 / 修改对话框提示选不了账号；不改读 union-accounts。
        if (alive) setChoices('failed');
      },
    );
    return () => {
      alive = false;
    };
  }, [optionsPlanned, getProvider]);

  // 对话框账号下拉旁的提示：接口未上线时「功能开发中」，读取失败时不可用。
  const choicesHint: { readonly title: string; readonly description?: string } | undefined =
    optionsPlanned
      ? { title: plannedTexts.title, description: plannedTexts.description }
      : choices === 'failed'
        ? { title: t.pids.accountOptionsUnavailable }
        : undefined;
  const dialogAccounts = optionsPlanned ? undefined : accounts;

  const retry = () => {
    setStatus('loading');
    void load();
  };

  const open = (next: Editing) => {
    setNotice(undefined);
    setEditing(next);
  };

  /** 写成功：先用响应里的行更新列表，再重新读取（顺序与其他行以服务端为准）。 */
  const saved = (row: UnionPid, text: string) => {
    setEditing(undefined);
    setRows((previous) =>
      previous.some((item) => item.pid_id === row.pid_id)
        ? previous.map((item) => (item.pid_id === row.pid_id ? row : item))
        : [...previous, row],
    );
    setNotice({ type: 'success', text });
    void load();
  };

  const conflict = () => {
    setEditing(undefined);
    setNotice({ type: 'warning', text: t.pids.conflict });
    void load();
  };

  const accountName = (id: string): string | undefined =>
    dialogAccounts?.find((item) => item.union_account_id === id)?.account_name;

  const platforms: string[] = [];
  for (const row of rows) if (!platforms.includes(row.platform)) platforms.push(row.platform);
  const scenes: string[] = [];
  for (const row of rows) if (!scenes.includes(row.pid_scene)) scenes.push(row.pid_scene);
  const shown = rows.filter(
    (row) =>
      (platformFilter === ALL || row.platform === platformFilter) &&
      (sceneFilter === ALL || row.pid_scene === sceneFilter),
  );

  const anywhere = { overflowWrap: 'anywhere' } as const;

  const columns: TableColumnsType<UnionPid> = [
    {
      key: 'platform',
      title: t.pids.columns.platform,
      width: 80,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'account',
      title: t.pids.columns.account,
      render: (_, row) => {
        const name = accountName(row.union_account_id);
        if (name !== undefined) return <span style={anywhere}>{name}</span>;
        return (
          <Flex vertical align="flex-start">
            <IdText value={row.union_account_id} />
            {optionsPlanned || choices !== 'loading' ? (
              <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                {t.pids.accountUnnamed}
              </Typography.Text>
            ) : null}
          </Flex>
        );
      },
    },
    {
      key: 'site',
      title: t.pids.columns.site,
      width: 124,
      render: (_, row) => <span style={anywhere}>{row.site_id ?? t.dash}</span>,
    },
    {
      key: 'pid',
      title: t.pids.columns.pid,
      width: 184,
      render: (_, row) => (
        <Typography.Text strong style={anywhere}>
          {row.pid}
        </Typography.Text>
      ),
    },
    {
      key: 'scene',
      title: t.pids.columns.scene,
      width: 100,
      render: (_, row) => {
        const name = sceneLabel(row.pid_scene);
        if (name === row.pid_scene) return name;
        return (
          <>
            <Tooltip title={row.pid_scene}>
              <span>{name}</span>
            </Tooltip>
            <VisuallyHidden>{row.pid_scene}</VisuallyHidden>
          </>
        );
      },
    },
    {
      key: 'status',
      title: t.pids.columns.status,
      width: 92,
      render: (_, row) => <StatusTag value={row.status} mapping={pidStatusMapping(row.status)} />,
    },
    {
      key: 'confirmed',
      title: t.pids.columns.confirmedAt,
      width: COL.timeFull,
      render: (_, row) => (
        <span style={{ whiteSpace: 'nowrap' }}>{beijingTime(row.hjy_ignore_confirmed_at)}</span>
      ),
    },
    {
      key: 'actions',
      title: t.pids.columns.actions,
      width: COL.action2,
      render: (_, row) => {
        if (row.status === 'pending')
          return (
            <Flex gap={8}>
              <Button
                {...ROW_ACTION}
                aria-label={t.pids.editOf(row.pid)}
                onClick={() => open({ kind: 'edit', row })}
              >
                {t.pids.edit}
              </Button>
              <Button
                {...ROW_ACTION}
                aria-label={t.pids.activateOf(row.pid)}
                onClick={() => open({ kind: 'activate', row })}
              >
                {t.pids.activate}
              </Button>
            </Flex>
          );
        if (row.status === 'active')
          return (
            <Button
              {...ROW_ACTION}
              aria-label={t.pids.retireOf(row.pid)}
              onClick={() => open({ kind: 'retire', row })}
            >
              {t.pids.retire}
            </Button>
          );
        return t.dash;
      },
    },
  ];

  if (status === 'forbidden') return <PidForbidden />;

  let body: ReactElement;
  if (status === 'loading')
    body = (
      <div style={{ padding: 'var(--space-4)' }}>
        <FirstLoad rows={5} />
      </div>
    );
  else if (status === 'failed') body = <ListFailed name={t.pidsName} onRetry={retry} />;
  else
    body = (
      <Table<UnionPid>
        {...tablePreset({ pagination: false })}
        rowKey="pid_id"
        columns={edgePadded(columns)}
        dataSource={shown}
        locale={{
          emptyText: (
            <ListEmpty
              name={t.pidsName}
              filtered={rows.length > 0}
              onReset={() => {
                setPlatformFilter(ALL);
                setSceneFilter(ALL);
              }}
            />
          ),
        }}
      />
    );

  return (
    <Flex vertical gap={16}>
      {notice === undefined ? null : (
        <Alert
          type={notice.type}
          showIcon
          closable
          message={notice.text}
          onClose={() => setNotice(undefined)}
        />
      )}
      <Card styles={TABLE_CARD_STYLES}>
        <Flex align="center" justify="space-between" gap={16} wrap style={TABLE_TOOLBAR_STYLE}>
          <Flex align="center" gap={16} wrap>
            <Flex align="center" gap={8}>
              <label htmlFor={platformFilterId}>{t.pids.filterPlatform}</label>
              <Select<string>
                id={platformFilterId}
                value={platformFilter}
                style={{ width: 140 }}
                onChange={setPlatformFilter}
                options={[
                  { value: ALL, label: t.pids.filterAll },
                  ...platforms.map((value) => ({ value, label: platformLabel(value) })),
                ]}
              />
            </Flex>
            <Flex align="center" gap={8}>
              <label htmlFor={sceneFilterId}>{t.pids.filterScene}</label>
              <Select<string>
                id={sceneFilterId}
                value={sceneFilter}
                style={{ width: 160 }}
                onChange={setSceneFilter}
                options={[
                  { value: ALL, label: t.pids.filterAll },
                  ...scenes.map((value) => ({ value, label: sceneLabel(value) })),
                ]}
              />
            </Flex>
          </Flex>
          <Button type="primary" onClick={() => open({ kind: 'register' })}>
            {t.pids.register}
          </Button>
        </Flex>
        {body}
      </Card>
      {editing?.kind === 'register' ? (
        <PidFormDialog
          accounts={dialogAccounts}
          accountsHint={choicesHint}
          stepUp={stepUp}
          onClose={() => setEditing(undefined)}
          onSaved={(row) => saved(row, t.pids.registered(row.pid))}
          onConflict={conflict}
        />
      ) : null}
      {editing?.kind === 'edit' ? (
        <PidFormDialog
          key={editing.row.pid_id}
          row={editing.row}
          accounts={dialogAccounts}
          accountsHint={choicesHint}
          stepUp={stepUp}
          onClose={() => setEditing(undefined)}
          onSaved={(row) => saved(row, t.pids.saved(row.pid))}
          onConflict={conflict}
        />
      ) : null}
      {editing?.kind === 'activate' ? (
        <ActivateDialog
          key={editing.row.pid_id}
          row={editing.row}
          clock={clock}
          stepUp={stepUp}
          onClose={() => setEditing(undefined)}
          onActivated={(row) => saved(row, t.pids.activated(row.pid))}
          onConflict={conflict}
          onRefresh={() => void load()}
        />
      ) : null}
      {editing?.kind === 'retire' ? (
        <RetireDialog
          key={editing.row.pid_id}
          row={editing.row}
          stepUp={stepUp}
          onClose={() => setEditing(undefined)}
          onRetired={(row) => saved(row, t.pids.retired(row.pid))}
          onConflict={conflict}
        />
      ) : null}
      {stepUp.modal}
    </Flex>
  );
}
