// @vitest-environment jsdom
import { waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it } from 'vitest';
import {
  config,
  configAnswer,
  configFailure,
  copy,
  inviteCode,
  inviteConfig,
  inviteServer,
  landingUrl,
  myInvite,
  posterUrl,
  reply,
  unavailable,
  type MyInvite,
} from '../h5-invite/invite-fixtures.ts';
import { controls, mount, pageText, squash } from '../h5-invite/invite-helpers.ts';
import { durations, inviteAnswer } from './invite-b4-kit.ts';
import {
  POSTER_THUMB,
  PREVIEW_AND_SHARE,
  PREVIEW_ONLY,
  openPreview,
  previewButton,
  usable,
  words,
} from './invite-preview-kit.ts';
import { screen, within } from '../h5-b4-kit/dom.ts';

// 依据：
// - 规格 app-invite-share.md §1（第 4 批）：邀请码不合契约格式，或链接不是可用的 https 地址时，按「暂不可邀请」
//   显示；poster_url 不是可用的 https 地址时按没有海报处理。§6：链接和海报只收 https、不带用户信息的地址。
// - §2：没有海报时不出现【保存海报】【分享邀请海报】；取不到 backfill_hours 时规则卡与预览各换一句；
//   人数卡加一句流水提示。
// - §2「邀请奖励活动卡」：eligibility_days 取不到时不显示下单期限那一条，不填默认天数。§2「邀请规则卡」：
//   补填期限能被 24 整除写天数，否则写小时数。§4 nav.open 行：文章目标只认 Help 加单个 article_id，其他
//   形状按没配置处理。
// - BR-INV-18 细则「邀请页规则摘要明说不发奖励」：按 /v1/config.invite.reward_enabled 分两种，活动有效时
//   不显示「不发放」一句；「不能邀请时不显示邀请奖励活动卡」只改奖励卡的展示。

it.each([
  { label: '为 null', poster: null },
  { label: '是 http 地址', poster: posterUrl.replace('https://', 'http://') },
  { label: '带用户信息', poster: posterUrl.replace('https://', 'https://guest@') },
])(
  '[AC-F1-12b-INVITE#14] poster_url $label：按没有海报处理，不加载也不能保存、分享海报，链接照常可分享',
  async ({ poster }) => {
    const http = inviteServer({ invite: () => reply(myInvite({ poster_url: poster })) });
    mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    // 复制链接在，说明按钮区已经显示；没有海报时同一处不出现【保存海报】和缩略图。
    expect(controls(/复制邀请链接/)).toHaveLength(1);
    expect(controls(/保存海报/)).toEqual([]);
    expect(controls(POSTER_THUMB)).toEqual([]);

    const dialog = await openPreview(userEvent.setup());
    expect(usable(previewButton(dialog, words.shareLink))).toBe(true);
    expect(within(dialog).queryByRole('button', { name: words.expandPoster })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: words.sharePoster })).toBeNull();
    const loaded = Array.from(document.querySelectorAll('img'), (img) => img.getAttribute('src'));
    expect(loaded.filter((src) => src?.includes('/posters/'))).toEqual([]);
  },
);

const unusableInvites: { label: string; invite: Partial<MyInvite> }[] = [
  { label: '邀请码含契约字母表外的字符', invite: { invite_code: 'K7M2Q0' } },
  {
    label: '邀请链接是 http 地址',
    invite: { landing_url: landingUrl.replace('https://', 'http://') },
  },
  {
    label: '邀请链接带用户信息',
    invite: { landing_url: landingUrl.replace('https://', 'https://guest@') },
  },
];

it.each(unusableInvites)(
  '[AC-F1-12b-INVITE#15] can_invite=true 但$label：按暂不可邀请显示，不给复制、海报与预览入口',
  async ({ invite }) => {
    const http = inviteServer({ invite: () => reply(myInvite(invite)) });
    const view = mount(http.api);
    await screen.findAllByText(copy.unavailable, { exact: false });
    for (const name of [
      /复制邀请码/,
      /复制邀请链接/,
      /保存海报/,
      POSTER_THUMB,
      PREVIEW_AND_SHARE,
      PREVIEW_ONLY,
    ]) {
      expect(controls(name), `不应出现入口 ${String(name)}`).toEqual([]);
    }
    expect(pageText(view.container), '没有邀请码卡').not.toContain(
      invite.invite_code ?? inviteCode,
    );
  },
);

