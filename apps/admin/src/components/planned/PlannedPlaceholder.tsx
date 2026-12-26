// 「功能开发中」占位（D10-284）：页面或页签依赖的读接口还没上线时代替内容区显示，不发请求、
// 不报错、没有重试。全站只有这一种占位；没有接入的菜单页也用它（只有一句说明）。
import { Card, Empty, Flex, Typography } from 'antd';
import type { ReactElement } from 'react';
import { plannedTexts } from '../../texts/shell.ts';
import { PageHeader } from '../page-header/index.ts';

export interface PlannedPlaceholderProps {
  readonly title?: string;
  readonly description: string;
}

export function PlannedPlaceholder({ title, description }: PlannedPlaceholderProps): ReactElement {
  return (
    <Card>
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <Flex vertical gap={4} role="status">
            {title === undefined ? null : <Typography.Text strong>{title}</Typography.Text>}
            <Typography.Text type="secondary">{description}</Typography.Text>
          </Flex>
        }
      />
    </Card>
  );
}

/** 页签内容区的占位（不带页面标题）。 */
export function PlannedPanel(): ReactElement {
  return <PlannedPlaceholder title={plannedTexts.title} description={plannedTexts.description} />;
}

/** 整页占位：页面标题照常，内容区换成占位。 */
export function PlannedPage({ title }: { readonly title: string }): ReactElement {
  return (
    <Flex vertical gap={16}>
      <PageHeader title={title} />
      <PlannedPanel />
    </Flex>
  );
}
