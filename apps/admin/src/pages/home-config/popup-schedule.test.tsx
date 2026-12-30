// The pending scheduled publish (shown, cancelled, gone meanwhile) and the popup's animation
// (checked before the upload, sent, written into the popup section by its form).
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { HomeConfigPage } from './HomeConfigPage.tsx';
import { scheduleTime, type PageConfig } from './model.ts';
import { lottieError, lottieProblem, ratioDiffers } from './popup-asset.ts';
import type { Json } from './slots/convert.ts';
import { SlotDrawer } from './slots/SlotDrawer.tsx';
import { SLOTS, slotErrors } from './slots/slots.ts';

vi.setConfig({ testTimeout: 60_000 });

const p = t.popupAsset;
const PAGE: PageConfig = {
  page_key: 'home',
  current_version: 4,
  gray_version: null,
  gray_percent: 0,
  revision: 19,
  latest_version: 8,
  updated_by: 'ops',
  updated_at: '2026-12-01T02:00:00Z',
  scheduled: {
    version: 8,
    gray_percent: 100,
    publish_at: '2026-12-31T02:00:00Z',
    scheduled_by: 'ops',
  },
};
const LOTTIE = { v: '5.7', fr: 30, ip: 0, op: 60, w: 300, h: 400, layers: [], assets: [] };
const POPUP = [
  { id: 'hero', type: 'banner' },
  { id: 'pop', type: 'popup', props: { title: 'x' } },
];
const POPUP_SLOT = SLOTS.find((slot) => slot.kind === 'popup')!;
/** A popup the App shows, with a key no form knows. */
const SHOWN: Json = {
  id: 'pop',
  type: 'popup',
  props: { title: 'x', image: 'I', daily_max: 1, time_window: ['09:00', '22:00'] },
  data_source: { kind: 'static', items: [] },
};

let page: PageConfig;
let calls: { readonly method: string; readonly url: URL; readonly body: unknown }[] = [];
let onWrite: () => Response;
const answer = (data: unknown, code = 0, status = 200): Response =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status });
const server: typeof globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? 'GET';
  calls.push({ method, url, body: init?.body });
  if (method !== 'GET') return onWrite();
  if (url.pathname === '/admin/v1/pages')
    return answer({ items: [page], page: 1, page_size: 200, total: 1 });
  if (url.pathname === '/admin/v1/pages/home') return answer(page);
  if (url.pathname === '/admin/v1/pages/home/versions')
    return answer({ items: [], page: 1, page_size: 20, total: 0 });
  return answer({
    page_key: 'home',
    version: 8,
    status: 'draft',
    render_count: 0,
    error_count: 0,
    publisher: null,
    publish_at: null,
    created_by: 'ops',
    created_at: '2026-12-01T02:00:00Z',
    sections: POPUP,
  });
};
const writes = () => calls.filter((call) => call.method !== 'GET');

