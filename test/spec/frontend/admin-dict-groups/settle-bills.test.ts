// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import { BATCH, BILL, createServer } from '../admin-settle-bills/fixtures.ts';
import {
  BATCH_COLUMN,
  FLOW_TIMEOUT,
  cellText,
  idRow,
  idRows,
  mount,
  openBill,
} from '../admin-settle-bills/helpers.ts';

it(
  '[AC-F1-08czj#4] 月结批次类型显示首批与补充批次',
  async () => {
    const server = createServer();
    await mount(server);
    await openBill(server, BILL.settled, BATCH.doneMain);
    await waitFor(() => expect(idRows(BATCH.doneSupplement)).toHaveLength(1));
    expect(cellText(idRow(BATCH.doneMain), BATCH_COLUMN.kind).trim()).toBe('首批');
    expect(cellText(idRow(BATCH.doneSupplement), BATCH_COLUMN.kind).trim()).toBe('补充批次');
  },
  FLOW_TIMEOUT,
);