it.each([
  { label: '配置里没有这个键', answer: () => inviteAnswer({ backfill_hours: undefined }) },
  { label: '配置读取失败', answer: () => configFailure },
])(
  '[AC-F1-12b-INVITE#16] 取不到 backfill_hours（$label）：规则卡与预览都换成不写期限的句子，不填默认天数',
  async ({ answer }) => {
    const http = inviteServer({ config: answer });
    const view = mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    const user = userEvent.setup();
    const dialog = await openPreview(user);
    await user.click(within(dialog).getByText(words.guest));
    expect(http.calls('app.getConfig').length).toBeGreaterThan(0);

    const page = pageText(view.container);
    const preview = squash(dialog.textContent);
    expect(page).toContain(squash(words.backfillUnknownRule));
    expect(preview).toContain(squash(words.backfillUnknownGuest));
    for (const text of [page, preview]) expect(durations(text)).toEqual([]);
  },
);

it('[AC-F1-12b-INVITE#17] 暂不可邀请而奖励活动有效：规则卡不写「现阶段邀请好友不发放红包或现金奖励。」', async () => {
  const http = inviteServer({
    invite: () => reply(unavailable),
    config: () => configAnswer(inviteConfig({ enabled: true, amount_fen: 1000 })),
  });
  const view = mount(http.api);
  await screen.findAllByText(copy.unavailable, { exact: false });
  // 规则卡照常显示，补填期限已取到配置里的 168 小时（7 天），说明活动开关也已读到。
  await waitFor(() => expect(pageText(view.container)).toContain('7天'));
  const text = pageText(view.container);
  expect(text).toContain(squash(copy.rulesTitle));
  expect(text).not.toContain(squash(copy.noReward));
});

it('[AC-F1-12b-INVITE#18] 人数卡提示到余额流水选「邀请」核对入账记录，不用「已入账」', async () => {
  const http = inviteServer();
  const view = mount(http.api);
  await screen.findAllByText(inviteCode, { exact: false });
  const text = pageText(view.container);
  expect(text).toContain(squash(copy.promoWhere));
  expect(text).toContain(squash(words.ledgerHint));
  expect(text).not.toContain('已入账');
});

it.each([
  { hours: 48, shown: '2天' },
  { hours: 36, shown: '36小时' },
])(
  '[AC-F1-12b-INVITE#19] 补填期限取配置 backfill_hours=$hours：规则卡与预览都写 $shown',
  async ({ hours, shown }) => {
    const http = inviteServer({ config: () => inviteAnswer({ backfill_hours: hours }) });
    const view = mount(http.api);
    await screen.findAllByText(inviteCode, { exact: false });
    const user = userEvent.setup();
    const dialog = await openPreview(user);
    await user.click(within(dialog).getByText(words.guest));
    expect(durations(pageText(view.container)), '规则卡').toEqual([shown]);
    expect(durations(squash(dialog.textContent)), '邀请预览').toEqual([shown]);
  },
);

/** 奖励活动卡：从卡标题往上找，到再往上一层就会带进邀请规则卡为止。 */
function rewardCard(root: HTMLElement): HTMLElement {
  const title = squash(copy.rewardTitle);
  const rules = squash(copy.rulesTitle);
  let card = Array.from(root.querySelectorAll<HTMLElement>('*')).find(
    (element) => squash(element.textContent) === title,
  );
  expect(card, `页面上有「${copy.rewardTitle}」`).toBeDefined();
  while (card!.parentElement !== null && !squash(card!.parentElement.textContent).includes(rules))
    card = card!.parentElement;
  return card!;
}

/**
 * BR-INV-18 细则：活动有效时规则摘要至少写明的几件事，每件事的条件和结果要在同一句里、按这个先后说。
 * 正文还没定稿（06 Q-F4），所以只认说法不逐字比对；08 定稿换了说法时这里跟着改。
 */
