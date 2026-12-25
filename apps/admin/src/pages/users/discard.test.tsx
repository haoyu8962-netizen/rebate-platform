// @vitest-environment jsdom
// Leaving a dialog of the users pages: closes at once while nothing is filled in, asks before
// typed content is dropped, and Esc does nothing meanwhile (【调等级】【改上级】 close on Esc: pinned by
// AC-DSX-51a-RELATIONS#1 / #2).
import { Refine } from '@refinedev/core';
import {
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState, type ReactElement } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAccessControl } from '../../providers/access-control/index.ts';
import { createDataProvider } from '../../providers/data/index.ts';
import { componentsTexts } from '../../texts/components.ts';
import { usersTexts } from '../../texts/users.ts';
import { UsersExportEntries } from './ExportUsers.tsx';
import type { UserDetail } from './model.ts';
import { ReasonModal } from './ReasonModal.tsx';
import { InviterChangeDialog } from './relations/InviterChangeDialog.tsx';
import { LevelChangeDialog } from './relations/LevelChangeDialog.tsx';
import { useRiskStateActions } from './RiskStateActions.tsx';
import { useUnionBindingActions } from './UnionBindingActions.tsx';

configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 30_000 });

const ask = componentsTexts.discard;
const CANCEL = '取消';
// antd puts a space between the two characters of a button.
const DROP = /^放\s*弃$/;
const REASON = '用户来电核对，已核实';

const USER = {
  user_id: '0199a3b4-5c6d-7e8f-9a0b-1c2d3e4f6a01',
  nickname: '小凑',
  level: 'L2',
  inviter_user_id: null,
  risk: { state: 'normal', row_version: 0 },
  union_bindings: [{ platform: 'taobao', status: 'active', row_version: 7, blocked_reason: null }],
} as unknown as UserDetail;

const ACCESS = createAccessControl({ isSuper: true, permissions: [] });

let sent: string[];

beforeEach(() => {
  sent = [];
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

function mount(element: ReactElement): void {
  const fetch: typeof globalThis.fetch = (input) => {
    sent.push(new URL(String(input)).pathname);
    return Promise.reject(new TypeError('offline'));
  };
  render(
    <MemoryRouter>
      <Refine
        dataProvider={createDataProvider({
          baseUrl: 'https://admin.example.test',
          fetch,
          getToken: () => 'admin-token',
          onError: () => {},
        })}
        options={{ disableTelemetry: true }}
      >
        {element}
      </Refine>
    </MemoryRouter>,
  );
}

function Risk(): ReactElement {
  const actions = useRiskStateActions({ user: USER, access: ACCESS, onUserChange: () => {} });
  return (
    <>
      {actions.buttons}
      {actions.element}
    </>
  );
}

function Binding(): ReactElement {
  const actions = useUnionBindingActions({ user: USER, access: ACCESS, onUserChange: () => {} });
  return (
    <>
      {actions.render?.(USER.union_bindings[0]!)}
      {actions.element}
    </>
  );
}

const dialog = (): HTMLElement => screen.getByRole('dialog');
const press = (name: string, root: HTMLElement = dialog()): void => {
  fireEvent.click(within(root).getByRole('button', { name }));
};
const escape = (): void => {
  fireEvent.keyDown(dialog(), { key: 'Escape', code: 'Escape', keyCode: 27 });
};
const type = (value: string): void => {
  fireEvent.change(dialog().querySelector('textarea')!, { target: { value } });
};
const asked = (): boolean => screen.queryByText(ask.title) !== null;

/** A dialog its caller renders only while open. */
function Host({ of }: { readonly of: (onClose: () => void) => ReactElement }): ReactElement | null {
  const [open, setOpen] = useState(true);
  return open ? of(() => setOpen(false)) : null;
}

const CASES: readonly (readonly [name: string, open: () => void])[] = [
  [
    '查看完整手机号',
    () =>
      mount(
        <Host
          of={(close) => <ReasonModal initialReason="" onCancel={close} onConfirm={() => {}} />}
        />,
      ),
  ],
  [
    '调等级',
    () =>
      mount(
        <Host
          of={(close) => <LevelChangeDialog user={USER} onClose={close} onUserChange={() => {}} />}
        />,
      ),
  ],
  [
    '改上级',
    () =>
      mount(
        <Host
          of={(close) => (
            <InviterChangeDialog
              user={USER}
              onClose={close}
              onUserChange={() => {}}
              locked={false}
              onLocked={() => {}}
            />
          )}
        />,
      ),
  ],
  [
    '冻结',
    () => {
      mount(<Risk />);
      press(usersTexts.riskState.actions.freeze, document.body);
    },
  ],
  [
    '重置授权',
    () => {
      mount(<Binding />);
      fireEvent.click(screen.getByRole('button', { name: /重置授权/ }));
    },
  ],
];

const ESC_CLOSES: readonly string[] = ['调等级', '改上级'];

async function closed(): Promise<void> {
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

it.each(CASES)(
  '[AC-ADMUI-FIX-users-orders#1] %s：没填内容时【取消】直接关闭，不询问',
  async (_name, open) => {
    open();
    press(CANCEL);
    expect(asked()).toBe(false);
    await closed();
  },
);

it.each(CASES)(
  '[AC-ADMUI-FIX-users-orders#2] %s：填了原因后【取消】和右上角先问；继续填写时内容还在，放弃才关',
  async (name, open) => {
    open();
    type(REASON);
    if (!ESC_CLOSES.includes(name)) escape();
    expect(dialog().querySelector('textarea')!.value).toBe(REASON);
    expect(asked()).toBe(false);

    press(CANCEL);
    expect(await screen.findByText(ask.title)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: ask.keep }));
    expect(dialog().querySelector('textarea')!.value).toBe(REASON);

    press('Close');
    fireEvent.click(await screen.findByRole('button', { name: DROP }));
    await closed();
    expect(sent).toEqual([]);
  },
);

it('[AC-ADMUI-FIX-users-orders#3] 填了又清空等于没填：【取消】直接关闭', async () => {
  mount(
    <Host
      of={(close) => <LevelChangeDialog user={USER} onClose={close} onUserChange={() => {}} />}
    />,
  );
  type(REASON);
  type('');
  press(CANCEL);
  expect(asked()).toBe(false);
  await closed();
});

const openExport = (): void => {
  mount(<UsersExportEntries risk="all" riskText="全部" canReveal />);
  press(usersTexts.export.action, document.body);
};

it('[AC-ADMUI-FIX-users-orders#4] 导出：勾选完整手机号后【取消】先问，没勾选时直接关闭', async () => {
  openExport();
  fireEvent.click(within(dialog()).getByRole('checkbox'));
  type(REASON);
  escape();
  press(CANCEL);
  expect(await screen.findByText(ask.title)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: ask.keep }));
  fireEvent.click(within(dialog()).getByRole('checkbox'));
  press(CANCEL);
  await closed();
  expect(sent).toEqual([]);
});

it('[AC-ADMUI-FIX-users-orders#5] 导出结果未知：提示先核对【导出记录】，不自动重发，【取消】直接关闭', async () => {
  openExport();
  press(usersTexts.export.submit);
  expect(await within(dialog()).findByText(usersTexts.export.unknown)).toBeTruthy();
  expect(sent).toHaveLength(1);
  press(CANCEL);
  expect(asked()).toBe(false);
  await closed();
  expect(sent).toHaveLength(1);
});
