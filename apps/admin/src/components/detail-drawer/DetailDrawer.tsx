// F1-07ec: a detail panel sliding in from the right (antd Drawer). Fields are shown group by
// group; a null or missing value shows the placeholder. `open` is controlled: closing only tells
// the caller, which decides whether the drawer goes away (open=false renders nothing).
import { Descriptions, Drawer, Flex } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { componentsTexts } from '../../texts/components.ts';
import { DRAWER, drawerWidth } from '../dialog/index.ts';

export interface DetailDrawerProps {
  readonly open: boolean;
  readonly title: string;
  readonly groups: readonly {
    readonly key: string;
    readonly title: string;
    readonly fields: readonly {
      readonly key: string;
      readonly label: string;
      readonly value: ReactNode;
    }[];
  }[];
  readonly onClose: () => void;
  /** Pixels, one of DRAWER (default DRAWER.detail); never wider than the viewport. */
  readonly width?: number | undefined;
  /** Write actions, at the right of the title row. */
  readonly extra?: ReactNode;
  readonly footer?: ReactNode;
  /** Shown above the groups: a notice, a summary line. */
  readonly children?: ReactNode;
}

const LABEL_WIDTH = 112;

function shown(value: ReactNode): ReactNode {
  return value === null || value === undefined || value === ''
    ? componentsTexts.placeholder
    : value;
}

export function DetailDrawer({
  open,
  title,
  groups,
  onClose,
  width = DRAWER.detail,
  extra,
  footer,
  children,
}: DetailDrawerProps): ReactElement | null {
  // Closed means gone at once (as StepUpModal): no leave animation keeps a stale dialog around.
  if (!open) return null;
  return (
    <Drawer
      open
      title={title}
      placement="right"
      width={drawerWidth(width)}
      extra={extra}
      footer={footer}
      onClose={onClose}
      destroyOnHidden
      // The focus starts on the full-screen root: a ring there would only frame the window.
      rootStyle={{ outline: 'none' }}
    >
      <Flex vertical gap="large">
        {children}
        {groups.map((group) => (
          <Descriptions
            key={group.key}
            title={group.title}
            column={1}
            size="small"
            colon={false}
            styles={{ label: { width: LABEL_WIDTH, flex: 'none' } }}
            items={group.fields.map((field) => ({
              key: field.key,
              label: field.label,
              children: shown(field.value),
            }))}
          />
        ))}
      </Flex>
    </Drawer>
  );
}
