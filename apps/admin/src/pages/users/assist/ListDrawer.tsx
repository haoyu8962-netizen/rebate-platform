// 登录设备、个人信息副本两个抽屉的外框：加载中、空、出错三态与分页表格。
import { Drawer, Table, type TableColumnsType } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { DRAWER, drawerWidth } from '../../../components/dialog/index.ts';
import { FirstLoad, ListEmpty, ListFailed } from '../../../components/list-state/index.ts';
import { tablePreset } from '../../../components/table-preset/index.ts';
import { delayedLoading, useLoadingClock } from '../../../motion.ts';
import type { PagedList } from './usePagedList.ts';

export interface ListDrawerProps<Row> {
  readonly name: string;
  readonly empty: string;
  readonly rowKey: Extract<keyof Row, string>;
  readonly columns: TableColumnsType<Row>;
  readonly minWidth: number;
  readonly list: PagedList<Row>;
  /** 抽屉的写操作，放标题行右侧。 */
  readonly extra?: ReactNode;
  readonly onClose: () => void;
}

export function ListDrawer<Row extends object>({
  name,
  empty,
  rowKey,
  columns,
  minWidth,
  list,
  extra,
  onClose,
}: ListDrawerProps<Row>): ReactElement {
  const loadingClock = useLoadingClock();
  let body: ReactElement;
  if (list.status === 'failed') body = <ListFailed name={name} onRetry={list.reload} />;
  else if (list.total === undefined) body = <FirstLoad />;
  else if (list.total === 0) body = <ListEmpty name={name} description={empty} />;
  else
    body = (
      <Table<Row>
        aria-label={name}
        rowKey={rowKey}
        columns={columns}
        dataSource={[...list.items]}
        loading={delayedLoading(list.status === 'loading', loadingClock)}
        {...tablePreset({
          minWidth,
          total: list.total,
          pagination: {
            current: list.page,
            pageSize: list.pageSize,
            style: { paddingInline: 0 },
          },
        })}
        onChange={list.onChange}
      />
    );
  return (
    <Drawer
      open
      width={drawerWidth(DRAWER.compare)}
      title={name}
      extra={extra}
      closable={{ placement: 'end' }}
      rootStyle={{ outline: 'none' }}
      onClose={onClose}
    >
      {body}
    </Drawer>
  );
}
