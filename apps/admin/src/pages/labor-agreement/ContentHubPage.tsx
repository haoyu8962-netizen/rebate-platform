// 内容管理（/content，F1-08czf）：目前只有劳务协议做好了，从这里进；其余内容仍是「尚未接入」。不发请求。
import { Button, Card, Empty, Flex, Typography } from 'antd';
import type { ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { shellTexts } from '../../texts/shell.ts';
import { laborAgreementTexts as t } from '../../texts/labor-agreement.ts';
import { LABOR_AGREEMENT_ROUTE } from './model.ts';

export function ContentHubPage(): ReactElement {
  const navigate = useNavigate();
  return (
    <Flex vertical gap="middle">
      <Typography.Title level={4} className="admin-page-title" style={{ margin: 0 }}>
        {t.hub.title}
      </Typography.Title>
      <Card title={t.title}>
        <Flex align="center" justify="space-between" gap={12} wrap>
          <Typography.Text>{t.hub.description}</Typography.Text>
          <Button type="primary" onClick={() => void navigate(`/${LABOR_AGREEMENT_ROUTE}`)}>
            {t.hub.open}
          </Button>
        </Flex>
      </Card>
      <Card title={t.hub.pendingTitle}>
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={shellTexts.pagePendingDescription}
        />
      </Card>
    </Flex>
  );
}
