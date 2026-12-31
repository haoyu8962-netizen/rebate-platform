import { expect, it } from 'vitest';
import { ENTRIES, list, record, services } from '../../infra/staging/kit.ts';

it('[AC-B1-30b#14] staging 只有 admin 只读挂载可缺的媒体凭据目录', () => {
  const all = services();
  const recipients: string[] = [];
  for (const entry of ENTRIES) {
    for (const volume of list(record(all[entry])['volumes'] ?? [])) {
      const [source, target] =
        typeof volume === 'string'
          ? volume.split(':')
          : [record(volume)['source'], record(volume)['target']];
      if (![source, target].some((path) => String(path).includes('couli-media'))) continue;
      recipients.push(entry);
      expect(volume).toMatchObject({
        type: 'bind',
        source: '/etc/couli-media',
        target: '/run/couli-media',
        read_only: true,
        bind: { create_host_path: true },
      });
    }
  }
  expect(recipients).toEqual(['admin']);
});
