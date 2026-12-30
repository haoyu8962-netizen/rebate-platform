// 分佣规则的一次修改（/commission-rules/<rule_version_id>，只读）：那一次的全部比例。持 config.business 或
// fund.view 可看。读两样：这一次的详情，和全部已发布的（是不是正在用按它求）。
import { Button, Card, Flex, Result } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import { useRulesApi } from './api.ts';
import {
  currentOf,
  derivedStateOf,
  beijingMinute,
  isForbidden,
  isMissingVersion,
  versionLabel,
} from './model.ts';
import {
  Facts,
  Publisher,
  ReadFailure,
  RulesForbidden,
  RulesLoading,
  StateTag,
  canReadRules,
  indirectText,
} from './Parts.tsx';
import { LIST_PATH } from './route.ts';
import { useRead } from './useRead.ts';
import { VersionRatios } from './VersionRatios.tsx';

export interface CommissionRuleVersionPageProps {
  readonly access: AccessControl;
  readonly versionId: string;
  /** The breadcrumb of the version once it is read; undefined when this page goes away. */
  readonly onCrumb: (versionId: string, crumb: string | undefined) => void;
}

export function CommissionRuleVersionPage(props: CommissionRuleVersionPageProps): ReactElement {
  const planned = usePlanned('adminListCommissionRuleVersions', 'adminGetCommissionRuleVersion');
  if (!canReadRules(props.access)) return <RulesForbidden />;
  if (planned) return <PlannedPage title={t.title} />;
  return <VersionContent {...props} />;
}

function VersionContent({ versionId, onCrumb }: CommissionRuleVersionPageProps): ReactElement {
  const api = useRulesApi();
  const back = useBackToList(LIST_PATH);
  const [round, setRound] = useState(0);
  const reading = useRead({
    key: JSON.stringify([round, versionId]),
    keep: JSON.stringify([round, versionId]),
    read: async () => {
      const [version, published] = await Promise.all([api.detail(versionId), api.published()]);
      return { version, state: derivedStateOf(version, currentOf(published)) };
    },
  });

  const crumb = reading.status === 'ready' ? versionLabel(reading.data.version) : undefined;
  useEffect(() => {
    if (crumb === undefined) return undefined;
    onCrumb(versionId, crumb);
    return () => onCrumb(versionId, undefined);
  }, [onCrumb, versionId, crumb]);

  if (reading.status === 'failed' && isForbidden(reading.cause)) return <RulesForbidden />;
  let content: ReactElement;
  if (reading.status === 'loading')
    content = (
      <Card>
        <RulesLoading rows={8} />
      </Card>
    );
  else if (reading.status === 'failed')
    content = isMissingVersion(reading.cause) ? (
      <Card>
        <Result
          status="warning"
          title={t.detail.notFound}
          extra={<Button onClick={back}>{t.backToList}</Button>}
        />
      </Card>
    ) : (
      <ReadFailure
        cause={reading.cause}
        body={t.loadFailedBody}
        onReload={() => setRound((value) => value + 1)}
      />
    );
  else {
    const { version, state } = reading.data;
    content = (
      <Card>
        <Flex vertical gap={16}>
          <Facts
            items={[
              { key: 'state', label: t.history.state, value: <StateTag state={state} /> },
              { key: 'time', label: t.history.time, value: beijingMinute(version.published_at) },
              { key: 'by', label: t.history.by, value: <Publisher version={version} /> },
              { key: 'indirect', label: t.indirect, value: indirectText(version.indirect_enabled) },
            ]}
          />
          <VersionRatios detail={version} />
        </Flex>
      </Card>
    );
  }
  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={crumb === undefined ? t.title : t.detail.title(crumb)}
        back={{ label: t.back, onClick: back }}
      />
      {content}
    </Flex>
  );
}
