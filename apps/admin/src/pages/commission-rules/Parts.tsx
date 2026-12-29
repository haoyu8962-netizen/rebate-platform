// 分佣规则各处共用的小块：说明清单、状态标签、账号、基准版本、读取中与读取失败，以及无权限与「只能查看」
// 两个整页提示。
import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Descriptions, Flex, Result, Skeleton } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { IdText } from '../../components/id-text/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import { useAdminTier } from '../../layout/viewport.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import {
  STATE_COLORS,
  effectiveSecond,
  derivedLabel,
  errorText,
  versionLabel,
  type DerivedState,
  type Version,
} from './model.ts';
import { LIST_PATH } from './route.ts';
import { useCooldown } from './useCooldown.ts';

/** The workbench; without its permission the shell goes on to the first menu of the account. */
const HOME_PATH = '/dashboard';

/** Either point reads versions (contract adminListCommissionRuleVersions). */
export function canReadRules(access: AccessControl): boolean {
  return access.can('config.business') || access.can('fund.view');
}

/** Only this point writes: drafts, trials, publishing, revoking, deleting. */
export function canWriteRules(access: AccessControl): boolean {
  return access.can('config.business');
}

export interface Fact {
  readonly key: string;
  readonly label: string;
  readonly value: ReactNode;
}

const FACT_COLUMNS = { wide: 4, standard: 4, compact: 2, narrow: 1 } as const;

/** Labelled values; in a dialog one below the other. */
export function Facts({
  items,
  stacked = false,
}: {
  readonly items: readonly Fact[];
  readonly stacked?: boolean;
}): ReactElement {
  const tier = useAdminTier();
  return (
    <Descriptions
      size="small"
      colon={false}
      column={stacked ? 1 : FACT_COLUMNS[tier]}
      items={items.map(({ key, label, value }) => ({ key, label, children: value }))}
    />
  );
}

export function StateTag({ state }: { readonly state: DerivedState }): ReactElement {
  return (
    <StatusTag
      value={state}
      mapping={{ [state]: { label: derivedLabel(state), color: STATE_COLORS[state] } }}
    />
  );
}

export const indirectText = (enabled: boolean): string => (enabled ? t.on : t.off);

/** Who saved the version; the seed versions come with the system, not from an account. */
export function Drafter({ version }: { readonly version: Version }): ReactElement {
  return version.drafter_id === null ? <>{t.seedAccount}</> : <IdText value={version.drafter_id} />;
}

/** Who published the version; a draft has no publisher yet. */
export function Publisher({ version }: { readonly version: Version }): ReactElement {
  if (version.publisher_id !== null) return <IdText value={version.publisher_id} />;
  return <>{version.status === 'draft' ? t.dash : t.seedAccount}</>;
}

/** The base version's number when a version already read has it, else its id. */
export function BaseVersion({
  version,
  known,
}: {
  readonly version: Version;
  readonly known: readonly Version[];
}): ReactElement {
  const baseId = version.base_version_id;
  if (baseId === null) return <>{t.dash}</>;
  const base = known.find((other) => other.rule_version_id === baseId);
  return base === undefined ? <IdText value={baseId} /> : <>{versionLabel(base)}</>;
}

/** When the version takes effect, to the second, with its zone. */
export function effectiveText(version: Version): string {
  const text = effectiveSecond(version);
  return version.effective_from === null ? text : `${text} ${t.beijingZone}`;
}

export function ReadFailure({
  cause,
  body,
  onReload,
  children,
}: {
  readonly cause: unknown;
  readonly body: string;
  readonly onReload: () => void;
  readonly children?: ReactNode;
}): ReactElement {
  const cooling = useCooldown(cause);
  return (
    <Alert
      type="error"
      showIcon
      message={errorText(cause)}
      description={
        <Flex vertical align="flex-start" gap={12}>
          <span>{body}</span>
          <Flex wrap gap={8}>
            <Button icon={<ReloadOutlined aria-hidden />} disabled={cooling} onClick={onReload}>
              {t.reload}
            </Button>
            {children}
          </Flex>
        </Flex>
      }
    />
  );
}

/** The first reading of a card's content. */
export function RulesLoading({ rows }: { readonly rows: number }): ReactElement {
  return (
    <div>
      <VisuallyHidden role="status">{t.loading}</VisuallyHidden>
      <Skeleton active title={false} paragraph={{ rows }} />
    </div>
  );
}

/** Neither read permission, or a read answered 10403. */
export function RulesForbidden(): ReactElement {
  const navigate = useNavigate();
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} />
      <Card>
        <Result
          status="403"
          title={t.noPerm.title}
          extra={
            <Button type="primary" onClick={() => void navigate(HOME_PATH)}>
              {t.backToHome}
            </Button>
          }
        />
      </Card>
    </Flex>
  );
}

/** 新建草稿 opened by an account that may only read. */
export function RulesReadOnly(): ReactElement {
  const back = useBackToList(LIST_PATH);
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} />
      <Card>
        <Result
          status="403"
          title={t.readOnlyNotice.title}
          extra={
            <Button type="primary" onClick={back}>
              {t.backToList}
            </Button>
          }
        />
      </Card>
    </Flex>
  );
}
