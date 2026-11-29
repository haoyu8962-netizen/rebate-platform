// @vitest-environment jsdom
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { BridgeTransport } from '@couli/bridge-sdk';
import { expect, it, vi } from 'vitest';
import { saveResultNotice } from '../../../../apps/h5/src/entries/app/pages/invite/invite-page.tsx';
import dictionary from '../../../../contracts/texts.default.json' with { type: 'json' };
import {
  cancelled,
  failed,
  range,
  saved,
  summary,
  type SaveItem,
  type SaveSummary,
} from '../../contracts/bridge-save-image-and-settlement/samples.ts';
import {
  bridgeMethods,
  copy,
  inviteCode,
  inviteServer,
  posterUrl,
  type InviteServer,
} from '../h5-invite/invite-fixtures.ts';
import { entry, expectNotice, mount, savePoster, squash } from '../h5-invite/invite-helpers.ts';

const texts = dictionary.texts;
const failedNotice = texts['share.save_images.failed'];
const deniedNotice = texts['perm.photos.denied_forever'];
const SAVE_POSTER = /保存海报/;

function savedNotice(count: number): string {
  return texts['share.saved'].replace('{n}', String(count));
}

function partialNotice(succeeded: number, total: number): string {
  return texts['share.save_images.partial']
    .replace('{succeeded}', String(succeeded))
    .replace('{total}', String(total));
}

// 规格提交仍是单参签名，额外传入的 sent 会让旧实现的断言先红。
const noticeFor = saveResultNotice as unknown as (result: SaveSummary, sent: number) => string;

it('[AC-F1-05d-SAVE#1] 应答与发出的张数一致时按明细提示，张数向任一方向不等都提示失败', () => {
  const threeSaved = summary(range(3).map(saved));
  const cases = [
    { items: [saved(0), failed(1, 'download_failed')], sent: 2, notice: partialNotice(1, 2) },
    { items: threeSaved.items, sent: 3, notice: savedNotice(3) },
    {
      items: range(9).map((index) => failed(index, 'permission_denied')),
      sent: 9,
      notice: deniedNotice,
    },
    {
      items: [failed(0, 'permission_denied'), failed(1, 'decode_failed')],
      sent: 2,
      notice: failedNotice,
    },
    { items: [failed(0, 'too_large'), cancelled(1)], sent: 2, notice: failedNotice },
    { items: [cancelled(0), cancelled(1)], sent: 2, notice: failedNotice },
  ];
  for (const { items, sent, notice } of cases) {
    expect.soft(noticeFor(summary(items), sent), JSON.stringify(items)).toBe(notice);
  }
  expect.soft(noticeFor(threeSaved, 2), '应答张数大于发出张数').toBe(failedNotice);
  expect(noticeFor(threeSaved, 4), '应答张数小于发出张数').toBe(failedNotice);
});

it('[AC-F1-05d-SAVE#2] 明细缺项、索引重复或越界都提示失败，明细完整时也须核对发出张数', () => {
  const result = summary([saved(0), saved(1), saved(2)]);
  const invalidItems: [string, SaveItem[]][] = [
    ['明细少一项', [saved(0), saved(1)]],
    ['索引重复', [saved(0), saved(1), saved(1)]],
    ['索引越界', [saved(0), saved(1), saved(3)]],
  ];
  expect(noticeFor(result, 3)).toBe(savedNotice(3));
  for (const [label, items] of invalidItems) {
    expect.soft(noticeFor({ ...result, items }, 3), label).toBe(failedNotice);
  }
  expect(noticeFor(result, 2), '明细完整，但应答多出一张').toBe(failedNotice);
});

function noticePattern(template: string): string {
  return squash(template)
    .split(/\{(?:n|succeeded|total)\}/)
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('-?\\d+(?:\\.\\d+)?');
}

const resultPattern = new RegExp(
  [texts['share.saved'], texts['share.save_images.partial'], failedNotice, deniedNotice]
    .map(noticePattern)
    .join('|'),
  'g',
);

function resultNotices(text: string | null): string[] {
  return squash(text).match(resultPattern) ?? [];
}

