// 分佣规则各处共用的小块：说明清单、状态标签、账号、读取中与读取失败，以及无权限的整页提示。
import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Descriptions, Flex, Result, Skeleton } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { IdText } from '../../components/id-text/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { VisuallyHidden } from '../../components/visually-hidden/index.ts';
import { useAdminTier } from '../../layout/viewport.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import { STATE_COLORS, derivedLabel, errorText, type DerivedState, type Version } from './model.ts';
import { useCooldown } from './useCooldown.ts';

/** The workbench; without its permission the shell goes on to the first menu of the account. */
const HOME_PATH = '/dashboard';

/** Either point reads versions (contract adminListCommissionRuleVersions). */
export function canReadRules(access: AccessControl): boolean {
  return access.can('config.business') || access.can('fund.view');
}

/** Only this point changes the ratios. */
export function canWriteRules(access: AccessControl): boolean {
  return access.can('config.business');
}

export interface Fact {
  readonly key: string;
  readonly label: string;
  readonly value: ReactNode;
}

const FACT_COLUMNS = { wide: 4, standard: 4, compact: 2, narrow: 1 } as const;

/** Labelled values. */
export function Facts({ items }: { readonly items: readonly Fact[] }): ReactElement {
  const tier = useAdminTier();
  return (
    <Descriptions
      size="small"
      colon={false}
      column={FACT_COLUMNS[tier]}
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

/** Who published the version, by name (the id when the name is not known); a draft has none yet. */
export function Publisher({ version }: { readonly version: Version }): ReactElement {
  if (version.publisher_name) return <>{version.publisher_name}</>;
  if (version.publisher_id !== null) return <IdText value={version.publisher_id} />;
  return <>{version.status === 'draft' ? t.dash : t.seedAccount}</>;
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
