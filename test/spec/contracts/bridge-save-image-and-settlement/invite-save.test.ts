// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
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
  squash,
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
// 其余 succeeded = 0（有 failed 但不全是 permission_denied，或全部 cancelled）→ share.save_images.failed
// （BR-TEXT-14 表 C：严禁 0 张成功报成功，用户主动取消也不报成功；第 1 次写的「全取消不提示」作废）。
// 每次应答恰好出一条结果提示：上面四种提示里只出现预期那一条，其余三条都不出现。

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

// 页面文字的每一次变化都记下来：一闪而过、随后被替换掉的提示同样算出现过（原生 toast 本来就逐条记录）。
const pageTexts: string[] = [];
let watcher: MutationObserver | null = null;

function watchPage(): void {
  watcher?.disconnect();
  pageTexts.splice(0);
  watcher = new MutationObserver(() => {
    pageTexts.push(squash(document.body.textContent));
  });
  watcher.observe(document.body, { childList: true, subtree: true, characterData: true });
}

afterEach(() => {
  watcher?.disconnect();
  watcher = null;
  pageTexts.splice(0);
});

/** 自进入页面以来，这句提示在页面里或经 ui.toast 出现过。 */
function everShown(http: InviteServer, notice: string): boolean {
  const wanted = squash(notice);
  return noticeShown(http, notice) || pageTexts.some((snapshot) => snapshot.includes(wanted));
}

/** 任何张数的「已保存 n 张图片到相册」都算报成功。 */
function savedShown(http: InviteServer): boolean {
  return range(MAX_IMAGES + 1).some((n) => everShown(http, savedNotice(n)));
}

/** 任何「已保存 s/t 张图片」都算提示了部分成功。 */
function partialShown(http: InviteServer): boolean {
  const counts = range(MAX_IMAGES + 1);
  for (const succeeded of counts) {
    for (const total of counts) {
      if (everShown(http, partialNotice(succeeded, total))) return true;
    }
  }
  return false;
}

type ResultNotice =
  | 'share.saved'
  | 'share.save_images.partial'
  | 'share.save_images.failed'
  | 'perm.photos.denied_forever';

/** 保存海报的四种结果提示里，自进入页面以来出现过的那些（按固定顺序）。 */
function resultNotices(http: InviteServer): ResultNotice[] {
  const shown: [ResultNotice, boolean][] = [
    ['share.saved', savedShown(http)],
    ['share.save_images.partial', partialShown(http)],
    ['share.save_images.failed', everShown(http, failedNotice())],
    ['perm.photos.denied_forever', everShown(http, deniedNotice())],
  ];
  return shown.filter(([, seen]) => seen).map(([key]) => key);
}

