// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { BridgeRequest, BridgeResponse } from '@couli/bridge-sdk';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import {
  copy,
  inviteCode,
  inviteServer,
  posterUrl,
  type InviteServer,
} from '../../frontend/h5-invite/invite-fixtures.ts';
import {
  entry,
  expectNotice,
  mount,
  noticeShown,
  savePoster,
} from '../../frontend/h5-invite/invite-helpers.ts';
import {
  MAX_IMAGES,
  cancelled,
  failed,
  range,
  saved,
  summary,
  type SaveItem,
  type SaveSummary,
} from './samples.ts';

// CT-18d 邀请页（F1-05a 保存海报）按 media.saveImage 新结果提示（任务书 9.2；规划/04 §9 RA-05「严禁 0 张
// 成功报成功」；BR-ID-13 相册权限被拒；BR-TEXT-14 文案键取自 contracts/texts.default.json，不写死原句）：
// 全部 saved → share.saved（n = succeeded）；0 < succeeded < total → share.save_images.partial；
// succeeded = 0 且全部 failed、每项 reason 都是 permission_denied → perm.photos.denied_forever；
// succeeded = 0 且有 failed（不全是 permission_denied）→ share.save_images.failed；全部 cancelled → 不提示。

const SAVE_POSTER = /保存海报/;
const COPY_CODE = /复制邀请码/;

const texts: Readonly<Record<string, string>> = dictionary.texts;

function text(key: string, params: Readonly<Record<string, string>> = {}): string {
  expect(Object.hasOwn(texts, key), `contracts/texts.default.json 缺少 ${key}`).toBe(true);
  let filled = texts[key]!;
  for (const [name, value] of Object.entries(params)) {
    filled = filled.split(`{${name}}`).join(value);
  }
  return filled;
}

function savedNotice(n: number): string {
  return text('share.saved', { n: String(n) });
}

function partialNotice(succeeded: number, total: number): string {
  const params = { succeeded: String(succeeded), total: String(total) };
  return text('share.save_images.partial', params);
}

function failedNotice(): string {
  return text('share.save_images.failed');
}

function deniedNotice(): string {
  return text('perm.photos.denied_forever');
}

/** 任何张数的「已保存 n 张图片到相册」都算报成功。 */
function savedShown(http: InviteServer): boolean {
  return range(MAX_IMAGES + 1).some((n) => noticeShown(http, savedNotice(n)));
}

type User = ReturnType<typeof userEvent.setup>;
type Answer = (request: BridgeRequest) => BridgeResponse;

interface Session {
  http: InviteServer;
  user: User;
}

/** 原生 media.saveImage 依次给出这些结果；用完后一直给最后一个。 */
function answers(replies: readonly SaveSummary[]): Answer {
  let count = 0;
  return (request) => {
    const data = replies[Math.min(count, replies.length - 1)];
    count += 1;
    return { id: request.id, code: 0, msg: '', data };
  };
}

async function saveWith(...replies: SaveSummary[]): Promise<Session> {
  const http = inviteServer({ saveImage: answers(replies) });
  mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const user = userEvent.setup();
  await savePoster(user, http, SAVE_POSTER, posterUrl);
  return { http, user };
}

/** 再点一次【保存海报】（页面先出预览时在预览里确认），直到多一次 media.saveImage。 */
async function saveAgain({ http, user }: Session): Promise<void> {
  const before = http.calls('media.saveImage').length;
  await user.click(entry(SAVE_POSTER));
  const advanced = (): boolean =>
    http.calls('media.saveImage').length > before || screen.queryByRole('dialog') !== null;
  await waitFor(() => expect(advanced(), '再次点保存海报后保存或出现海报预览').toBe(true));
  if (http.calls('media.saveImage').length === before) {
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getAllByRole('button', { name: /保存/ })[0]!);
  }
  await waitFor(() => expect(http.calls('media.saveImage')).toHaveLength(before + 1));
}

/** 页面没崩：邀请码仍在、没有整页加载失败，复制邀请码照常可用。 */
async function stillUsable({ http, user }: Session): Promise<void> {
  expect(screen.getAllByText(inviteCode, { exact: false }).length).toBeGreaterThan(0);
  expect(screen.queryByText(copy.loadFailed, { exact: false })).toBeNull();
  await user.click(entry(COPY_CODE));
  await expectNotice(http, copy.copyCodeDone);
}

