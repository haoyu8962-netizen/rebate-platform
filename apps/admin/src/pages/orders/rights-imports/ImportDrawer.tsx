// One import task: its counts and, row by row, why a row was not imported. Read each time it opens
// and again on 【刷新】; a task still running says so instead of showing an empty result.
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Descriptions, Drawer, Flex, Table, Typography } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { DRAWER, drawerWidth } from '../../../components/dialog/index.ts';
import { IdText } from '../../../components/id-text/index.ts';
import {
  FirstLoad,
  Forbidden,
  ListEmpty,
  ListFailed,
} from '../../../components/list-state/index.ts';
import { StatusTag } from '../../../components/status-tag/index.ts';
import { tablePreset } from '../../../components/table-preset/index.ts';
import { ordersTexts } from '../../../texts/orders.ts';
import { subReasonName } from '../detail-writes/model.ts';
import { beijingTime, failureOf, platformLabel } from '../model.ts';
import {
  IMPORT_STATUS,
  PAGE_SIZE,
  failureName,
  failuresCsv,
  finished,
  kindName,
  rightsImportUrl,
  type ImportDetail,
  type ImportFailure,
} from './model.ts';

const t = ordersTexts.rightsImports;
const d = t.detail;
const c = t.columns;

type Status = 'loading' | 'ready' | 'failed' | 'forbidden';

function saveFailures({ import_id, failures }: ImportDetail): void {
  const url = URL.createObjectURL(new Blob([failuresCsv(failures)], { type: 'text/csv' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = d.downloadName(import_id);
  link.click();
  // The browser takes the file over after the click; releasing it at once can cancel the download.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function ImportDrawer({
  importId,
  onClose,
}: {
  readonly importId: string;
  readonly onClose: () => void;
}): ReactElement {
  const getProvider = useDataProvider();
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<Status>('loading');
  const [data, setData] = useState<ImportDetail>();

  useEffect(() => {
    let current = true;
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    custom<ImportDetail>({ url: rightsImportUrl(importId), method: 'get' }).then(
      (response) => {
        if (!current) return;
        setData(response.data);
        setStatus('ready');
      },
      (cause: unknown) => {
        if (!current) return;
        setData(undefined);
        setStatus(failureOf(cause) === 'forbidden' ? 'forbidden' : 'failed');
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, importId, attempt]);

  const read = () => {
    setStatus('loading');
    setAttempt((value) => value + 1);
  };

  let body: ReactElement;
  if (status === 'forbidden') body = <Forbidden name={d.name} />;
  else if (status === 'failed') body = <ListFailed name={d.name} onRetry={read} />;
  else if (data === undefined) body = <FirstLoad />;
  else {
    const reasonSub = data.reason_sub ?? null;
    const facts = [
      [d.id, <IdText key="id" value={data.import_id} full />],
      [c.kind, kindName(data.kind)],
      [c.platform, platformLabel(data.platform)],
      [c.status, <StatusTag key="status" value={data.status} mapping={IMPORT_STATUS} />],
      ...(data.kind === 'punish'
        ? [
            [
              d.reasonSub,
              reasonSub === null
                ? t.form.reasonSubAuto
                : reasonSub === 'none'
                  ? t.form.reasonSubNone
                  : (subReasonName(reasonSub) ?? reasonSub),
            ] as const,
          ]
        : []),
      [c.total, data.total_rows],
      [c.succeeded, data.succeeded_rows],
      [c.failed, data.failed_rows],
      [c.skipped, data.skipped_rows],
      [c.duplicate, data.duplicate_rows],
      [c.createdBy, data.created_by_name ?? t.creatorMissing],
      [c.createdAt, beijingTime(data.created_at)],
      [d.finishedAt, beijingTime(data.finished_at)],
    ] as const;
    body = (
      <Flex vertical gap={24}>
        {finished(data) ? null : <Alert type="info" showIcon message={d.pending} />}
        <Descriptions
          title={d.summary}
          column={1}
          size="small"
          colon={false}
          styles={{ label: { width: 112, flex: 'none' } }}
          items={facts.map(([label, children]) => ({ key: label, label, children }))}
        />
        <Flex vertical gap={12}>
          <Flex align="center" justify="space-between">
            <Typography.Title level={5} style={{ margin: 0 }}>
              {d.failures}
            </Typography.Title>
            {data.failures.length === 0 ? null : (
              <Button size="small" onClick={() => saveFailures(data)}>
                {d.download}
              </Button>
            )}
          </Flex>
          <Table<ImportFailure>
            {...tablePreset({
              minWidth: 480,
              total: data.failures.length,
              pagination: { pageSize: PAGE_SIZE, hideOnSinglePage: true },
            })}
            rowKey="row_no"
            columns={[
              { key: 'row', title: d.rowNo, dataIndex: 'row_no', width: 120 },
              { key: 'reason', title: d.reason, render: (_, row) => failureName(row.reason) },
            ]}
            dataSource={data.failures}
            locale={{
              emptyText: (
                <ListEmpty
                  name={d.failures}
                  description={
                    data.status === 'done'
                      ? d.noFailures
                      : data.status === 'failed'
                        ? d.stopped
                        : d.pending
                  }
                />
              ),
            }}
          />
        </Flex>
      </Flex>
    );
  }

  return (
    <Drawer
      open
      title={d.title}
      placement="right"
      width={drawerWidth(DRAWER.detail)}
      extra={
        <Button disabled={status === 'loading'} onClick={read}>
          {t.refresh}
        </Button>
      }
      rootStyle={{ outline: 'none' }}
      onClose={onClose}
    >
      {body}
    </Drawer>
  );
}
