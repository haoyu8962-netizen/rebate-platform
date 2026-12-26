// Tabs of the user detail (design-hifi AdmUserDetail; design/specs/admin-user-detail.md §1–§5,
// F1-07jb): 「概览」 (the existing detail) first, then by permission the read-only lists 「订单」
// (adminListOrders), 「找回」 (adminListClaims) and 「提现」 (listAdminWithdrawals), each read with
// this user's user_id only when its tab is opened. A tab the account may not read is left out.
// Rows open the existing order / claim / withdrawal detail pages; nothing here writes.
// The open tab and its page are written to the address (tab, tab_page), so 【返回】 from one of those
// pages (or a reload) shows them again; a new or pasted entry always starts at 「概览」 (规划/03 §9.2).
import { Button, Tabs, Tag, type TableColumnsType } from 'antd';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { IdText } from '../../../components/id-text/index.ts';
import { StatusTag } from '../../../components/status-tag/index.ts';
import {
  COL,
  ROW_ACTION,
  actionsColumn,
  moneyColumn,
  timeColumn,
} from '../../../components/table-preset/index.ts';
import { FROM_LIST, type ListAddress } from '../../../layout/list-memory.tsx';
import type { AccessControl } from '../../../providers/access-control/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import type { ClaimRow } from '../../claims/model.ts';
import { evidenceText, evidenceTitle, evidenceTone, statusTone } from '../../claims/model.ts';
import type { OrderRow } from '../../orders/model.ts';
import { STATUS_TAGS } from '../../orders/model.ts';
import type { WithdrawalRow } from '../../withdrawals/model.ts';
import { detailRoute, reviewModeLabel } from '../../withdrawals/model.ts';
import { beijingTime, pageOf, platformLabel } from '../model.ts';
import { TabList } from './TabList.tsx';
import {
  LIST_KEYS,
  adminMoney,
  canOpen,
  dictLabel,
  withdrawalTone,
  type ListKey,
  type TabKey,
} from './model.ts';

const t = usersTexts.tabs;
const ORDER_LIST_URL = '/admin/v1/orders';
const CLAIM_LIST_URL = '/admin/v1/claims';
const WITHDRAWAL_LIST_URL = '/admin/v1/withdrawals';

export interface UserTabsProps {
  readonly userId: string;
  readonly access: AccessControl;
  /** Content of 「概览」 (the existing detail cards). */
  readonly overview: ReactNode;
  /** The entry's address (USER_TABS_ADDRESS), read by the detail when it mounted. */
  readonly address: ListAddress;
}

/** No entryKeys: only an entry this view wrote itself brings a tab back. */
export const USER_TABS_ADDRESS = { keys: ['tab', 'tab_page'], entryKeys: [] } as const;

export function UserTabs({ userId, access, overview, address }: UserTabsProps): ReactElement {
  const [active, setActive] = useState<TabKey>(
    () =>
      LIST_KEYS.find((key) => key === address.initial['tab'] && canOpen(access, key)) ?? 'overview',
  );
  // The page of each opened list tab: it mounts (and reads) when first opened, then stays as it was.
  const [pages, setPages] = useState<Readonly<Partial<Record<ListKey, number>>>>(() =>
    active === 'overview' ? {} : { [active]: pageOf(address.initial['tab_page']) },
  );

  useEffect(() => {
    const page = active === 'overview' ? 1 : (pages[active] ?? 1);
    address.write({
      tab: active === 'overview' ? undefined : active,
      tab_page: page === 1 ? undefined : String(page),
    });
  }, [address, active, pages]);

  const select = (key: string) => {
    const next = key as TabKey;
    setActive(next);
    if (next !== 'overview' && pages[next] === undefined) setPages({ ...pages, [next]: 1 });
  };

  const listTab = (key: ListKey, label: string, content: (paging: Paging) => ReactNode) => {
    if (!canOpen(access, key)) return [];
    const page = pages[key];
    const onPageChange = (value: number) => setPages({ ...pages, [key]: value });
    return [{ key, label, children: page === undefined ? null : content({ page, onPageChange }) }];
  };

  const items = [
    { key: 'overview', label: t.overview, children: overview },
    ...listTab('tabOrderList', t.orderTab, (paging) => (
      <OrderTab userId={userId} canOpenRow={access.can('order.view')} {...paging} />
    )),
    ...listTab('claimList', t.claimTab, (paging) => (
      <ClaimTab userId={userId} canOpenRow={access.can('order.claim')} {...paging} />
    )),
    ...listTab('withdrawalList', t.withdrawalTab, (paging) => (
      <WithdrawalTab userId={userId} {...paging} />
    )),
  ];

  return <Tabs activeKey={active} onChange={select} items={items} />;
}

