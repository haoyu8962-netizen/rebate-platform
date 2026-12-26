// Risk page (/risk, sidebar 「风控」; F1-10fa). The sidebar shows the page to risk.* accounts
// (resources/index.ts, unchanged); inside it the 规则清单 tab needs config.risk (or a super
// admin), as GET /admin/v1/risk-rules does. Without it no tab is shown and nothing is requested.
// The hit records, blocklist and appeal tabs wait for their contract (CT-24r) and are not shown.
import { Card, Flex } from 'antd';
import type { ReactElement } from 'react';
import { Forbidden } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPanel, usePlanned } from '../../components/planned/index.ts';
import { StatusTabs } from '../../components/status-tabs/index.ts';
import { TABLE_CARD_STYLES } from '../../components/table-preset/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { riskTexts as t } from '../../texts/risk.ts';
import { RulesTab } from './RulesTab.tsx';

export interface RiskPageProps {
  readonly access: AccessControl;
}

const RULES_TAB = 'rules';
/** Permission key of the rule list and of enabling / disabling a rule (CT-24f). */
export const RULES_PERMISSION = 'config.risk';

export function RiskPage({ access }: RiskPageProps): ReactElement {
  const canRules = access.isSuper || access.can(RULES_PERMISSION);
  // GET /admin/v1/risk-rules not live yet (planned): the tab stays, its content is the
  // placeholder and nothing is read (D10-284).
  const rulesPlanned = usePlanned('adminListRiskRules');
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} />
      {canRules ? (
        <Card styles={TABLE_CARD_STYLES}>
          <StatusTabs
            activeKey={RULES_TAB}
            onChange={() => undefined}
            items={[{ key: RULES_TAB, label: t.tabs.rules }]}
          />
          {rulesPlanned ? <PlannedPanel /> : <RulesTab />}
        </Card>
      ) : (
        <Card>
          <Forbidden name={t.title} description={t.noTab} />
        </Card>
      )}
    </Flex>
  );
}
