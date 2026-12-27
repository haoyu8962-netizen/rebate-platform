// @vitest-environment jsdom
// Dictionary texts with a stub server: the request bodies, who may edit, and what happens to the
// edits after a conflict or an answer that never came.
import { Refine } from '@refinedev/core';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AdminApiError, createDataProvider } from '../../providers/data/index.ts';
import { selectAdminMenuGroups } from '../../resources/index.ts';
import { dictItemsTexts as t } from '../../texts/dict-items.ts';
import { ConfigCenterPage } from '../config-center/index.ts';
import { DictItemsPage } from './index.ts';
import {
  baseOf,
  refusalOf,
  saveBody,
  storedText,
  textError,
  type DictClass,
  type DictItem,
} from './model.ts';

vi.setConfig({ testTimeout: 60_000 });

const item = (key: string, dictClass: DictClass, text: string | null = null): DictItem => ({
  key,
  class: dictClass,
  default_text: `默认 ${key}`,
  text,
  version: text === null ? null : 2,
});

let items: DictItem[] = [];
let version = '3';
let calls: { readonly method: string; readonly url: URL; readonly body: unknown }[] = [];
let onWrite: () => Response;
/** Holds back every read until it is resolved. */
let held: PromiseWithResolvers<undefined> | undefined;
const answer = (data: unknown, code = 0, status = 200): Response =>
  Response.json({ code, msg: '', data, trace_id: 't' }, { status });
const server: typeof globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  const method = init?.method ?? 'GET';
  calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
  if (method !== 'GET') return onWrite();
  await held?.promise;
  if (url.pathname.endsWith('/versions'))
    return answer({
      items: [2, 1].map((one) => ({
        key: url.searchParams.get('key'),
        version: one,
        text: one === 2 ? '线上' : '旧文案',
        created_by: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6c01',
        created_at: '2026-12-01T02:00:00Z',
      })),
      page: 1,
      page_size: 20,
      total: 2,
    });
  const prefix = url.searchParams.get('key_prefix') ?? '';
  const found = items.filter((one) => one.key.startsWith(prefix));
  return answer({
    items: found,
    page: 1,
    page_size: Number(url.searchParams.get('page_size')),
    total: found.length,
    dict_version: version,
  });
};
const writes = () => calls.filter((call) => call.method !== 'GET');

beforeEach(() => {
  items = [
    item('me.title', 'general'),
    item('me.tip', 'general', '线上'),
    item('perm.push', 'agreement'),
  ];
  version = '3';
  held = undefined;
  calls = [];
  onWrite = () => answer({ version: '4', keys: [] });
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

const mount = (...points: string[]) => mountAt('/config?view=texts', DictItemsPage, ...points);
async function mountAt(at: string, Page: typeof DictItemsPage, ...points: string[]): Promise<void> {
  render(
    <MemoryRouter initialEntries={[at]}>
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
          <Page access={{ can: (point: string) => points.includes(point) } as never} />
        </Refine>
      </ConfigProvider>
    </MemoryRouter>,
  );
  if (points.length > 0) await screen.findByRole('button', { name: t.editName('me.title') });
}
const button = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });
async function edit(key: string, text: string): Promise<void> {
  await press(t.editName(key));
  await act(async () => {
    fireEvent.change(screen.getByRole('textbox', { name: t.editor.label }), {
      target: { value: text },
    });
  });
  await press(t.editor.ok);
}
async function publish(): Promise<void> {
  await press(t.bar.publish);
  await press(t.confirm.publish);
}

it('[F1-10m-OPS-UNIT#8] 保存请求：以读到的最旧版本为准，与默认相同的文案存为使用默认，协议类才带法务确认人', () => {
  const general = item('me.title', 'general');
  const drafts = [
    { item: general, text: storedText(general, '新文案'), base: '12' },
    {
      item: item('me.tip', 'general', '线上'),
      text: storedText(general, '默认 me.title'),
      base: '9',
    },
  ];
  expect(baseOf(drafts)).toBe('9');
  expect(saveBody(drafts, '')).toEqual({
    changes: [
      { key: 'me.title', text: '新文案' },
      { key: 'me.tip', text: null },
    ],
    expected_version: '9',
  });
  expect(
    saveBody([{ item: item('perm.push', 'agreement'), text: '新', base: '1' }], ' 张三 '),
  ).toMatchObject({ legal_confirmed_by: '张三' });
});

it('[F1-10m-OPS-UNIT#9] 占位内容必须与默认文案一致，花括号要成对；服务端的违禁词写到对应那一条', () => {
  const one = { ...item('k', 'general'), default_text: '还有 {n} 笔，{n} 笔' };
  expect(textError(one, '{n} 笔')).toBeUndefined();
  expect(textError(one, '没有了')).toBe(t.editor.missing('{n}'));
  expect(textError(one, '{n} {m}')).toBe(t.editor.extra('{m}'));
  expect(textError(one, '{n} }')).toBe(t.editor.brace);
  expect(textError(one, ' ')).toBe(t.editor.required);
  const refused = new AdminApiError({
    code: 20001,
    msg: '',
    data: { fields: ['changes[0].text', 'changes[1].text', '词一', '词二'] },
    httpStatus: 200,
    kind: 'api',
  } as never);
  expect(refusalOf(refused, ['a', 'b']).byKey).toEqual({
    a: t.errors.text,
    b: t.errors.words('词一、词二'),
  });
});

