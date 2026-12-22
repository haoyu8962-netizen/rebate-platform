import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { MIN, NOW_MS, iso, ok, received, setup, type Created } from '../manual-sync/kit.ts';
import { account } from '../wiring/db-kit.ts';
import { renewals, worker } from './worker-kit.ts';

const h = useHarness();
const timeout = 60_000;

const failures = [
  { kind: 'increment', code: 10072 },
  { kind: 'rights', code: '10210' },
  { kind: 'punish', code: 10211 },
  { kind: 'manual', code: 10072 },
] as const;

it.each(failures)(
  '[AC-B1-08zzm#13] $kind 窗口遇到大淘客 $code 应提示去大淘客续授权，同账号同日跨窗口只报一次',
  async ({ kind, code }) => {
    const s = await setup(h);
    const acc = await account(h.db, { app_id: s.appId, platform: 'taobao' });
    const body = { platform: 'taobao', from: iso(NOW_MS - MIN), to: iso(NOW_MS) };
    await ok<Created>(await s.post(body), 'create');
    const w = await worker(h.db, acc, s.f.clock);
    const manual = received(s.jobs()[0]!);
    const first = kind === 'manual' ? manual : w.window(kind);
    w.reply({ code });
    await expect(w.handle(first)).rejects.toMatchObject({ code: 'site_auth_invalid' });
    expect(renewals(w)).toHaveLength(1);
    expect(await w.cursors()).toEqual([]);
    w.clock.advanceMs(MIN);
    w.reply({ code: 10211 });
    const other = kind === 'manual' ? w.window('rights') : manual;
    await expect(w.handle(other)).rejects.toMatchObject({ code: 'site_auth_invalid' });
    expect(renewals(w)).toHaveLength(1);
    expect(await s.rows()).toMatchObject([{ status: 'running' }]);
    w.reply({ code: 0, data: { has_next: false } });
    await expect(w.handle({ ...manual, attempt: 2 })).resolves.toBeUndefined();
    expect(await s.rows()).toMatchObject([{ status: 'done' }]);
  },
  timeout,
);

it(
  '[AC-B1-08zzm#14] 同一账号持续失效应按北京时间换日再报，恢复后当日再次失效也再报',
  async () => {
    const acc = await account(h.db, { platform: 'taobao' });
    const w = await worker(h.db, acc);
    w.clock.set('2026-10-09T23:59:00+08:00');
    const job = w.window('rights');
    w.reply({ code: 10210 });
    await expect(w.handle(job)).rejects.toMatchObject({ code: 'site_auth_invalid' });
    expect(renewals(w)).toHaveLength(1);
    w.clock.advanceMs(MIN);
    const invalid = { code: 'site_auth_invalid' };
    await expect(w.handle({ ...job, attempt: 2 })).rejects.toMatchObject(invalid);
    expect(renewals(w)).toHaveLength(2);
    w.clock.advanceMs(MIN);
    await expect(w.handle({ ...job, attempt: 3 })).rejects.toMatchObject(invalid);
    expect(renewals(w)).toHaveLength(2);
    w.reply({ code: 0, data: { result: [], has_next: false } });
    await expect(w.handle({ ...job, attempt: 4 })).resolves.toBeUndefined();
    const end = new Date(String(job.payload.window_end));
    expect(await w.cursors()).toMatchObject([{ cursor_at: end }]);
    w.reply({ code: 10210 });
    await expect(w.handle(w.window('rights'))).rejects.toMatchObject(invalid);
    expect(renewals(w)).toHaveLength(3);
  },
  timeout,
);
