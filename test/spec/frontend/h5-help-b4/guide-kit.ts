import { act, waitFor } from '@testing-library/react';
import type { UserEvent } from '@testing-library/user-event';
import { afterEach, expect, vi } from 'vitest';
import type { BridgeMethodName, BridgeMethods, Capability } from '@couli/bridge-sdk';
import type { HelpPageProps } from '../../../../apps/h5/src/entries/app/pages/help/index.ts';
import { entry } from '../h5-help/helpers.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

/** 用例里改过的全局属性，用完还原。 */
const restores: (() => void)[] = [];

// 「已读」只记在页面内存里（app-help.md §2「进度」），同一测试文件的用例共用一份模块内存。
// 这里直接清空只为隔离用例，等同「页面关掉重开从头算」；不作断言依据。用 glob 取，文件不存在时
// 是空表：还没有新手课程的基线上用例照常跑到断言，不会整个文件加载失败。
const progressModules = import.meta.glob<{ lessonProgress: { read: readonly number[] } }>(
  '../../../../apps/h5/src/entries/app/pages/help/lesson-progress.ts',
  { eager: true },
);

afterEach(() => {
  for (const { lessonProgress } of Object.values(progressModules)) lessonProgress.read = [];
  for (const restore of restores.splice(0).reverse()) restore();
});

/** 五课的课名与顺序（app-help.md §2「课程目录」）。 */
export const LESSONS = [
  '在凑狸找商品',
  '看懂优惠券和预估返利',
  '从凑狸去平台下单',
  '付款后查看订单',
  '收货后核对结算',
] as const;

/**
 * 分平台练习：平台名、标题、搜索词（app-help.md §2「分平台练习」），以及桥参数里的平台编码
 * （contracts/routes.json 的 Search.platform）。
 */
export const PLATFORM_LESSONS = [
  { name: '淘宝', title: '怎么用券？', query: '牛奶', platform: 'taobao' },
  { name: '京东', title: '怎么比较同款？', query: '耳机', platform: 'jd' },
  { name: '拼多多', title: '怎么看拼单价？', query: '抽纸', platform: 'pdd' },
] as const;

/** 订单问题自查的四个标签（app-help.md §2「订单问题自查」）。 */
export const ISSUES = ['订单未显示', '金额有差异', '还没结算', '返利失效'] as const;

export const BACK_GUIDE = '返回课程目录';
export const BACK_HOME = '返回帮助首页';
export const MARK_NEXT = '标为已读，下一课';
export const MARK_FINISH = '标为已读，返回目录';
export const ORDERS_BUTTON = '查看我的订单';
/** 订单练习打不开时的操作路径，规格 §2「练习按钮打不开时」写明的原文。 */
export const ORDERS_PATH = '回到凑狸，点底部「订单」，查看自己的订单。';

type HelpBridge = NonNullable<HelpPageProps['bridge']>;
type NavTarget = BridgeMethods['nav.open']['params'];

export interface PracticeBridgeOptions {
  /** 默认在 App 内。 */
  inApp?: boolean;
  /** 原生没有的桥方法。 */
  missing?: readonly BridgeMethodName[];
  /** nav.open 的结果；默认打开成功。 */
  nav?: () => Promise<BridgeMethods['nav.open']['result']>;
  /** app.getConfig 可读到的 features；默认三个平台的两个开关都为 on。 */
  features?: Readonly<Record<string, unknown>>;
  /** app.getConfig 直接失败。 */
  configError?: Error;
}

export const ALL_ON = {
  platform_status: { taobao: 'on', jd: 'on', pdd: 'on' },
  search_status: { taobao: 'on', jd: 'on', pdd: 'on' },
} as const;

/** 假桥：只有帮助页会用到的方法；调用别的方法直接报错。 */
export function practiceBridge(options: PracticeBridgeOptions = {}) {
  const supported: readonly BridgeMethodName[] = [
    'app.getEnv',
    'app.getConfig',
    'nav.open',
    'cs.open',
  ];
  const has = vi.fn((method: BridgeMethodName) =>
    supported.includes(method) && !(options.missing ?? []).includes(method)
      ? ({ method } as Capability<BridgeMethodName>)
      : null,
  );
  const call = vi.fn(async (handle: { method: string }, params: unknown): Promise<unknown> => {
    if (handle.method === 'nav.open') return options.nav?.() ?? { opened: true };
    if (handle.method === 'app.getConfig') {
      if (options.configError !== undefined) throw options.configError;
      // 契约：只返回 keys 点名的子集。
      const { keys } = params as BridgeMethods['app.getConfig']['params'];
      return { values: keys.includes('features') ? { features: options.features ?? ALL_ON } : {} };
    }
    if (handle.method === 'cs.open') return { opened: true };
    throw new Error(`Unexpected fake bridge call: ${handle.method}`);
  });
  const bridge: HelpBridge = {
    isInApp: () => options.inApp !== false,
    has: has as unknown as HelpBridge['has'],
    call: call as unknown as HelpBridge['call'],
  };
  const calls = (method: BridgeMethodName) =>
    call.mock.calls.filter(([handle]) => handle.method === method).map(([, params]) => params);
  return {
    bridge,
    calls,
    /** nav.open 收到的目标；没带 params 与空 params 同义，统一成 {}。 */
    navTargets: () =>
      (calls('nav.open') as NavTarget[]).map(({ route, params }) => ({
        route,
        params: params ?? {},
      })),
  };
}

