// Risk page (/risk and /risk/appeals, sidebar 「风控」). The sidebar shows it to any risk.* account
// and to config.risk (resources/index.ts); each part has its own read permission: 规则清单 needs
// config.risk (GET /admin/v1/risk-rules), 申诉 needs risk.appeal (GET /admin/v1/appeals). The tabs
// show only when both are readable; with one of them, that part is the page. With neither, the page
// says so and sends nothing.
import { Button, Card, Flex, Tabs } from 'antd';
import { useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { Forbidden } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPanel, usePlanned } from '../../components/planned/index.ts';
import { TABLE_CARD_STYLES } from '../../components/table-preset/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import { FROM_LIST } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { appealsTexts } from '../../texts/appeals.ts';
import { riskTexts as t } from '../../texts/risk.ts';
import { AppealsList } from './appeals/AppealsList.tsx';
import { RegisterModal } from './appeals/RegisterModal.tsx';
import { APPEALS_PATH, APPEALS_PERMISSION, appealPath } from './appeals/model.ts';
import { RulesTab } from './RulesTab.tsx';

export interface RiskPageProps {
  readonly access: AccessControl;
  /** The part the address asks for; an account that reads only the other one gets that. */
  readonly part?: 'rules' | 'appeals' | undefined;
  readonly clock?: MarkerClock | undefined;
}

/** Permission key of the rule list and of enabling / disabling a rule (CT-24f). */
export const RULES_PERMISSION = 'config.risk';
const RULES_PATH = '/risk';

export function RiskPage({
  access,
  part = 'rules',
  clock = CONSOLE_CLOCK,
}: RiskPageProps): ReactElement {
  const navigate = useNavigate();
  const canRules = access.isSuper || access.can(RULES_PERMISSION);
  const canAppeals = access.isSuper || access.can(APPEALS_PERMISSION);
  // GET /admin/v1/risk-rules not live yet (planned): the page stays, its content is the
  // placeholder and nothing is read (D10-284).
  const rulesPlanned = usePlanned('adminListRiskRules');
  const [registering, setRegistering] = useState(false);
  const shown = part === 'appeals' ? 'appeals' : canRules || !canAppeals ? 'rules' : 'appeals';
  const appeals = shown === 'appeals' && canAppeals;
  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.title}
        extra={
          appeals ? (
            <Button type="primary" onClick={() => setRegistering(true)}>
              {appealsTexts.register}
            </Button>
          ) : null
        }
      />
      {canRules && canAppeals ? (
        <Tabs
          activeKey={shown}
          tabBarStyle={{ marginBottom: 0 }}
          items={[
            { key: 'rules', label: appealsTexts.rulesTab },
            { key: 'appeals', label: appealsTexts.tab },
          ]}
          onChange={(key) => void navigate(key === 'appeals' ? APPEALS_PATH : RULES_PATH)}
        />
      ) : null}
      {appeals ? (
        <AppealsList access={access} clock={clock} />
      ) : shown === 'rules' && canRules ? (
        <Card styles={TABLE_CARD_STYLES}>{rulesPlanned ? <PlannedPanel /> : <RulesTab />}</Card>
      ) : (
        <Card>
          <Forbidden name={t.title} description={t.noTab} />
        </Card>
      )}
      {registering ? (
        <RegisterModal
          canFindOrders={access.can('order.view')}
          onClose={() => setRegistering(false)}
          onRegistered={(id) => {
            setRegistering(false);
            void navigate(appealPath(id), { state: FROM_LIST });
          }}
        />
      ) : null}
    </Flex>
  );
}
