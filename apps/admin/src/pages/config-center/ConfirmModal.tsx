// Confirmation of a configuration write (change, rollback or batch): what changes, from → to, when
// it takes effect and the reason that goes with it. Nothing is written here.
import { Button, Descriptions, Flex, Modal, Table, Typography, theme } from 'antd';
import type { ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { useStepUpWaived } from '../../components/step-up/index.ts';
import { configCenterTexts as t } from '../../texts/config-center.ts';
import {
  displayName,
  effectTextOf,
  nameOf,
  needsStepUp,
  valueLabel,
  type ConfigRow,
} from './model.ts';
import { permissionOf, type BatchEntry, type WriteRequest } from './write.ts';

export interface ConfirmModalProps {
  readonly request: WriteRequest;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

function titleOf(request: WriteRequest): string {
  if (request.kind === 'edit') return t.confirm.editTitle(displayName(request.row.key));
  if (request.kind === 'rollback') return t.confirm.rollbackTitle(displayName(request.row.key));
  return t.confirm.batchTitle(t.groups[request.group]);
}

function submitOf(request: WriteRequest, stepUp: boolean): string {
  if (request.kind === 'rollback') return stepUp ? t.confirm.rollbackStepUp : t.confirm.rollback;
  return stepUp ? t.confirm.submitStepUp : t.confirm.submit;
}

export function ConfirmModal({ request, onCancel, onConfirm }: ConfirmModalProps): ReactElement {
  const { token } = theme.useToken();
  const waived = useStepUpWaived();
  const stepUp = needsStepUp(permissionOf(request)) && !waived;
  const small = { fontSize: token.fontSizeSM } as const;
  const item = (row: ConfigRow) => (
    <Flex vertical>
      {nameOf(row.key) === null ? null : (
        <Typography.Text strong>{nameOf(row.key)}</Typography.Text>
      )}
      <Typography.Text
        type="secondary"
        style={{ ...small, fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' }}
      >
        {row.key}
      </Typography.Text>
    </Flex>
  );
  const change = (row: ConfigRow, to: unknown) => (
    <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>
      {t.confirm.arrow(valueLabel(row, row.value), valueLabel(row, to))}
    </Typography.Text>
  );
  const reason = {
    key: 'reason',
    label: t.confirm.reason,
    children: (
      <Typography.Text style={{ overflowWrap: 'anywhere' }}>{request.reason}</Typography.Text>
    ),
  };
  const description = (
    items: { key: string; label: string; children: ReactElement | string }[],
  ) => (
    <Descriptions
      column={1}
      size="small"
      colon={false}
      styles={{ label: { width: 72, flex: 'none' } }}
      items={items}
    />
  );
  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={titleOf(request)}
      destroyOnHidden
      onCancel={onCancel}
      footer={
        <Flex justify="end" gap={8}>
          <Button onClick={onCancel}>{t.confirm.cancel}</Button>
          <Button type="primary" onClick={onConfirm}>
            {submitOf(request, stepUp)}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap={16} style={{ paddingTop: token.paddingXS }}>
        {request.kind === 'batch' ? (
          <>
            <Table<BatchEntry>
              rowKey={(entry) => entry.row.key}
              size="small"
              tableLayout="fixed"
              pagination={false}
              dataSource={[...request.entries]}
              columns={[
                {
                  key: 'item',
                  title: t.confirm.batchItem,
                  render: (_, entry) => item(entry.row),
                },
                {
                  key: 'change',
                  title: t.confirm.change,
                  width: 232,
                  render: (_, entry) => change(entry.row, entry.value),
                },
              ]}
            />
            <Typography.Text type="secondary">
              {t.confirm.batchNote(request.entries.length)}
            </Typography.Text>
            {description([reason])}
          </>
        ) : (
          description([
            { key: 'item', label: t.confirm.item, children: item(request.row) },
            {
              key: 'change',
              label: t.confirm.change,
              children:
                request.kind === 'edit' ? (
                  change(request.row, request.value)
                ) : (
                  <Flex vertical>
                    {change(request.row, request.toValue)}
                    <Typography.Text type="secondary" style={small}>
                      {t.confirm.rollbackLine(request.toVersion)}
                    </Typography.Text>
                  </Flex>
                ),
            },
            { key: 'effect', label: t.confirm.effect, children: effectTextOf(request.row) },
            reason,
          ])
        )}
      </Flex>
    </Modal>
  );
}
