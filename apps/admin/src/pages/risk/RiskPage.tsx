// Risk page (/risk, sidebar 「风控」; F1-10fa). The sidebar shows the page to risk.* accounts
// (resources/index.ts, unchanged); inside it the rule list needs config.risk (or a super
// admin), as GET /admin/v1/risk-rules does. Without it no list is shown and nothing is requested.
// The hit records, blocklist and appeal parts wait for their contract (CT-24r) and are not shown;
// tabs come back with the second part.
import { Card, Flex } from 'antd';
import type { ReactElement } from 'react';
import { Forbidden } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPanel, usePlanned } from '../../components/planned/index.ts';
import { TABLE_CARD_STYLES } from '../../components/table-preset/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { riskTexts as t } from '../../texts/risk.ts';
import { RulesTab } from './RulesTab.tsx';

export interface RiskPageProps {
  readonly access: AccessControl;
}

/** Permission key of the rule list and of enabling / disabling a rule (CT-24f). */
export const RULES_PERMISSION = 'config.risk';

export function RiskPage({ access }: RiskPageProps): ReactElement {
  const canRules = access.isSuper || access.can(RULES_PERMISSION);
  // GET /admin/v1/risk-rules not live yet (planned): the page stays, its content is the
  // placeholder and nothing is read (D10-284).
  const rulesPlanned = usePlanned('adminListRiskRules');
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} />
      {canRules ? (
        <Card styles={TABLE_CARD_STYLES}>{rulesPlanned ? <PlannedPanel /> : <RulesTab />}</Card>
      ) : (
        <Card>
          <Forbidden name={t.title} description={t.noTab} />
        </Card>
      )}
    </Flex>
  );
}