/** 一次保存恰好出一条结果提示：只有 expected 出现过，其余三条都没出现。 */
function expectOnlyNotice(http: InviteServer, expected: ResultNotice): void {
  expect(resultNotices(http), `一次保存只出 ${expected} 这一条结果提示`).toEqual([expected]);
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
  watchPage();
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

it('[AC-CT-18d-INVITE#1] 全部保存成功只提示 share.saved，不出现部分成功、失败或被拒提示', async () => {
  const session = await saveWith(summary([saved(0)]));
  const { http } = session;
  await expectNotice(http, savedNotice(1));
  expect(noticeShown(http, failedNotice()), '不提示保存失败').toBe(false);
  expect(noticeShown(http, deniedNotice()), '不提示相册权限被拒').toBe(false);
  expect(http.calls('media.saveImage').map((request) => request.params)).toEqual([
    { urls: [posterUrl] },
  ]);
  await stillUsable(session);
  // 复制邀请码的提示出来时，保存的应答早已处理完；此后再看有没有多出别的结果提示。
  expectOnlyNotice(http, 'share.saved');
});

const partialCases: [string, SaveItem[]][] = [
  ['2 张中 1 张下载失败', [saved(0), failed(1, 'download_failed')]],
  [
    '3 张中 1 张保存、2 张相册权限被拒',
    [saved(0), failed(1, 'permission_denied'), failed(2, 'permission_denied')],
  ],
];

it.each(partialCases)(
  '[AC-CT-18d-INVITE#2] 部分成功（%s）只提示 share.save_images.partial（succeeded / total），不报全部成功、失败或被拒',
  async (_name, items) => {
    const { saveResultNotice } =
      await import('../../../../apps/h5/src/entries/app/pages/invite/invite-page.tsx');
    const noticeFor = saveResultNotice as unknown as (result: SaveSummary, sent: number) => string;
    const result = summary(items);
    const notice = noticeFor(result, items.length);
    const counts = range(MAX_IMAGES + 1);
    expect(notice).toBe(partialNotice(result.succeeded, result.total));
    expect(counts.map(savedNotice), '部分成功不报全部成功').not.toContain(notice);
    expect(notice, '部分成功不提示全部失败').not.toBe(failedNotice());
    expect(notice, '部分成功不提示相册权限被拒').not.toBe(deniedNotice());
    const otherCounts = counts.flatMap((succeeded) =>
      counts
        .filter((total) => succeeded !== result.succeeded || total !== result.total)
        .map((total) => partialNotice(succeeded, total)),
    );
    expect(otherCounts, '部分成功的张数如实').not.toContain(notice);
    expect(noticeFor(result, items.length + 1), '部分成功的应答少一张时提示保存失败').toBe(
      failedNotice(),
    );
  },
);

const failureCases: [string, SaveItem[]][] = [
  ['单张超时', [failed(0, 'timeout')]],
  ['单张失败不带 reason', [failed(0)]],
  ['相册权限被拒与解码失败混合', [failed(0, 'permission_denied'), failed(1, 'decode_failed')]],
  ['失败与取消混合', [failed(0, 'too_large'), cancelled(1)]],
];

it.each(failureCases)(
  '[AC-CT-18d-INVITE#3] 0 张成功且有失败、不全是相册权限被拒（%s）只提示 share.save_images.failed，不报成功、部分成功或被拒',
  async (_name, items) => {
    const session = await saveWith(summary(items));
    const { http } = session;
    await expectNotice(http, failedNotice());
    expect(savedShown(http), '0 张成功不得报成功').toBe(false);
    expect(noticeShown(http, deniedNotice()), '不全是相册权限被拒时不提示被拒').toBe(false);
    await stillUsable(session);
    // 单张超时不得再多出「已保存 0/1 张图片」一类的部分成功提示。
    expectOnlyNotice(http, 'share.save_images.failed');
  },
);

const cancelCases: [string, SaveItem[]][] = [
  ['单张', [cancelled(0)]],
  ['两张', [cancelled(0), cancelled(1)]],
];

it.each(cancelCases)(
  '[AC-CT-18d-INVITE#4] 用户取消、全部 cancelled（%s）时只提示 share.save_images.failed（BR-TEXT-14 表 C），不报成功，页面可继续操作',
  async (_name, items) => {
    const session = await saveWith(summary(items));
    const { http } = session;
    await expectNotice(http, failedNotice());
    await stillUsable(session);
    expect(savedShown(http), '0 张成功不得报成功').toBe(false);
    expect(partialShown(http), '不提示部分成功').toBe(false);
    expect(everShown(http, deniedNotice()), '用户取消不提示相册权限被拒').toBe(false);
    expectOnlyNotice(http, 'share.save_images.failed');
  },
);

const deniedCases: [string, SaveItem[]][] = [
  ['单张', [failed(0, 'permission_denied')]],
  ['两张', [failed(0, 'permission_denied'), failed(1, 'permission_denied')]],
];

it.each(deniedCases)(
  '[AC-CT-18d-INVITE#5] 全部因相册权限被拒失败（%s）只提示被拒、不提示失败或部分成功；再次保存全部成功时提示已保存',
  async (name, items) => {
    const { saveResultNotice } =
      await import('../../../../apps/h5/src/entries/app/pages/invite/invite-page.tsx');
    type NoticeFor = (result: SaveSummary, sent: number) => string;
    const noticeFor = saveResultNotice as unknown as NoticeFor;
    if (name === '两张') {
      const notice = noticeFor(summary(items), 2);
      const counts = range(MAX_IMAGES + 1);
      expect(notice).toBe(deniedNotice());
      expect(notice, '相册权限被拒不提示保存失败').not.toBe(failedNotice());
      expect(counts.map(savedNotice), '0 张成功不得报成功').not.toContain(notice);
      const partials = counts.flatMap((succeeded) =>
        counts.map((total) => partialNotice(succeeded, total)),
      );
      expect(partials, '相册权限被拒不提示部分成功').not.toContain(notice);
      expect(noticeFor(summary([saved(0)]), 1)).toBe(savedNotice(1));
      expect(noticeFor(summary(items), 3), '请求三张、只回两张权限被拒时提示保存失败').toBe(
        failedNotice(),
      );
      return;
    }
    const session = await saveWith(summary(items), summary([saved(0)]));
    const { http } = session;
    await expectNotice(http, deniedNotice());
    expect(noticeShown(http, failedNotice()), '相册权限被拒不提示保存失败').toBe(false);
    expect(savedShown(http), '0 张成功不得报成功').toBe(false);
    await stillUsable(session);
    // 单张权限被拒不得再多出「已保存 0/1 张图片」或保存失败提示。
    expectOnlyNotice(http, 'perm.photos.denied_forever');
    await saveAgain(session);
    await expectNotice(http, savedNotice(1));
    await stillUsable(session);
    expect(noticeFor(summary(items), 2), '请求两张、只回一张权限被拒时提示保存失败').toBe(
      failedNotice(),
    );
  },
);
