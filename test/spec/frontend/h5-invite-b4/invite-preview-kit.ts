import { act } from '@testing-library/react';
import type { userEvent } from '@testing-library/user-event';
import { vi } from 'vitest';
import type {
  BridgeErrorCode,
  BridgeRequest,
  BridgeResponse,
  BridgeTransport,
} from '@couli/bridge-sdk';
import type { InviteServer } from '../h5-invite/invite-fixtures.ts';
import { entry } from '../h5-invite/invite-helpers.ts';
import { overrideBridge } from './invite-b4-kit.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

/**
 * 08 还没有键的第 4 批文字，逐字取自规格 app-invite-share.md 第 1、2、6 节（不从实现的包内字典导入）。
 * 规格没写原文的（发给好友的标题与说明）不在这里登记，用例只核对「发出去的 = 预览里显示的」。
 */
export const words = {
  previewTitle: '好友收到的邀请',
  close: '关闭',
  guest: '好友打开链接后',
  expandPoster: '展开海报',
  collapsePoster: '收起海报',
  retryPoster: '重试加载海报',
  /** 预览里展开的海报图的读屏名。 */
  posterImage: '专属邀请海报',
  shareLink: '分享邀请链接',
  sharePoster: '分享邀请海报',
  shareBlocked: '当前邀请内容无法分享，请检查后再试。',
  shareFailed: '分享未完成，请稍后再试。',
  copyInstead: '可返回邀请页，复制链接发给好友。',
  tellCode: '可将上方的邀请码告诉好友。',
  openFailed: '暂时无法打开，请稍后重试。',
  copyFailed: '复制失败，请稍后重试。',
  /** 邀请码卡里海报缩略图旁的字：能用原生大图预览时。 */
  viewPoster: '查看海报',
  ledgerHint: '在余额流水中选择「邀请」，核对入账记录。',
  backfillUnknownRule: '未绑定的好友可在凑狸 App 内查看是否能补填邀请码。',
  backfillUnknownGuest: '如遇到已绑定其他邀请人的提示，请保留原有关系。',
} as const;

/** 预览入口的两种写法：有 share.open 时与没有时。 */
export const PREVIEW_AND_SHARE = /预览邀请并分享/;
export const PREVIEW_ONLY = /预览邀请消息/;
/** 邀请码卡里海报缩略图的读屏名（规格 §6）。 */
export const POSTER_THUMB = /预览邀请海报/;

type User = ReturnType<typeof userEvent.setup>;

/** 点预览入口，返回打开的「好友收到的邀请」半屏。 */
export async function openPreview(user: User, name = PREVIEW_AND_SHARE): Promise<HTMLElement> {
  await user.click(entry(name));
  return screen.findByRole('dialog', { name: words.previewTitle });
}

/** 预览里的按钮（按完整可见名）。 */
export function previewButton(dialog: HTMLElement, name: string): HTMLElement {
  return within(dialog).getByRole('button', { name });
}

export function usable(control: HTMLElement): boolean {
  return !control.hasAttribute('disabled') && control.getAttribute('aria-disabled') !== 'true';
}

/** share.open 的参数（contracts/bridge.schema.json）；字段放宽为可缺，由用例断言。 */
export interface ShareRequest {
  channel?: string;
  content: { type: string; url?: string; title?: string; desc?: string; images?: string[] };
}

export function shareRequests(http: InviteServer): ShareRequest[] {
  return http.calls('share.open').map((request) => request.params as ShareRequest);
}

export function answerOk(request: BridgeRequest, data: unknown): BridgeResponse {
  return { id: request.id, code: 0, msg: '', data };
}

export function answerError(request: BridgeRequest, code: BridgeErrorCode): BridgeResponse {
  return { id: request.id, code, msg: 'fixture bridge error', data: null };
}

/**
 * 原生没有声明这些方法（旧版 App）：其余方法与应答不变，http.calls() 照常可读。
 * 须在 inviteServer() 之后、mount 之前调用。
 */
export function dropBridge(...missing: string[]): void {
  const { __REBATE_BRIDGE__: bridge } = globalThis as typeof globalThis & {
    __REBATE_BRIDGE__: BridgeTransport;
  };
  vi.stubGlobal('__REBATE_BRIDGE__', {
    ...bridge,
    methods: bridge.methods.filter((method) => !missing.includes(method)),
  });
}

/**
 * share.open 收到后先不应答，由用例用 answer() 按先后逐次给结果，这样能看到「等结果时」的页面。
 * 须在 inviteServer() 之后、mount 之前调用。
 */
export function holdShare(): {
  answer: (build: (request: BridgeRequest) => BridgeResponse) => Promise<void>;
} {
  const waiting: { request: BridgeRequest; resolve: (response: BridgeResponse) => void }[] = [];
  overrideBridge('share.open', (request) => {
    const { promise, resolve } = Promise.withResolvers<BridgeResponse>();
    waiting.push({ request, resolve });
    return promise;
  });
  return {
    async answer(build) {
      const next = waiting.shift();
      if (next === undefined) throw new Error('还没有等待应答的 share.open');
      await act(async () => {
        next.resolve(build(next.request));
      });
    },
  };
}
