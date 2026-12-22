import { act } from '@testing-library/react';
import type { BridgeRequest, BridgeResponse, BridgeTransport } from '@couli/bridge-sdk';
import type { Mock } from 'vitest';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import { config, copy, inviteConfig, type ConfigAnswer } from '../h5-invite/invite-fixtures.ts';

const texts = dictionary.texts;

// 契约字典已有的键（contracts/texts.default.json，BR-TEXT-14 表 C「分享面板·保存图片」与邀请相关行）。
export const b4copy = {
  /** 登录页与落地页给被邀请人看的奖励句（邀请页不用，BR-INV-18 细则 W-08）。 */
  inviteeTip: texts['invite.reward.tip'],
} as const;

/** 人数卡里的入口【在余额流水里查看】。 */
export const PROMO_WHERE = new RegExp(copy.promoWhere);

/** 去掉空白后，把字典模板里的 {n} / {succeeded} / {total} 换成任意短片段（含 0、NaN、undefined 这类错值）。 */
function templatePattern(template: string): string {
  return template
    .replace(/\s+/g, '')
    .split(/\{(?:n|succeeded|total)\}/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.{0,12}?');
}

/**
 * 「已保存」类提示（share.saved 任意张数，或 share.save_images.partial 任意张数）：
 * 没有逐张成功结果时，这两句都不得出现（BR-TEXT-14 表 C：严禁 0 张成功报成功）。
 */
const SAVED_LIKE = new RegExp(
  [texts['share.saved'], texts['share.save_images.partial']].map(templatePattern).join('|'),
);

/** 页面文字或原生 ui.toast 里出现过「已保存」类提示。 */
export function savedLikeShown(toasts: readonly unknown[]): boolean {
  const pageText = (document.body.textContent ?? '').replace(/\s+/g, '');
  return (
    SAVED_LIKE.test(pageText) ||
    toasts.some((text) => typeof text === 'string' && SAVED_LIKE.test(text.replace(/\s+/g, '')))
  );
}

type Respond = (request: BridgeRequest) => BridgeResponse | Promise<BridgeResponse>;

/**
 * 在 inviteServer() 装好的假桥上，单独改写某个方法的原生应答（第 n 次调用传 n，从 1 起）；
 * 其他方法仍走原夹具。调用仍记在同一个 postMessage 上，http.calls(method) 照常能读到。
 * 必须在 inviteServer() 之后、mount 之前调用。
 */
export function overrideBridge(
  method: string,
  respond: (request: BridgeRequest, count: number) => BridgeResponse | Promise<BridgeResponse>,
): void {
  const { __REBATE_BRIDGE__: bridge } = globalThis as typeof globalThis & {
    __REBATE_BRIDGE__: BridgeTransport;
  };
  const postMessage = bridge.postMessage as unknown as Mock<Respond>;
  const original = postMessage.getMockImplementation();
  if (original === undefined) throw new Error('inviteServer() 须先装好假桥');
  let count = 0;
  postMessage.mockImplementation((request) =>
    request.method === method ? respond(request, ++count) : original(request),
  );
}

/** 原生桥失败应答（bridge.schema.json errors：90004 用户取消、90500 原生内部错误）。 */
export function bridgeError(request: BridgeRequest, code: 90004 | 90500): BridgeResponse {
  return { id: request.id, code, msg: 'fixture bridge error', data: null } as BridgeResponse;
}

/** 让桥应答之后的提示有机会出现，再断言「没有出现」。 */
export async function settle(ms = 150): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

/** /v1/config 的 invite 段改掉几个键（写 undefined 表示没有这个键，也可给不合契约的值），其他键照常。 */
export function inviteAnswer(patch: Record<string, unknown>): ConfigAnswer {
  const invite = Object.fromEntries(
    Object.entries({ ...inviteConfig(), ...patch }).filter(([, value]) => value !== undefined),
  );
  return { values: { ...config(), invite } };
}

/** 文字里写到的期限（「7天」「36小时」），去重；取错值时的「NaN天」「undefined天」也算。 */
export function durations(text: string): string[] {
  return [...new Set(text.match(/(?:\d+|NaN|undefined|null)(?:天|小时)/g) ?? [])];
}