const REWARD_RULES: { name: string; says: RegExp }[] = [
  {
    name: '好友首单确认收货并结算后发放',
    says: /首单(?:在)?确认收货(?:并|、|，|且)?(?:联盟)?结算后(?:才|再)?发放/,
  },
  { name: '每位好友只发一次', says: /每[位个]好友(?:只|仅|最多)(?:能|会)?(?:发放?|奖励|得)一次/ },
  {
    name: '同设备或同网络不发',
    says: /同(?:一|一台|一部)?(?:手机|设备)(?:或|、|或者)(?:使用)?同(?:一|一个)?网络(?:的)?，?(?:都|均)?不(?:会|予)?发/,
  },
  { name: '预算用完即止', says: /[用发领]完(?:即止|为止|就停止|后?停止发放|后?不再发放)/ },
];
/** 下单期限：须在绑定后 N 天内下单。 */
const DEADLINE = /(?<![无不毋])须(?:要)?在绑定后(\d+)天内(?:完成)?下单/;
/** 把上面任一条说反的词。摘要里一个都不该有。 */
const REVERSED =
  /无需|不需|不必|不用|不限|不只|不止|不仅|不一定|未必|并非|并不|不是|不在|除非|反而|仍可|仍会|继续发|即使|重复发|再领|多次|[货算]前发/;

it.each([
  { label: '为 45', days: 45, shown: ['45天'] },
  { label: '缺失', days: undefined, shown: [] },
])(
  '[AC-F1-12b-INVITE#21] 奖励活动有效、eligibility_days $label：活动规则逐条写明，下单期限只按配置写，取不到就不写天数',
  async ({ days, shown }) => {
    // 补填期限给 36 小时，页面上写「天」的就只剩奖励活动的下单期限。
    const http = inviteServer({
      config: () =>
        inviteAnswer({
          backfill_hours: 36,
          reward_enabled: true,
          reward_amount_fen: 1000,
          eligibility_days: days,
        }),
    });
    const view = mount(http.api);
    await screen.findAllByText(copy.rewardTitle, { exact: false });
    const written = durations(pageText(view.container));
    expect(written).toContain('36小时');
    expect(written.filter((duration) => duration.endsWith('天'))).toEqual(shown);
    // 奖励句自己也提到首单和结算，先去掉它，剩下的才是活动规则摘要。
    const card = squash(rewardCard(view.container).textContent);
    const tip = squash(copy.rewardTip.replace('{amount}', '¥10'));
    expect(card).toContain(tip);
    const said = card.replace(tip, '。').split(/[。；;]/);
    for (const { name, says } of REWARD_RULES)
      expect(
        said.filter((sentence) => says.test(sentence)),
        `活动规则写明「${name}」`,
      ).toHaveLength(1);
    expect(
      said.flatMap((sentence) => DEADLINE.exec(sentence)?.[1] ?? []).map((days) => `${days}天`),
      '下单期限从绑定算起，配置没给时整条不出现',
    ).toEqual(shown);
    expect(said.filter((sentence) => REVERSED.test(sentence))).toEqual([]);
  },
);

const articleId = '00000000-0000-4000-8000-0000000f1053';

it.each([
  { label: '不是帮助页', target: { route: 'Withdraw', params: { article_id: articleId } } },
  {
    label: '多带了别的参数',
    target: { route: 'Help', params: { article_id: articleId, from: 'invite' } },
  },
  { label: '没有 article_id', target: { route: 'Help', params: {} } },
])(
  '[AC-F1-12b-INVITE#22] help_links 的目标$label：按没配置处理，【完整规则】【活动规则】都不显示',
  async ({ target }) => {
    const values = {
      ...config(inviteConfig({ enabled: true, amount_fen: 1000 })),
      help_links: { invite_rules: target, invite_reward_rules: target },
    };
    const http = inviteServer({ config: () => ({ values }) });
    const view = mount(http.api);
    // 奖励活动卡已出现，说明配置（含 help_links）已生效。
    await screen.findAllByText(copy.rewardTitle, { exact: false });
    expect(pageText(view.container)).toContain(squash(copy.rulesTitle));
    for (const name of [copy.rulesFull, copy.rewardRules]) {
      expect(controls(new RegExp(name)), `不应出现入口「${name}」`).toEqual([]);
    }
  },
);