beforeEach(() => {
  page = PAGE;
  calls = [];
  onWrite = () => answer({});
  vi.stubGlobal('matchMedia', (media: string) => ({
    media,
    matches: false,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function mount(element: React.ReactElement) {
  render(
    <ConfigProvider button={{ autoInsertSpace: false }}>
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch: server,
          getToken: () => 'admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        <MemoryRouter>{element}</MemoryRouter>
      </Refine>
    </ConfigProvider>,
  );
}
const openPage = async () => {
  mount(<HomeConfigPage access={{ can: () => true } as never} />);
  return screen.findByRole('button', { name: t.actions.cancelSchedule });
};
const press = (element: HTMLElement) =>
  act(async () => {
    fireEvent.click(element);
  });
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });

it('[F1-10m-OPS-UNIT#16] 有定时发布时写明版本与时间、不能再发布；取消带当前修订号，只发一次', async () => {
  const cancel = await openPage();
  expect(screen.getByText(t.scheduled.title(8, 100, '2026-12-31 10:00'))).toBeTruthy();
  expect(button(t.actions.publish).disabled).toBe(true);
  await press(cancel);
  onWrite = () => {
    page = { ...PAGE, revision: 20, scheduled: null };
    return answer(page);
  };
  const dialog = await screen.findByRole('dialog');
  await press(within(dialog).getByRole('button', { name: t.scheduled.cancelSubmit }));
  await waitFor(() => expect(button(t.actions.publish).disabled).toBe(false));
  expect(writes()).toHaveLength(1);
  expect(writes()[0]!.method).toBe('DELETE');
  expect(writes()[0]!.url.pathname).toBe('/admin/v1/pages/home/schedule');
  expect(writes()[0]!.url.searchParams.get('expected_revision')).toBe('19');
});

it('[F1-10m-OPS-UNIT#17] 取消时已经没有待生效的定时发布：说明原因并读回最新状态', async () => {
  const cancel = await openPage();
  await press(cancel);
  onWrite = () => {
    page = { ...PAGE, scheduled: null };
    return answer(null, 30701, 404);
  };
  const dialog = await screen.findByRole('dialog');
  await press(within(dialog).getByRole('button', { name: t.scheduled.cancelSubmit }));
  expect(await screen.findByText(t.scheduled.gone)).toBeTruthy();
  await waitFor(() => expect(button(t.actions.publish).disabled).toBe(false));
  expect(writes()).toHaveLength(1);
});

it('[F1-10m-OPS-UNIT#18] 定时时间须晚于现在且在 30 天内', () => {
  const now = Date.parse('2026-12-01T00:00:00+08:00');
  expect(scheduleTime('2026-12-01 00:01', now)).toBe('2026-12-01T00:01:00+08:00');
  expect(scheduleTime('2026-12-31 00:00', now)).toBe('2026-12-31T00:00:00+08:00');
  expect(scheduleTime('2026-12-31 00:01', now)).toBeUndefined();
  expect(scheduleTime('2026-12-01 00:00', now)).toBeUndefined();
  expect(scheduleTime('', now)).toBeUndefined();
});

it('[F1-10m-OPS-UNIT#19] 素材上传前按限制拦下：格式、大小、时长、外部图片', async () => {
  const problem = (change: object) => lottieProblem(JSON.stringify({ ...LOTTIE, ...change }));
  expect(problem({})).toBeUndefined();
  expect(problem({ op: 90 })).toBeUndefined();
  expect(problem({ op: 91 })).toBe('lottieTooLong');
  expect(problem({ op: 0 })).toBe('lottieTooLong');
  expect(problem({ layers: undefined })).toBe('lottieFormat');
  expect(problem({ assets: [{ p: 'img_0.png', u: 'images/' }] })).toBe('lottieExternal');
  expect(problem({ assets: [{ p: 'data:image/png;base64,AA' }] })).toBeUndefined();
  expect(lottieProblem('PK')).toBe('lottieFormat');
  expect(await lottieError(new File([JSON.stringify(LOTTIE)], 'a.json'))).toBeUndefined();
  const big = new File([new Uint8Array(300 * 1024 + 1)], 'a.json');
  expect(await lottieError(big)).toBe(p.errors.lottieTooLarge);
});

it('[F1-10m-OPS-UNIT#20] 动画必须同时有静态图；两者比例相差超过 2% 才提醒', () => {
  expect(slotErrors(POPUP_SLOT, SHOWN)).toEqual({});
  const { image, ...props } = SHOWN['props'] as Json;
  expect(image).toBe('I');
  const alone = { ...SHOWN, props: { ...props, lottie: { url: 'L', sha256: 's' } } };
  expect(slotErrors(POPUP_SLOT, alone)).toEqual({ 'props.image': p.needImage });
  expect(ratioDiffers({ width: 300, height: 400 }, { width: 600, height: 800 })).toBe(false);
  expect(ratioDiffers({ width: 300, height: 400 }, { width: 600, height: 820 })).toBe(true);
});

it('[F1-10m-OPS-UNIT#21] 选择动画即上传，成功后填入弹窗；服务端拒绝时原因写在动画下、原内容不变', async () => {
  const onFill = vi.fn();
  mount(
    <SlotDrawer
      slot={POPUP_SLOT}
      section={SHOWN}
      refused={[]}
      onClose={() => {}}
      onFill={onFill}
    />,
  );
  const choose = () =>
    act(async () => {
      fireEvent.change(document.querySelectorAll('input[type="file"]')[0]!, {
        target: { files: [new File([JSON.stringify(LOTTIE)], 'pop.json')] },
      });
    });
  onWrite = () => answer({ fields: ['file'], reason: 'external_ref' }, 20001);
  await choose();
  expect(await screen.findByText(p.errors.lottieExternal)).toBeTruthy();
  expect(screen.queryByText('stored')).toBeNull();
  onWrite = () => answer({ url: 'stored', sha256: 'a', bytes: 9, width: 300, height: 400 });
  await choose();
  expect(await screen.findByText('stored')).toBeTruthy();
  expect(writes()).toHaveLength(2);
  expect((writes()[1]!.body as FormData).get('kind')).toBe('lottie');
  expect(writes()[1]!.url.pathname).toBe('/admin/v1/pages/popup-assets');
  await press(button(t.slots.fill));
  expect(onFill).toHaveBeenCalledWith({
    ...SHOWN,
    props: { ...(SHOWN['props'] as Json), lottie: { url: 'stored', sha256: 'a' } },
  });
});
