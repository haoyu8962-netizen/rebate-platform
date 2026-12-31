import {
  MAX_EVIDENCE_BYTES,
  NOW,
  activateUrl,
  failure,
  ok,
  type Server,
} from '../admin-union-pids/fixtures.ts';

// 原夹具默认所有写入都要凭证。这里只给指定推广位的下一次启用模拟有效的 sudo 窗口。
export function allowActivation(server: Server, id: string) {
  server.once('POST', activateUrl(id), ({ form }) => {
    const row = server.state.find((item) => item.pid_id === id)!;
    const time = form?.get('hjy_ignore_confirmed_at');
    const file = form?.get('hjy_ignore_evidence');
    if (
      typeof time !== 'string' ||
      !Number.isFinite(Date.parse(time)) ||
      Date.parse(time) > NOW ||
      !(file instanceof Blob) ||
      file.size === 0 ||
      file.size > MAX_EVIDENCE_BYTES ||
      !['image/png', 'image/jpeg'].includes(file.type)
    )
      return failure(20001, { fields: ['hjy_ignore_confirmed_at', 'hjy_ignore_evidence'] });
    if (row.status !== 'pending' || form?.get('expected_row_version') !== String(row.row_version))
      return failure(20902, { resource: 'union_pid' });
    if (
      server.state.some(
        (other) =>
          other.status === 'active' &&
          other.platform === row.platform &&
          other.pid_scene === row.pid_scene,
      )
    )
      return failure(30155);
    row.status = 'active';
    row.hjy_ignore_confirmed_at = time;
    row.hjy_ignore_evidence_path = `union-pids/${id}/hjy.png`;
    row.row_version += 1;
    return ok(row);
  });
}