interface Paging {
  readonly page: number;
  readonly onPageChange: (page: number) => void;
}

interface ListTabProps extends Paging {
  readonly userId: string;
  readonly canOpenRow: boolean;
}

const NUMBER_WIDTH = 176;

function OpenButton({ no, onClick }: { no: string; onClick: () => void }): ReactElement {
  return (
    <Button {...ROW_ACTION} aria-label={t.openName(no)} onClick={onClick}>
      {t.open}
    </Button>
  );
}

function PlainTag({ color, children }: { color?: string; children: string }): ReactElement {
  return (
    <Tag
      bordered={false}
      {...(color === undefined ? {} : { color })}
      style={{ marginInlineEnd: 0 }}
    >
      {children}
    </Tag>
  );
}

function OrderTab({ userId, canOpenRow, page, onPageChange }: ListTabProps): ReactElement {
  const navigate = useNavigate();
  const c = t.orderList.columns;
  const columns: TableColumnsType<OrderRow> = [
    {
      key: 'orderNo',
      title: c.orderNo,
      width: NUMBER_WIDTH,
      render: (_, row) => <IdText value={row.sub_order_id} full copyable={false} />,
    },
    {
      key: 'platform',
      title: c.platform,
      width: 80,
      render: (_, row) => platformLabel(row.platform),
    },
    {
      key: 'platformStatus',
      title: c.platformStatus,
      width: COL.status,
      render: (_, row) => (
        <StatusTag value={row.platform_status} mapping={STATUS_TAGS.platform_status} />
      ),
    },
    {
      key: 'rebateStatus',
      title: c.rebateStatus,
      width: COL.status,
      render: (_, row) => (
        <StatusTag value={row.rebate_status} mapping={STATUS_TAGS.rebate_status} />
      ),
    },
    {
      key: 'payAmount',
      title: c.payAmount,
      ...moneyColumn<OrderRow>(),
      render: (_, row) => adminMoney(row.pay_amount_fen),
    },
    {
      key: 'estCommission',
      title: c.estCommission,
      ...moneyColumn<OrderRow>(),
      render: (_, row) => adminMoney(row.est_commission_fen),
    },
    {
      key: 'product',
      title: c.product,
      ellipsis: { showTitle: false },
      render: (_, row) => (
        <span title={row.title ?? undefined}>{row.title ?? usersTexts.dash}</span>
      ),
    },
    {
      key: 'paidAt',
      title: c.paidAt,
      ...timeColumn<OrderRow>(),
      render: (_, row) => beijingTime(row.paid_at),
    },
    ...(canOpenRow
      ? [
          {
            key: 'actions',
            title: c.actions,
            ...actionsColumn<OrderRow>(1, (row) => (
              <OpenButton
                no={row.sub_order_id}
                onClick={() =>
                  void navigate(`/orders/${encodeURIComponent(row.order_id)}`, {
                    state: { ...FROM_LIST },
                  })
                }
              />
            )),
          },
        ]
      : []),
  ];
  return (
    <TabList<OrderRow>
      url={ORDER_LIST_URL}
      userId={userId}
      copy={t.orderList}
      columns={columns}
      rowKey={(row) => row.order_id}
      page={page}
      onPageChange={onPageChange}
    />
  );
}

