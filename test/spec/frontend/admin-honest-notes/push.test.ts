// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { CODES, createServer, unregistered, withItem } from '../admin-messages/fixtures.ts';
import {
  FLOW_TIMEOUT,
  channelCell,
  main,
  mount,
  openChannels,
  settled,
  squash,
} from '../admin-messages/helpers.ts';
import { noteBeforeTable } from './table-notes.ts';

it(
  '[AC-F1-08ct-PUSH#1] 页头说明推送不会送达，推送与短信列仍按原样显示',
  async () => {
    const data = withItem('WD_FAILED', {
      sms_ready: false,
      sms_state: 'enabled_not_ready',
      sms_registrations: [unregistered(['amount'])],
    });
    const { server } = await mount(createServer(data));
    await openChannels('WD_FAILED');
    await settled(server);
    const table = channelCell('WD_FAILED', 'push').closest('table');
    expect(table).not.toBeNull();
    noteBeforeTable(main(), table!, ['推送通道未接入', '不会送达']);

    for (const code of CODES) {
      expect(squash(channelCell(code, 'push').textContent), code).not.toMatch(/未接入|未就绪/);
    }
    expect(squash(channelCell('WD_FAILED', 'sms').textContent)).toContain('开（未就绪）');
  },
  FLOW_TIMEOUT,
);
