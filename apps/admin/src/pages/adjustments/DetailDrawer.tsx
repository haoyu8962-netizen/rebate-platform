// 调账单详情抽屉（adminGetAdjustment，只读）：单号、用户、方向、金额、原因与状态（后台字典名）、对方科目
// （连同 contra_platform）、说明、凭证、原调账单 / 红冲单（链接，点开在同一抽屉里读那张单）、创建与审核、
// 驳回原因；关联单据逐行；reversed_by_adjust_id 有值时另有「已红冲」标记（不是状态）。持 fund.adjust 时
// 已生效、非红冲单、未被红冲的单另有【红冲】（F1-08cb），待批准单另有【批准】（F1-08cc，批准 / 驳回都在
// 批准对话框里）；对话框都由页签打开。
import { Button, Flex, Result, Table, Tag, Typography, theme } from 'antd';
import type { ComponentProps, ReactElement, ReactNode } from 'react';
import { DetailDrawer as Panel } from '../../components/detail-drawer/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { plannedButtonProps } from '../../components/planned/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import {
  ADJUSTMENT_STATUS,
  beijingTime,
  directionLabel,
  money,
  reasonLabel,
  refTypeLabel,
  subjectLabel,
  type Adjustment,
} from './model.ts';
import { reversible } from './write.ts';

const t = adjustmentsTexts.detail;
const f = t.fields;

export type DetailState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly data: Adjustment }
  | { readonly status: 'missing' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'failed' };

export interface DetailDrawerProps {
  readonly open: boolean;
  readonly state: DetailState;
  readonly onClose: () => void;
  readonly onRetry: () => void;
  /** Opens another form (原调账单 / 红冲单) in this drawer. */
  readonly onOpenForm: (adjustId: string) => void;
  /** 【红冲】 of a reversible form (undefined: no fund.adjust, no entry). */
  readonly onReverse?: (item: Adjustment, trigger: HTMLElement) => void;
  /** adminCreateAdjustment is still planned: 【红冲】 is greyed out. */
  readonly planned?: boolean;
  /** 【批准】 of a PENDING form (undefined: no fund.adjust, no entry). */
  readonly onApprove?: (item: Adjustment, trigger: HTMLElement) => void;
  /** Both decisions are still planned: 【批准】 is greyed out. */
  readonly approvePlanned?: boolean;
}

type Ref = Adjustment['refs'][number];
type Groups = ComponentProps<typeof Panel>['groups'];

/** 「已红冲」 is a mark beside the status, not a status. */
export function ReversedTag(): ReactElement {
  return (
    <Tag color="warning" bordered={false} style={{ marginInlineEnd: 0 }}>
      {adjustmentsTexts.adjustments.reversed}
    </Tag>
  );
}