function ClaimTab({ userId, canOpenRow, page, onPageChange }: ListTabProps): ReactElement {
  const navigate = useNavigate();
  const c = t.claimList.columns;
  const columns: TableColumnsType<ClaimRow> = [
    {
      key: 'claimNo',
      title: c.claimNo,
      width: COL.id,
      render: (_, row) => <IdText value={row.claim_id} />,
    },
    {
      key: 'orderNo',
      title: c.orderNo,
      render: (_, row) => <IdText value={row.order_no} full copyable={false} />,
    },
    {
      key: 'platform',
      title: c.platform,
      width: 80,
      render: (_, row) => platformLabel(row.platform),
    },
    { key: 'paidDate', title: c.paidDate, width: 152, render: (_, row) => row.paid_date },
    {
      key: 'submittedAt',
      title: c.submittedAt,
      ...timeColumn<ClaimRow>('full'),
      render: (_, row) => beijingTime(row.submitted_at),
    },
    {
      key: 'evidence',
      title: c.evidence,
      width: 96,
      render: (_, row) =>
        row.evidence_level === null ? (
          evidenceText(null)
        ) : (
          <Tag
            bordered={false}
            color={evidenceTone(row.evidence_level)}
            title={evidenceTitle(row.evidence_level)}
            style={{ marginInlineEnd: 0 }}
          >
            {evidenceText(row.evidence_level)}
          </Tag>
        ),
    },
    {
      key: 'status',
      title: c.status,
      width: 144,
      render: (_, row) => (
        <PlainTag color={statusTone(row.status)}>{dictLabel('claim_status', row.status)}</PlainTag>
      ),
    },
    ...(canOpenRow
      ? [
          {
            key: 'actions',
            title: c.actions,
            ...actionsColumn<ClaimRow>(1, (row) => (
              <OpenButton
                no={row.claim_id}
                onClick={() =>
                  void navigate(`/claims/${encodeURIComponent(row.claim_id)}`, {
                    state: { ...FROM_LIST },
                  })
                }
              />
            )),
          },
        ]
      : []),
  ];
  return (
    <TabList<ClaimRow>
      url={CLAIM_LIST_URL}
      userId={userId}
      copy={t.claimList}
      columns={columns}
      rowKey={(row) => row.claim_id}
      page={page}
      onPageChange={onPageChange}
    />
  );
}

function WithdrawalTab({
  userId,
  page,
  onPageChange,
}: { readonly userId: string } & Paging): ReactElement {
  const navigate = useNavigate();
  const c = t.withdrawalList.columns;
  const columns: TableColumnsType<WithdrawalRow> = [
    {
      key: 'outBizNo',
      title: c.outBizNo,
      width: NUMBER_WIDTH,
      render: (_, row) => <IdText value={row.out_biz_no} full copyable={false} />,
    },
    {
      key: 'amount',
      title: c.amount,
      ...moneyColumn<WithdrawalRow>(),
      render: (_, row) => adminMoney(row.amount_fen),
    },
    {
      key: 'status',
      title: c.status,
      render: (_, row) => (
        <PlainTag color={withdrawalTone(row.status)}>
          {dictLabel('withdrawal_status', row.status)}
        </PlainTag>
      ),
    },
    {
      key: 'reviewMode',
      title: c.reviewMode,
      width: 112,
      render: (_, row) =>
        row.review_mode === null ? usersTexts.dash : reviewModeLabel(row.review_mode),
    },
    {
      key: 'createdAt',
      title: c.createdAt,
      ...timeColumn<WithdrawalRow>('full'),
      render: (_, row) => beijingTime(row.created_at),
    },
    {
      key: 'reviewedAt',
      title: c.reviewedAt,
      ...timeColumn<WithdrawalRow>('full'),
      render: (_, row) => beijingTime(row.reviewed_at),
    },
    {
      key: 'actions',
      title: c.actions,
      ...actionsColumn<WithdrawalRow>(1, (row) => (
        <OpenButton
          no={row.out_biz_no}
          onClick={() => void navigate(detailRoute(row.withdrawal_id), { state: { ...FROM_LIST } })}
        />
      )),
    },
  ];
  return (
    <TabList<WithdrawalRow>
      url={WITHDRAWAL_LIST_URL}
      userId={userId}
      copy={t.withdrawalList}
      columns={columns}
      rowKey={(row) => row.withdrawal_id}
      page={page}
      onPageChange={onPageChange}
    />
  );
}
