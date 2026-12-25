import { CheckCircleOutlined, WarningOutlined } from '@ant-design/icons';
import { Tag } from 'antd';
import type { ReactNode } from 'react';

export function StatusTag({
  tone = 'neutral',
  children,
}: {
  readonly tone?: 'neutral' | 'success' | 'warning' | 'error';
  readonly children: ReactNode;
}) {
  return (
    <Tag
      color={tone === 'neutral' ? 'default' : tone}
      bordered={false}
      icon={
        tone === 'success' ? (
          <CheckCircleOutlined aria-hidden />
        ) : tone === 'warning' || tone === 'error' ? (
          <WarningOutlined aria-hidden />
        ) : undefined
      }
    >
      {children}
    </Tag>
  );
}