it('[F1-10m-OPS-UNIT#10] 按分类的权限决定能不能改；没有任何文案权限时不发请求', async () => {
  await mount('config.general');
  expect(button(t.editName('me.title')).disabled).toBe(false);
  expect(button(t.editName('perm.push')).disabled).toBe(true);
  cleanup();
  calls = [];
  await mount();
  expect(screen.getByText(t.forbidden)).toBeTruthy();
  expect(calls).toEqual([]);
});

it('[F1-10m-OPS-UNIT#11] 批量发布一次提交；一次只能改同一类文案', async () => {
  await mount('config.general', 'content.agreement');
  await edit('me.title', '新标题');
  await edit('me.tip', '新提示');
  expect(button(t.editName('perm.push')).disabled).toBe(true);
  await publish();
  await waitFor(() => expect(screen.queryByText(t.bar.note)).toBeNull());
  expect(writes()).toHaveLength(1);
  expect(writes()[0]).toMatchObject({
    method: 'PUT',
    body: {
      changes: [
        { key: 'me.title', text: '新标题' },
        { key: 'me.tip', text: '新提示' },
      ],
      expected_version: '3',
    },
  });
});

it('[F1-10m-OPS-UNIT#12] 版本冲突：保留输入、读回最新内容，不自动重发，再发布时用新版本', async () => {
  await mount('config.general');
  await edit('me.title', '我的标题');
  onWrite = () => {
    items = items.map((one) => (one.key === 'me.title' ? { ...one, text: '别人的标题' } : one));
    version = '4';
    return answer({ resource: 'dict_item' }, 20902, 409);
  };
  await publish();
  expect(await screen.findByText(t.notice.conflict)).toBeTruthy();
  expect(writes()).toHaveLength(1);
  onWrite = () => answer({ version: '5', keys: ['me.title'] });
  await press(t.bar.publish);
  const dialog = within(screen.getByRole('dialog'));
  expect(dialog.getByText('别人的标题')).toBeTruthy();
  expect(dialog.getByText('我的标题')).toBeTruthy();
  await press(t.confirm.publish);
  await waitFor(() => expect(writes()).toHaveLength(2));
  expect(writes()[1]!.body).toMatchObject({ expected_version: '4' });
});

it('[F1-10m-OPS-UNIT#13] 结果未知：重新读取后已生效的修改移除并说明，不重发', async () => {
  await mount('config.general');
  await edit('me.title', '新标题');
  onWrite = () => {
    items = items.map((one) => (one.key === 'me.title' ? { ...one, text: '新标题' } : one));
    version = '4';
    throw new TypeError('connection reset');
  };
  await publish();
  expect(await screen.findByText(t.notice.unknownApplied)).toBeTruthy();
  expect(screen.queryByText(t.bar.note)).toBeNull();
  expect(writes()).toHaveLength(1);
});

it('[F1-10m-OPS-UNIT#14] 协议类文案必须填法务确认人才能发布', async () => {
  await mount('content.agreement');
  await edit('perm.push', '新的说明');
  await publish();
  expect(await screen.findByText(t.confirm.legalRequired)).toBeTruthy();
  expect(writes()).toHaveLength(0);
  fireEvent.change(screen.getByRole('textbox', { name: t.confirm.legal }), {
    target: { value: '法务' },
  });
  await press(t.confirm.publish);
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]!.body).toMatchObject({ legal_confirmed_by: '法务' });
});

it('[F1-10m-OPS-UNIT#15] 回滚到旧版本：确认前后内容，请求带键、目标版本与读到的字典版本', async () => {
  await mount('config.general');
  await press(t.historyName('me.tip'));
  await screen.findByText('旧文案');
  expect(screen.queryByRole('button', { name: t.versions.rollbackName(2) })).toBeNull();
  await press(t.versions.rollbackName(1));
  expect(screen.getByText(t.confirm.rollbackEffect(1))).toBeTruthy();
  await press(t.confirm.rollback);
  await waitFor(() => expect(writes()).toHaveLength(1));
  expect(writes()[0]!.url.pathname).toBe('/admin/v1/dict-items/rollback');
  expect(writes()[0]!.body).toEqual({ keys: ['me.tip'], to_version: 1, expected_version: '3' });
});

it('[F1-10m-REVIEW-UNIT#1] 冲突后的重读还没回来时不能再改，免得新改的被旧内容盖掉', async () => {
  await mount('config.general');
  await edit('me.title', '我的标题');
  onWrite = () => answer(null, 20902, 409);
  held = Promise.withResolvers<undefined>();
  await publish();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(button(t.editName('me.tip')).disabled).toBe(true);
  await act(async () => held?.resolve(undefined));
  await waitFor(() => expect(button(t.editName('me.tip')).disabled).toBe(false));
});

it('[F1-10m-REVIEW-UNIT#2] 有待发布的修改时，刷新或关标签页由浏览器先确认', async () => {
  await mount('config.general');
  const leaving = () => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(leaving()).toBe(false);
  await edit('me.title', '我的标题');
  expect(leaving()).toBe(true);
});

it('[F1-10m-REVIEW-UNIT#5] 只有资金术语或协议文案权限的账号：菜单里有配置中心，进去就是文案字典', async () => {
  for (const point of ['content.fund_terms', 'content.agreement']) {
    const menus = selectAdminMenuGroups({ isSuper: false, permissions: [point] });
    expect(menus.flatMap(({ items }) => items.map(({ id }) => String(id)))).toContain('config');
    await mountAt('/config', ConfigCenterPage, point);
    expect(calls.map(({ url }) => url.pathname)).not.toContain('/admin/v1/config-items');
    cleanup();
  }
});
