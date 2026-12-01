// 差错单详情抽屉（getAdminReconDiff）：三项金额（分 → 元）、类型 / 来源 / 状态（后台字典名）、周期、
// 关联单据、创建 / 更新 / 结案时刻、处理人（未处理时显示文案）、resolution.reason（有才显示；
// resolution 的其他键不读）。操作入口由 model.ts 的 drawerEntries 判定（方案 B，F1-08ef），权限由页面
// 以 access.can(...) 算好传入：持 fund.recon 且状态为待处理 / 处理中时给【已关闭（不处理）】；持
// payout.execute 且为 R2、待处理 / 处理中时给【核销】（F1-08eb，W11 凭账单行）；持
// order.blacklist_clawback 且为 blacklist_after_credit、待处理 / 处理中时给【确认扣回】（F1-08ec）；持
// order.restore 且为 appeal_restore / platform_restore、待处理 / 处理中时给【确认恢复】（F1-08ef）；持
// order.view 且为 union_mismatch、待处理 / 处理中、ref_id 拆得出订单页认识的平台与子订单号时给
// 【去订单详情】【按单号手动同步】（F1-08ef）。任何类型都不给【去调账】（服务端拒绝人工关联联盟 /
// 通道对账差错单的调账，B2-17 ④）与【重算余额缓存】；channel_mismatch 的【追回】属 F1-08eg。
// 本抽屉发起的【确认恢复】与【按单号手动同步】的结果提示在抽屉打开时显示在抽屉顶部（页面只传入属于
// 当前这张差错单的 notice，同一条不再同时显示在列表上方），窄窗口下抽屉盖住列表时也看得到。
import { Alert, Button, Descriptions, Drawer, Flex, Result, Tag, Typography, theme } from 'antd';
import type { ReactElement } from 'react';
import { reconTexts } from '../../texts/recon.ts';
import {
  beijingTime,
  closable,
  drawerEntries,
  money,
  resolutionReason,
  sourceLabel,
  statusColor,
  statusLabel,
  typeLabel,
  type ReconDiffDetail,
  type UnionOrderRef,
} from './model.ts';

const t = reconTexts.drawer;

export type DetailState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: ReconDiffDetail }
  | { readonly status: 'missing' }
  | { readonly status: 'failed' };

/** A result notice of this drawer's own action (shown at its top; the page shows it nowhere else). */
export interface DrawerNotice {
  readonly type: 'success' | 'info' | 'warning' | 'error';
  readonly text: string;
}

export interface DetailDrawerProps {
  readonly open: boolean;
  readonly state: DetailState;
  readonly canClose: boolean;
  /** The account holds payout.execute (【核销】 of R2 late successes). */
  readonly canWriteOff: boolean;
  /** The account holds order.blacklist_clawback (【确认扣回】 of blacklist_after_credit). */
  readonly canClawback: boolean;
  /** The account holds order.restore (【确认恢复】 of appeal_restore / platform_restore). */
  readonly canRestore: boolean;
  /** The account holds order.view (the two order entries of union_mismatch). */
  readonly canViewOrders: boolean;
  /** A manual order sync of the drawer is in flight. */
  readonly syncing: boolean;
  /** The result of a restore or an order sync started from this drawer, while it is current. */
  readonly notice: DrawerNotice | undefined;
  /** A close, write-off, clawback or restore is under way (its dialog is open). */
  readonly closing: boolean;
  /**
   * A step-up dialog is open above: the drawer drops its antd title meanwhile (it is inert then).
   * Under NODE_ENV=test antd gives every title the same id, so a title here would name that dialog.
   */
  readonly covered: boolean;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  readonly onCloseDiff: (item: ReconDiffDetail) => void;
  readonly onWriteOff: (item: ReconDiffDetail) => void;
  readonly onClawback: (item: ReconDiffDetail) => void;
  readonly onRestore: (item: ReconDiffDetail) => void;
  readonly onOpenOrder: (order: UnionOrderRef) => void;
  readonly onSyncOrder: (order: UnionOrderRef) => void;
}