it('[AC-CT-18d-INVITE#1] 全部保存成功提示 share.saved，不出现失败或被拒提示', async () => {
  const session = await saveWith(summary([saved(0)]));
  const { http } = session;
  await expectNotice(http, savedNotice(1));
  expect(noticeShown(http, failedNotice()), '不提示保存失败').toBe(false);
  expect(noticeShown(http, deniedNotice()), '不提示相册权限被拒').toBe(false);
  expect(http.calls('media.saveImage').map((request) => request.params)).toEqual([
    { urls: [posterUrl] },
  ]);
  await stillUsable(session);
});

const partialCases: [string, SaveItem[]][] = [
  ['2 张中 1 张下载失败', [saved(0), failed(1, 'download_failed')]],
  [
    '3 张中 1 张保存、2 张相册权限被拒',
    [saved(0), failed(1, 'permission_denied'), failed(2, 'permission_denied')],
  ],
];

it.each(partialCases)(
  '[AC-CT-18d-INVITE#2] 部分成功（%s）提示 share.save_images.partial（succeeded / total），不报全部成功',
  async (_name, items) => {
    const result = summary(items);
    const session = await saveWith(result);
    const { http } = session;
    await expectNotice(http, partialNotice(result.succeeded, result.total));
    expect(savedShown(http), '部分成功不报全部成功').toBe(false);
    expect(noticeShown(http, failedNotice()), '部分成功不提示全部失败').toBe(false);
    await stillUsable(session);
  },
);

const failureCases: [string, SaveItem[]][] = [
  ['单张超时', [failed(0, 'timeout')]],
  ['单张失败不带 reason', [failed(0)]],
  ['相册权限被拒与解码失败混合', [failed(0, 'permission_denied'), failed(1, 'decode_failed')]],
  ['失败与取消混合', [failed(0, 'too_large'), cancelled(1)]],
];

it.each(failureCases)(
  '[AC-CT-18d-INVITE#3] 0 张成功且有失败、不全是相册权限被拒（%s）提示 share.save_images.failed，不报成功',
  async (_name, items) => {
    const session = await saveWith(summary(items));
    const { http } = session;
    await expectNotice(http, failedNotice());
    expect(savedShown(http), '0 张成功不得报成功').toBe(false);
    expect(noticeShown(http, deniedNotice()), '不全是相册权限被拒时不提示被拒').toBe(false);
    await stillUsable(session);
  },
);

const cancelCases: [string, SaveItem[]][] = [
  ['单张', [cancelled(0)]],
  ['两张', [cancelled(0), cancelled(1)]],
];

it.each(cancelCases)(
  '[AC-CT-18d-INVITE#4] 用户取消、全部 cancelled（%s）时既不提示成功也不提示失败，页面可继续操作',
  async (_name, items) => {
    const session = await saveWith(summary(items));
    const { http } = session;
    // 复制邀请码的提示出来时，保存的应答早已处理完。
    await stillUsable(session);
    expect(savedShown(http), '0 张成功不得报成功').toBe(false);
    expect(noticeShown(http, partialNotice(0, items.length)), '不提示部分成功').toBe(false);
    expect(noticeShown(http, failedNotice()), '用户取消不提示保存失败').toBe(false);
    expect(noticeShown(http, deniedNotice()), '用户取消不提示相册权限被拒').toBe(false);
  },
);

const deniedCases: [string, SaveItem[]][] = [
  ['单张', [failed(0, 'permission_denied')]],
  ['两张', [failed(0, 'permission_denied'), failed(1, 'permission_denied')]],
];

it.each(deniedCases)(
  '[AC-CT-18d-INVITE#5] 全部因相册权限被拒失败（%s）提示被拒、不提示失败；再次保存全部成功时提示已保存',
  async (_name, items) => {
    const session = await saveWith(summary(items), summary([saved(0)]));
    const { http } = session;
    await expectNotice(http, deniedNotice());
    expect(noticeShown(http, failedNotice()), '相册权限被拒不提示保存失败').toBe(false);
    expect(savedShown(http), '0 张成功不得报成功').toBe(false);
    await saveAgain(session);
    await expectNotice(http, savedNotice(1));
    await stillUsable(session);
  },
);
