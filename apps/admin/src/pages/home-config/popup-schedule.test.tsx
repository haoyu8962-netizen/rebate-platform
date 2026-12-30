// The pending scheduled publish (shown, cancelled, gone meanwhile) and the popup files (checked
// before the upload, sent, written into the popup section of the page text).
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDataProvider } from '../../providers/data/index.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { HomeConfigPage } from './HomeConfigPage.tsx';
import { scheduleTime, type PageConfig } from './model.ts';
import { PopupAssetDialog } from './PopupAssetDialog.tsx';
import { assetError, insertAssets, lottieProblem, ratioDiffers } from './popup-asset.ts';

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
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
const png = () => new File([PNG], 'pop.png', { type: 'image/png' });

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
  expect(await assetError('image', png())).toBeUndefined();
  expect(await assetError('image', new File(['GIF89a..'], 'a.png'))).toBe(p.errors.imageFormat);
  const big = new File([new Uint8Array(300 * 1024 + 1)], 'a.json');
  expect(await assetError('lottie', big)).toBe(p.errors.lottieTooLarge);
});

it('[F1-10m-OPS-UNIT#20] 素材只写进弹窗卡；动画必须同时有静态图；没有弹窗卡时说明', () => {
  const text = JSON.stringify(POPUP);
  const lottie = { url: 'L', sha256: 's', bytes: 1 };
  const image = { url: 'I', sha256: 'x', bytes: 1 };
  const both = insertAssets(text, { lottie, image });
  expect('text' in both && JSON.parse(both.text)).toEqual([
    POPUP[0],
    {
      id: 'pop',
      type: 'popup',
      props: { title: 'x', image: 'I', lottie: { url: 'L', sha256: 's' } },
    },
  ]);
  expect(insertAssets(text, { lottie })).toEqual({ error: p.needImage });
  expect(insertAssets('[]', { image })).toEqual({ error: p.noPopup });
  expect(insertAssets('{', { image })).toEqual({ error: p.notReadable });
  expect(ratioDiffers({ width: 300, height: 400 }, { width: 600, height: 800 })).toBe(false);
  expect(ratioDiffers({ width: 300, height: 400 }, { width: 600, height: 820 })).toBe(true);
});

it('[F1-10m-OPS-UNIT#21] 选择静态图即上传，成功后填入；服务端拒绝时原因写在该素材下、不能填入', async () => {
  const onInsert = vi.fn();
  mount(<PopupAssetDialog text={JSON.stringify(POPUP)} onClose={() => {}} onInsert={onInsert} />);
  const choose = () =>
    act(async () => {
      fireEvent.change(document.querySelectorAll('input[type="file"]')[1]!, {
        target: { files: [png()] },
      });
    });
  onWrite = () => answer({ fields: ['file'], reason: 'format' }, 20001);
  await choose();
  expect(await screen.findByText(p.errors.imageFormat)).toBeTruthy();
  expect(button(p.insert).disabled).toBe(true);
  onWrite = () => answer({ url: 'stored', sha256: 'a', bytes: 9 });
  await choose();
  expect(await screen.findByText('stored')).toBeTruthy();
  expect(writes()).toHaveLength(2);
  expect((writes()[1]!.body as FormData).get('kind')).toBe('image');
  expect(writes()[1]!.url.pathname).toBe('/admin/v1/pages/popup-assets');
  await press(button(p.insert));
  expect(JSON.parse(String(onInsert.mock.calls[0]?.[0]))[1].props.image).toBe('stored');
});