export function DetailDrawer({
  open,
  state,
  onClose,
  onRetry,
  onOpenForm,
  onReverse,
  planned = false,
  onApprove,
  approvePlanned = false,
}: DetailDrawerProps): ReactElement {
  const { token } = theme.useToken();
  const code = { fontFamily: token.fontFamilyCode, wordBreak: 'break-all' } as const;
  const id = (value: string | null): ReactNode =>
    value === null ? adjustmentsTexts.dash : <span style={code}>{value}</span>;
  const formLink = (value: string | null): ReactNode =>
    value === null ? (
      adjustmentsTexts.dash
    ) : (
      <Button
        type="link"
        size="small"
        autoInsertSpace={false}
        style={{ ...code, padding: 0, height: 'auto' }}
        onClick={() => onOpenForm(value)}
      >
        {value}
      </Button>
    );

  let body: ReactElement;
  let groups: Groups = [];
  let actions: ReactNode;
  if (state.status === 'loading') {
    body = <FirstLoad rows={8} />;
  } else if (state.status === 'missing') {
    body = <Result status="warning" title={t.missing} />;
  } else if (state.status === 'forbidden') {
    body = <Forbidden name={adjustmentsTexts.adjustments.name} title={t.forbidden} />;
  } else if (state.status === 'failed') {
    body = (
      <ListFailed name={adjustmentsTexts.adjustments.name} title={t.failed} onRetry={onRetry} />
    );
  } else {
    const item = state.data;
    if (onReverse !== undefined && reversible(item)) {
      actions = (
        <Button
          danger
          autoInsertSpace={false}
          {...plannedButtonProps(planned)}
          onClick={(event) => onReverse(item, event.currentTarget)}
        >
          {adjustmentsTexts.adjustments.reverseEntry}
        </Button>
      );
    } else if (onApprove !== undefined && item.status === 'PENDING') {
      actions = (
        <Button
          type="primary"
          autoInsertSpace={false}
          {...plannedButtonProps(approvePlanned)}
          onClick={(event) => onApprove(item, event.currentTarget)}
        >
          {adjustmentsTexts.adjustments.approveEntry}
        </Button>
      );
    }
    groups = [
      {
        key: 'document',
        title: t.groups.document,
        fields: [
          { key: 'id', label: f.id, value: id(item.adjust_id) },
          { key: 'user', label: f.user, value: id(item.user_id) },
          { key: 'direction', label: f.direction, value: directionLabel(item.direction) },
          { key: 'amount', label: f.amount, value: money(item.amount_fen) },
          { key: 'reason', label: f.reason, value: reasonLabel(item.reason_code) },
          {
            key: 'subject',
            label: f.subject,
            value: subjectLabel(item.contra_subject, item.contra_platform),
          },
          { key: 'note', label: f.note, value: item.note },
          { key: 'voucher', label: f.voucher, value: id(item.voucher_id) },
          { key: 'reverses', label: f.reverses, value: formLink(item.reverses_adjust_id) },
          { key: 'reversedBy', label: f.reversedBy, value: formLink(item.reversed_by_adjust_id) },
          {
            key: 'refs',
            label: t.refsTitle,
            value:
              item.refs.length === 0 ? (
                t.noRefs
              ) : (
                <Table<Ref>
                  size="small"
                  pagination={false}
                  style={{ flex: 1, minWidth: 0 }}
                  rowKey={(ref) => `${ref.ref_type}:${ref.ref_id}`}
                  dataSource={item.refs}
                  columns={[
                    {
                      key: 'type',
                      title: t.refColumns.type,
                      width: 96,
                      render: (_, ref) => refTypeLabel(ref.ref_type),
                    },
                    {
                      key: 'id',
                      title: t.refColumns.id,
                      render: (_, ref) => <span style={code}>{ref.ref_id}</span>,
                    },
                  ]}
                />
              ),
          },
        ],
      },
      {
        key: 'process',
        title: t.groups.process,
        fields: [
          {
            key: 'status',
            label: f.status,
            value: <StatusTag value={item.status} mapping={ADJUSTMENT_STATUS} />,
          },
          {
            key: 'creator',
            label: f.creator,
            value: item.created_by === null ? adjustmentsTexts.system : id(item.created_by),
          },
          { key: 'created', label: f.created, value: beijingTime(item.created_at) },
          { key: 'reviewer', label: f.reviewer, value: id(item.reviewed_by) },
          { key: 'reviewed', label: f.reviewed, value: beijingTime(item.reviewed_at) },
          { key: 'rejectNote', label: f.rejectNote, value: item.reject_note },
        ],
      },
    ];
    body = (
      <Flex wrap align="center" gap={8}>
        <Typography.Text
          strong
          style={{ fontSize: token.fontSizeHeading3, fontVariantNumeric: 'tabular-nums' }}
        >
          {`${directionLabel(item.direction)} ${money(item.amount_fen)}`}
        </Typography.Text>
        <StatusTag value={item.status} mapping={ADJUSTMENT_STATUS} />
        {item.reversed_by_adjust_id === null ? null : <ReversedTag />}
      </Flex>
    );
  }

  return (
    <Panel open={open} title={t.title} extra={actions} groups={groups} onClose={onClose}>
      {body}
    </Panel>
  );
}
