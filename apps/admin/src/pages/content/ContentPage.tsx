// 内容管理（菜单 运营 / 内容管理）：「文章」要 content.article，「协议」要 content.agreement；没有权限的
// 页签不显示、不发请求，两项都没有时整页说明。当前页签写进地址（?tab=agreements）。
import { PlusOutlined } from '@ant-design/icons';
import { Button, Card, Flex, Tabs } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { Forbidden } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { FROM_LIST, useListAddress } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { contentTexts as t } from '../../texts/content.ts';
import { AgreementsTab } from './AgreementsTab.tsx';
import { ArticlesTab } from './ArticlesTab.tsx';
import { canReadAgreements, canReadArticles } from './model.ts';
import { NEW_ARTICLE_PATH } from './route.ts';

const ADDRESS = { keys: ['tab'] } as const;
type TabKey = 'articles' | 'agreements';

export interface ContentPageProps {
  readonly access: AccessControl;
}

export function ContentPage({ access }: ContentPageProps): ReactElement {
  const articles = canReadArticles(access);
  const agreements = canReadAgreements(access);
  const navigate = useNavigate();
  const address = useListAddress(ADDRESS);
  const [chosen, setChosen] = useState<TabKey>(() =>
    address.initial['tab'] === 'agreements' ? 'agreements' : 'articles',
  );
  const tab: TabKey = articles && agreements ? chosen : articles ? 'articles' : 'agreements';
  useEffect(() => {
    address.write({ tab: tab === 'agreements' ? tab : undefined });
  }, [address, tab]);

  if (!articles && !agreements)
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} />
        <Card>
          <Forbidden name={t.title} />
        </Card>
      </Flex>
    );
  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.title}
        extra={
          tab === 'articles' ? (
            <Button
              type="primary"
              icon={<PlusOutlined aria-hidden />}
              onClick={() => void navigate(NEW_ARTICLE_PATH, { state: FROM_LIST })}
            >
              {t.articles.create}
            </Button>
          ) : null
        }
      />
      <Tabs
        activeKey={tab}
        onChange={(key) => setChosen(key === 'agreements' ? 'agreements' : 'articles')}
        destroyOnHidden
        items={[
          ...(articles
            ? [{ key: 'articles', label: t.tabs.articles, children: <ArticlesTab /> }]
            : []),
          ...(agreements
            ? [{ key: 'agreements', label: t.tabs.agreements, children: <AgreementsTab /> }]
            : []),
        ]}
      />
    </Flex>
  );
}