function watchPageNotices(root: HTMLElement) {
  const notices: string[] = [];

  function recordNotices(records: MutationRecord[]): void {
    // 从批次末尾倒推各次修改后的内容，一次回调里的短暂提示和重复提示也逐条保留。
    const text = new Map<Node, string | null>();
    const children = new Map<Node, Node[]>();
    const changes: string[][] = [];
    function textAtChange(node: Node): string {
      if (node.nodeType === Node.TEXT_NODE) return text.get(node) ?? node.textContent ?? '';
      return (children.get(node) ?? Array.from(node.childNodes)).map(textAtChange).join('');
    }
    for (const record of records.toReversed()) {
      if (record.type === 'characterData') {
        const next = textAtChange(record.target);
        if (next !== record.oldValue) changes.push(resultNotices(next));
        text.set(record.target, record.oldValue);
      } else {
        const addedNotices = Array.from(record.addedNodes).flatMap((node) =>
          resultNotices(textAtChange(node)),
        );
        changes.push(addedNotices);
        const added = new Set(record.addedNodes);
        const siblings = children.get(record.target) ?? Array.from(record.target.childNodes);
        const before = siblings.filter((node) => !added.has(node));
        const nextSibling = record.nextSibling;
        const index = nextSibling === null ? before.length : before.indexOf(nextSibling);
        before.splice(index, 0, ...record.removedNodes);
        children.set(record.target, before);
      }
    }
    notices.push(...changes.reverse().flat());
  }

  const observer = new MutationObserver(recordNotices);
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
    characterDataOldValue: true,
  });
  return {
    read(): string[] {
      recordNotices(observer.takeRecords());
      return notices.slice();
    },
    stop(): void {
      observer.disconnect();
    },
  };
}

function toastTexts(http: InviteServer): (string | null)[] {
  return http.calls('ui.toast').map(({ params }) => {
    const text = (params as { text?: unknown } | undefined)?.text;
    return typeof text === 'string' ? squash(text) : null;
  });
}

const oversizedReplies: [string, SaveItem[]][] = [
  ['全部保存', [saved(0), saved(1)]],
  ['部分成功', [saved(0), failed(1, 'download_failed')]],
  ['全部权限被拒', [failed(0, 'permission_denied'), failed(1, 'permission_denied')]],
  ['全部取消', [cancelled(0), cancelled(1)]],
];

it.each([
  ['原生可提示', true],
  ['原生没有提示能力', false],
] as const)(
  '[AC-F1-05d-SAVE#3] %s时连续保存，两张应答只报一次失败，下一次只报一次已保存一张',
  async (_label, nativeToast) => {
    for (const [scenario, items] of oversizedReplies) {
      const replies = [summary(items), summary([saved(0)])];
      let next = 0;
      const http = inviteServer({
        saveImage: ({ id }) => ({ id, code: 0, msg: '', data: replies[next++] }),
      });
      if (!nativeToast) {
        const { __REBATE_BRIDGE__: bridge } = globalThis as typeof globalThis & {
          __REBATE_BRIDGE__: BridgeTransport;
        };
        vi.stubGlobal('__REBATE_BRIDGE__', {
          ...bridge,
          methods: bridgeMethods.filter((method) => method !== 'ui.toast'),
        });
      }
      const page = mount(http.api);
      const observed = watchPageNotices(document.body);
      try {
        await screen.findAllByText(inviteCode, { exact: false });
        const user = userEvent.setup();
        await savePoster(user, http, SAVE_POSTER, posterUrl);
        await waitFor(() =>
          expect(toastTexts(http).length + observed.read().length).toBeGreaterThan(0),
        );
        const firstToasts = toastTexts(http);
        const firstPageNotices = observed.read();
        const firstNotices = [...firstToasts, ...firstPageNotices];
        expect.soft(firstNotices, scenario).toEqual([squash(failedNotice)]);
        expect(screen.getAllByText(inviteCode, { exact: false }).length).toBeGreaterThan(0);
        expect(screen.queryByText(copy.loadFailed, { exact: false })).toBeNull();

        await user.click(entry(SAVE_POSTER));
        await waitFor(() =>
          expect(
            http.calls('media.saveImage').length > 1 || screen.queryByRole('dialog') !== null,
          ).toBe(true),
        );
        if (http.calls('media.saveImage').length === 1) {
          const dialog = screen.getByRole('dialog');
          await user.click(within(dialog).getAllByRole('button', { name: /保存/ })[0]!);
        }
        await expectNotice(http, savedNotice(1));
        const requests = http.calls('media.saveImage').map(({ params }) => params);
        expect.soft(requests, scenario).toEqual([{ urls: [posterUrl] }, { urls: [posterUrl] }]);
        expect(screen.getAllByText(inviteCode, { exact: false }).length).toBeGreaterThan(0);
        expect(screen.queryByText(copy.loadFailed, { exact: false })).toBeNull();
        // 复制成功后再读记录，连同保存结果后续触发的提示一起核对。
        const beforeCopy = toastTexts(http).length;
        await user.click(entry(/复制邀请码/));
        await expectNotice(http, copy.copyCodeDone);
        const toasts = toastTexts(http);
        const copyToast = toasts.lastIndexOf(squash(copy.copyCodeDone));
        if (copyToast >= beforeCopy) toasts.splice(copyToast, 1);
        const secondNotices = [
          ...toasts.slice(firstToasts.length),
          ...observed.read().slice(firstPageNotices.length),
        ];
        expect.soft(secondNotices, scenario).toEqual([squash(savedNotice(1))]);
      } finally {
        observed.stop();
        page.unmount();
      }
    }
  },
);
