import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { scene, export_resource } from '../../../../packages/contracts-ts/src/enums.gen.ts';
import { parseYamlLite } from '../../../../tools/lib/yaml-lite.ts';

// BR-TEXT-25, task §9.7.
const resourceNames = {
  users: '用户列表',
  audit_logs: '操作日志',
  tax_withdrawals: '涉税季度导出',
  ledger: '余额流水',
  orders: '订单列表',
};
const sceneNames = {
  search: '搜索结果',
  detail: '商品详情',
  home_card: '首页卡片',
  feed: '信息流',
  clipboard: '剪贴板识别',
  agent: 'AI 助手',
  share: '分享',
  h5: 'H5',
  push: '推送',
  taolijin: '淘礼金',
  watch_alert: '关注提醒',
  share_ext: '分享扩展',
  wechat_bot: '微信入口',
  mcp: 'MCP',
};
const riskSceneNames = {
  register: '注册与登录',
  withdraw: '提现',
  withdrawal: '提现',
  payout_account: '收款账户',
  blocked_request: '其他请求',
  invite_relation: '邀请关系',
  order: '订单',
};

it('[AC-F1-08czb-DICT#1] 后台字典默认文案补齐，新键在资金术语清单里归段', () => {
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
  const { texts } = JSON.parse(
    readFileSync(resolve(repo, 'contracts/texts.admin.default.json'), 'utf8'),
  ) as {
    texts: Record<string, string>;
  };
  const spec = parseYamlLite(readFileSync(resolve(repo, 'specs/fund-term-keys.yaml'), 'utf8')) as {
    fund_terms: { keys: string[]; prefixes: string[] };
    ordinary: { keys: string[]; prefixes: string[] };
  };

  expect(Object.keys(sceneNames).sort()).toEqual([...scene].sort());
  expect(Object.keys(resourceNames).sort()).toEqual([...export_resource].sort());
  for (const [prefix, names] of [
    ['admin_dict.export_resource.', resourceNames],
    ['admin_dict.scene.', sceneNames],
    ['admin_dict.risk_rules.scene.', riskSceneNames],
  ] as const) {
    for (const [code, name] of Object.entries(names)) {
      const key = prefix + code;
      expect(texts[key], key).toBe(name);
      expect(spec.ordinary.keys, key).toContain(key);
      expect(
        spec.fund_terms.keys.includes(key) ||
          spec.fund_terms.prefixes.some((value) => key.startsWith(value)),
        key,
      ).toBe(false);
    }
  }
  const blacklist = 'admin_dict.recon_diff_type.blacklist_after_credit';
  expect(texts[blacklist]).toBe('已入账订单命中黑名单待复核');
  expect(spec.fund_terms.prefixes.filter((prefix) => blacklist.startsWith(prefix))).toContain(
    'admin_dict.recon_diff_type.',
  );
});
