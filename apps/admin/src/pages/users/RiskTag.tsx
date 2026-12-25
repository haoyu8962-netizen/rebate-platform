import { Tag } from 'antd';
import type { ReactElement } from 'react';
import { riskLabel, riskTagColor } from './model.ts';

export function RiskTag({ state }: { readonly state: string }): ReactElement {
  return (
    <Tag bordered={false} color={riskTagColor(state)} style={{ marginInlineEnd: 0 }}>
      {riskLabel(state)}
    </Tag>
  );
}
