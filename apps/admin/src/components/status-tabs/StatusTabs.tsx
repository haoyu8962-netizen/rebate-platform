// F1-07ec: status tabs above a list, at the top of its flush card. A positive count follows the
// label as plain secondary text; zero or no count shows the label only. The selected tab follows
// `activeKey`; a click only reports the tab's key to the caller. Below 960 wide the tabs wrap onto
// more lines instead of scrolling out of view, so every one stays reachable.
import { Button, Flex, Tabs, Typography, theme } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { useAdminTier } from '../../layout/viewport.ts';

export interface StatusTabsProps {
  readonly items: readonly {
    readonly key: string;
    readonly label: ReactNode;
    readonly count?: number | undefined;
  }[];
  readonly activeKey: string;
  readonly onChange: (key: string) => void;
  /** Right end of the bar: column settings, refresh, a HelpTip (never inside a tab). */
  readonly extra?: ReactNode;
  readonly size?: 'small' | 'middle' | 'large' | undefined;
}

export function StatusTabs({
  items,
  activeKey,
  onChange,
  extra,
  size = 'middle',
}: StatusTabsProps): ReactElement {
  const { token } = theme.useToken();
  const narrow = useAdminTier() === 'narrow';
  const tabs = items.map(({ key, label, count }) => ({
    key,
    label:
      count !== undefined && count > 0 ? (
        <>
          {label} <Typography.Text type="secondary">{count}</Typography.Text>
        </>
      ) : (
        label
      ),
  }));
  if (narrow)
    return (
      <Flex
        wrap
        gap={8}
        justify="space-between"
        style={{ paddingBlock: token.paddingXS, paddingInline: token.padding }}
      >
        <Flex role="tablist" wrap gap={4}>
          {tabs.map(({ key, label }) => (
            <Button
              key={key}
              role="tab"
              aria-selected={key === activeKey}
              type={key === activeKey ? 'link' : 'text'}
              autoInsertSpace={false}
              onClick={() => {
                if (key !== activeKey) onChange(key);
              }}
            >
              {label}
            </Button>
          ))}
        </Flex>
        {extra}
      </Flex>
    );
  return (
    <Tabs
      size={size}
      activeKey={activeKey}
      onChange={onChange}
      tabBarExtraContent={extra}
      tabBarStyle={{ marginBottom: 0, paddingInline: token.padding }}
      items={tabs}
    />
  );
}