export function DetailDrawer({
  open,
  state,
  canClose,
  canWriteOff,
  canClawback,
  canRestore,
  canViewOrders,
  syncing,
  notice,
  closing,
  covered,
  onClose,
  onRetry,
  onCloseDiff,
  onWriteOff,
  onClawback,
  onRestore,
  onOpenOrder,
  onSyncOrder,
}: DetailDrawerProps): ReactElement {
  const { token } = theme.useToken();
  const code = { fontFamily: token.fontFamilyCode, wordBreak: 'break-all' } as const;

  let body: ReactElement;
  if (state.status === 'loading') {
    body = (
      <Typography.Text type="secondary" role="status">
        {t.loading}
      </Typography.Text>
    );
  } else if (state.status === 'missing' || state.status === 'failed') {
    body = (
      <Result
        status={state.status === 'missing' ? 'warning' : 'error'}
        title={state.status === 'missing' ? t.missing : t.failed}
        extra={<Button onClick={onRetry}>{t.retry}</Button>}
      />
    );
  } else {
    const item = state.data;
    const reason = resolutionReason(item.resolution);
    const entries = drawerEntries(item, {
      canClose,
      canWriteOff,
      canClawback,
      canRestore,
      canViewOrders,
    });
    const union = entries.union;
    const any =
      entries.close ||
      entries.writeOff ||
      entries.clawback ||
      entries.restore ||
      union !== undefined;
    body = (
      <Flex vertical gap={16}>
        <Descriptions
          bordered
          size="small"
          column={1}
          items={[
            { key: 'id', label: t.id, children: <span style={code}>{item.recon_diff_id}</span> },
            { key: 'type', label: t.type, children: typeLabel(item.type) },
            { key: 'source', label: t.source, children: sourceLabel(item.source) },
            {
              key: 'status',
              label: t.status,
              children: (
                <Tag color={statusColor(item.status)} style={{ marginInlineEnd: 0 }}>
                  {statusLabel(item.status)}
                </Tag>
              ),
            },
            { key: 'period', label: t.period, children: item.period },
            {
              key: 'ref',
              label: t.ref,
              children: (
                <span>
                  <Typography.Text type="secondary">{item.ref_type}</Typography.Text>{' '}
                  <span style={code}>{item.ref_id}</span>
                </span>
              ),
            },
            { key: 'expected', label: t.expected, children: money(item.expected_fen) },
            { key: 'actual', label: t.actual, children: money(item.actual_fen) },
            { key: 'diff', label: t.diff, children: money(item.diff_fen) },
            { key: 'createdAt', label: t.createdAt, children: beijingTime(item.created_at) },
            { key: 'updatedAt', label: t.updatedAt, children: beijingTime(item.updated_at) },
            { key: 'closedAt', label: t.closedAt, children: beijingTime(item.closed_at) },
            {
              key: 'handler',
              label: t.handler,
              children:
                item.handler_id === null ? (
                  <Typography.Text type="secondary">{t.unhandled}</Typography.Text>
                ) : (
                  <span style={code}>{item.handler_id}</span>
                ),
            },
            ...(reason === undefined
              ? []
              : [{ key: 'resolution', label: t.resolution, children: reason }]),
          ]}
        />
        {any ? (
          <Flex gap={8} wrap>
            {entries.restore ? (
              <Button type="primary" disabled={closing} onClick={() => onRestore(item)}>
                {t.restoreEntry}
              </Button>
            ) : null}
            {entries.clawback ? (
              <Button type="primary" danger disabled={closing} onClick={() => onClawback(item)}>
                {t.clawbackEntry}
              </Button>
            ) : null}
            {entries.writeOff ? (
              <Button type="primary" disabled={closing} onClick={() => onWriteOff(item)}>
                {t.writeOffEntry}
              </Button>
            ) : null}
            {union === undefined ? null : (
              <Button disabled={closing} onClick={() => onOpenOrder(union)}>
                {t.ordersEntry}
              </Button>
            )}
            {union === undefined ? null : (
              <Button
                loading={syncing}
                disabled={closing || syncing}
                onClick={() => onSyncOrder(union)}
              >
                {t.syncEntry}
              </Button>
            )}
            {entries.close ? (
              <Button danger disabled={closing} onClick={() => onCloseDiff(item)}>
                {t.closeEntry}
              </Button>
            ) : null}
          </Flex>
        ) : null}
        {closable(item.status) && !canClose ? (
          <Alert role="note" type="info" showIcon message={t.readOnly} />
        ) : null}
      </Flex>
    );
  }

  return (
    <Drawer
      open={open}
      width={560}
      title={covered ? undefined : t.title}
      destroyOnHidden
      onClose={onClose}
    >
      {notice === undefined ? (
        body
      ) : (
        <Flex vertical gap={16}>
          {/* Not closable: the drawer's only 关闭 / close control stays its own. */}
          <Alert type={notice.type} showIcon message={notice.text} />
          {body}
        </Flex>
      )}
    </Drawer>
  );
}
