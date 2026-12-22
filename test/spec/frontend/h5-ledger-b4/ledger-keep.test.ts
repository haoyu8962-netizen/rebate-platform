// @vitest-environment jsdom
// F1-12c · 余额流水第 4 批不得改坏的已有行为：说明和日期写在同一行；App 打不开首页时空态不给按钮。
// 依据 design/specs/app-ledger.md 第 3 节「空态按钮」、第 7 节「说明和日期拆行」；08 BR-TEXT-14 表 C ledger.line.*。
// 真实页面 + 真实 app API，只有原生桥与 HTTP 是假的（复用 ../h5-ledger 的夹具与挂载）。
import { expect, it } from 'vitest';
import {
  emptyTitle,
  invite,
  inviteHint,
  inviteName,
  ledgerNames,
  ledgerServer,
  list,
  referralHint,
  reply,
} from '../h5-ledger/ledger-fixtures.ts';
import { mount } from '../h5-ledger/ledger-helpers.ts';
import { goHome, item, noButton, row, squash, withoutNavigation } from './ledger-b4-kit.ts';
import { screen } from '../h5-b4-kit/dom.ts';

it('[AC-F1-12c-LEDGER#6] 有说明的流水第二行写作「{说明} · {日期}」一行', async () => {
  // BR-TEXT-14 表 C ledger.line.*：「第二行写作『{说明} · {日期}』」；app-ledger.md 第 7 节「说明和日期拆行」。
  mount(
    ledgerServer(() =>
      reply(
        list([
          row('直推', '+¥1.03', {
            ledger_type: 'REFERRAL_CREDIT',
            sub_type: 'DIRECT',
            masked: true,
            amount_fen: 103,
          }).entry,
          // 当天入账也写月-日：纯日期不用「今天」（BR-TEXT-11）。
          { ...invite, accounting_date: '2026-10-22' },
        ]),
      ),
    ).api,
  );
  await screen.findByText(inviteHint, { exact: false });
  for (const [name, second] of [
    [ledgerNames.REFERRAL_CREDIT, `${referralHint}·10-12`],
    [inviteName, `${inviteHint}·10-22`],
  ] as const) {
    const lines = Array.from(item(name).querySelectorAll('*'), (element) =>
      squash(element.textContent),
    );
    expect(lines, `「${name}」的第二行`).toContain(second);
  }
});

it('[AC-F1-12c-LEDGER#25] App 没有 nav.open 时空态不出【去首页逛逛】', async () => {
  const http = ledgerServer(() => reply(list([])));
  withoutNavigation();
  mount(http.api);
  await screen.findByText(emptyTitle);
  expect(noButton(goHome)).toBe(true);
});
