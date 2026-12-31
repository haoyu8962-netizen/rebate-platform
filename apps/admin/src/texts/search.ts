// Top-bar search copy (design/specs/admin-search.md; boards AdmSearchMulti, AdmSearchNoHit).
// 08 has no keys for these: board copy, registered as admin.search.*. The no-hit copy never says
// whether the object is missing or outside the account's permissions (BR-ID-34, 一框搜).
import type { AdminSearchHitType } from '@couli/contracts-ts';

const TYPE_LABELS: Readonly<Record<AdminSearchHitType, string>> = {
  order: '订单',
  user: '用户',
  withdrawal: '提现单',
};

export const searchTexts = {
  regionLabel: '一框搜',
  placeholder: '订单号 / 提现单号 / 手机号 / UID',
  /** Type name of a hit (BR-TEXT-25 admin_dict wording). */
  typeLabel: (type: AdminSearchHitType): string => TYPE_LABELS[type],
  /** Screen-reader name of a candidate: 「<类型名> <id> <summary>」. */
  optionName: (type: AdminSearchHitType, id: string, summary: string): string =>
    `${TYPE_LABELS[type]} ${id} ${summary}`,
  listLabel: '搜索结果',
  multiHeader: (count: number): string => `匹配 ${count} 条`,
  truncated: '结果较多，只显示前 10 条，请输入更完整的号码',
  noHitTitle: (query: string): string => `没有找到「${query}」`,
  noHitDescription: '按订单号、提现单号、完整手机号、UID 都没有匹配。',
  noHitFooter: '手机号须输入完整 11 位；订单号、提现单号、UID 按完整值匹配。',
  /** 20001 fields=[q] or a query over 64 characters (checked locally before sending). */
  invalid: '请输入 1–64 个字的号码',
  /** Network failure, 5xx or any other error (BR-TEXT-14 wording). */
  failed: '网络异常或服务暂不可用，搜索失败，请稍后重试。',
} as const;

/** 首页配置里的「搜索词设置」：热词、搜索框默认词、关键词直达（BR-TEXT-28 批 1）。 */
export const searchWordsTexts = {
  title: '搜索词设置',
  back: '返回编辑器',
  separator: '、',
  hotWords: {
    title: (count: number, max: number): string => `热词（${count}/${max}）`,
    hint: '按这里的顺序显示在搜索页；全部删掉就不显示热词。',
    empty: '暂无热词',
    label: (n: number): string => `第 ${n} 个热词`,
    add: '添加热词',
    save: '保存热词',
    saved: '热词已保存',
    up: (n: number): string => `上移第 ${n} 个热词`,
    down: (n: number): string => `下移第 ${n} 个热词`,
    remove: (n: number): string => `删除第 ${n} 个热词`,
  },
  defaultWord: {
    title: '默认词',
    hint: '显示在搜索框里的提示词；清空后保存，App 显示内置的提示语。',
    label: '搜索框默认词',
    save: '保存默认词',
    saved: '默认词已保存',
  },
  routes: {
    title: (count: number, max: number): string => `关键词直达（${count}/${max}）`,
    hint: '用户搜的词和关键词完全一样时（不分大小写），直接打开对应页面。',
    empty: '暂无关键词直达',
    row: (n: number): string => `第 ${n} 条直达`,
    keyword: '关键词',
    keywordOf: (n: number): string => `第 ${n} 条的关键词`,
    targetOf: (n: number): string => `第 ${n} 条的跳转目标`,
    add: '添加直达',
    save: '保存直达',
    saved: '关键词直达已保存',
    remove: (n: number): string => `删除第 ${n} 条直达`,
    line: (keyword: string, target: string): string => `${keyword} → ${target}`,
  },
  /** 跳转目标控件在这里的说明：没有 JSON 编辑框，固定入口也可以填。 */
  target: {
    route: '页面代号由开发提供；需要参数的页面在这里填不了（已存的参数会原样保留）',
    raw: '这里改不了，保存时会原样保留',
  },
  check: {
    required: '请填写，不能只有空格',
    tooLong: (max: number): string => `最多 ${max} 个字`,
    duplicate: (n: number): string => `与第 ${n} 个热词重复`,
    duplicateKeyword: (n: number): string => `与第 ${n} 条的关键词重复`,
    param: '这个参数不对，这里改不了；请换选其他页面，或删掉这条重新添加',
    refused: '这一项没有通过校验，请修改',
  },
  live: {
    label: '线上现在是：',
    none: '未设置',
  },
  errors: {
    conflict: '已被他人修改，这次没有保存。你的输入还在，请对照线上内容，确认后再点保存。',
    unknownApplied: '没有收到确定的结果；重新读取后核对，线上已经是你提交的内容。',
    unknownNotApplied:
      '没有收到确定的结果；重新读取后核对，线上还不是你提交的内容。你的输入还在，请核对后再决定是否保存。',
    conflictUnread: '已被他人修改，这次没有保存。你的输入还在，但线上内容读取失败。',
    unknownUnread: '没有收到确定的结果，可能已经生效；线上内容读取失败，请重新读取后核对。',
    reread: '已读取线上内容，你的输入还在，请核对后再决定是否保存。',
    rereadFailed: '线上内容读取失败，请稍后再试。',
    invalid: '校验失败，请修改以下位置：',
    /** 位置太多时最后一行。 */
    morePlaces: (n: number): string => `另有 ${n} 处，已在下面标出`,
    invalidNoFields: '校验失败，请检查内容后重试。',
    located: (place: string, path: string): string => `${place}（${path}）`,
    rateLimited: '操作太频繁，请稍后再试。',
    failed: (msg: string): string => (msg === '' ? '保存失败，请稍后重试。' : `保存失败：${msg}`),
    reload: '重新读取',
  },
} as const;