function squash(text: string | null): string {
  return (text ?? '').replace(/\s+/g, '');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const PROGRESS = /已读\s*\d\s*\/\s*5\s*课/;
const DIRECTORY_MAIN = /^(?:开始学习|继续第\s*\d\s*课|从头复习)$/;
const GUIDE_CARD = /^新手指南/;

/** 等到课程目录出现，返回去掉空白的进度，如「已读0/5课」。 */
export async function progress(): Promise<string> {
  return squash((await screen.findByText(PROGRESS)).textContent);
}

/** 首页点「新手指南」卡进课程目录。 */
export async function openGuide(user: UserEvent): Promise<void> {
  await screen.findByRole('button', { name: GUIDE_CARD });
  await user.click(entry(GUIDE_CARD));
  await screen.findByText(PROGRESS);
}

/** 页面重挂后可能停在课程目录，也可能回到首页；都走到课程目录为止。 */
export async function reachDirectory(user: UserEvent): Promise<void> {
  await waitFor(() =>
    expect(
      screen.queryByText(PROGRESS) ?? screen.queryByRole('button', { name: GUIDE_CARD }),
    ).not.toBeNull(),
  );
  if (screen.queryByText(PROGRESS) === null) await openGuide(user);
}

/** 课程目录的主按钮，返回去掉空白的按钮字，如「继续第2课」。 */
export function directoryMain(): string {
  return squash(entry(DIRECTORY_MAIN).textContent);
}

export async function tapDirectoryMain(user: UserEvent): Promise<void> {
  await user.click(entry(DIRECTORY_MAIN));
}

/** 课程目录里某一课的行（课名在可访问名里）。 */
export function lessonRow(title: string): HTMLElement {
  return entry(new RegExp(escapeRegExp(title)));
}

/** 停在某一课：课名是标题。 */
export async function onLesson(title: string): Promise<HTMLElement> {
  return screen.findByRole('heading', { name: title });
}

/** 从课程目录点进某一课。 */
export async function openLesson(user: UserEvent, title: string): Promise<void> {
  await user.click(lessonRow(title));
  await onLesson(title);
}

/** 课时页点【返回课程目录】。 */
export async function backToGuide(user: UserEvent): Promise<void> {
  await user.click(entry(BACK_GUIDE));
  await screen.findByText(PROGRESS);
}

/** 选中状态：不限定用哪一种 ARIA 写法。 */
export function isOn(control: HTMLElement): boolean {
  return ['aria-pressed', 'aria-checked', 'aria-selected'].some(
    (name) => control.getAttribute(name) === 'true',
  );
}

/** 订单问题自查区：含「订单问题」标题与自查步骤的最小容器。 */
export function selfCheck(): {
  area: HTMLElement;
  heading: string;
  steps: HTMLElement[];
} {
  const title = screen.getByRole('heading', { name: '订单问题' });
  let area: HTMLElement | null = title;
  while (area !== null && within(area).queryAllByRole('listitem').length === 0)
    area = area.parentElement;
  expect(area, '「订单问题」下须有自查步骤').not.toBeNull();
  const headings = within(area!)
    .getAllByRole('heading')
    .filter((element) => element !== title);
  expect(headings, '自查内容只有一个标题').toHaveLength(1);
  return {
    area: area!,
    heading: headings[0]!.textContent ?? '',
    steps: within(area!).getAllByRole('listitem'),
  };
}

function override(target: object, name: string, descriptor: PropertyDescriptor): void {
  const previous = Object.getOwnPropertyDescriptor(target, name);
  Object.defineProperty(target, name, { ...descriptor, configurable: true });
  restores.push(() => {
    if (previous === undefined) Reflect.deleteProperty(target, name);
    else Object.defineProperty(target, name, previous);
  });
}

/**
 * 给 jsdom 补一个可读写的页面滚动位置（它没有 document.scrollingElement，也不会真的滚动）。
 * 滚动容器的 scrollTop、window.scrollY 与 window.scrollTo 指向同一个值，不限定页面用哪一种。
 */
export function pageScroll(): { top: number } {
  const page = { top: 0 };
  const scroller = document.documentElement;
  const access: PropertyDescriptor = {
    get: () => page.top,
    set: (value: number) => {
      page.top = value;
    },
  };
  override(scroller, 'scrollTop', access);
  override(document, 'scrollingElement', { value: scroller });
  override(window, 'scrollY', access);
  override(window, 'scrollTo', {
    value: (first: number | ScrollToOptions, second = 0) => {
      page.top = typeof first === 'number' ? second : (first.top ?? page.top);
    },
  });
  return page;
}

/** 让挂起的 Promise 与 React 更新跑完，不推进任何计时器。 */
export async function settle(): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** 等 nav.open 收到第 n 次调用并处理完。 */
export async function navigated(
  native: ReturnType<typeof practiceBridge>,
  count = 1,
): Promise<void> {
  await waitFor(() => expect(native.navTargets()).toHaveLength(count));
  await settle();
}
