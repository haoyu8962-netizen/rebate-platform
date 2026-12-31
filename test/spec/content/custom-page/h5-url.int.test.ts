// F1-18a：GET /admin/v1/pages/{page_key} 对专题页多返回 h5_url（contracts/openapi.yaml AdminPageConfig）。
// 地址由配置项 h5_base_url 拼出；没有可用的 h5_base_url 时是 null，请求照样成功。
import { expect, it } from 'vitest';
import { useHarness } from '../../admin/auth/kit.ts';
import { putRow } from '../config-items/kit.ts';
import {
  detail,
  publish,
  rejected,
  save,
  sections,
  seedDraft,
  send,
  setup,
  success,
  type PageList,
} from '../pages-admin/kit.ts';

const h = useHarness();
const PAGE = 'custom:autumn_promo';
const KEY = 'h5_url';

/** `base` 为 undefined 表示不写 h5_base_url 这一项。 */
interface Case {
  readonly name: string;
  readonly base: unknown;
  readonly url: string | null;
}
const CASES: readonly Case[] = [
  {
    name: '是根地址',
    base: 'https://h5.example.test',
    url: 'https://h5.example.test/custom?slug=autumn_promo',
  },
  {
    name: '带一个尾斜杠',
    base: 'https://h5.example.test/',
    url: 'https://h5.example.test/custom?slug=autumn_promo',
  },
  {
    name: '带路径',
    base: 'https://h5.example.test/app',
    url: 'https://h5.example.test/app/custom?slug=autumn_promo',
  },
  { name: '没有这一项', base: undefined, url: null },
  { name: '是 http 地址', base: 'http://h5.example.test', url: null },
  { name: '带 ?', base: 'https://h5.example.test/?from=admin', url: null },
  { name: '带 #', base: 'https://h5.example.test/#top', url: null },
  { name: '不是字符串', base: 42, url: null },
];

it.each(CASES)('[AC-F1-18a#16] h5_base_url $name：专题页详情的 h5_url 是 $url', async (row) => {
  const f = await setup(h);
  if (row.base !== undefined) await putRow(h, f.appId, 'h5_base_url', row.base);
  await seedDraft(h, f, PAGE, sections());
  const page = await detail(f, PAGE);
  expect(page).toMatchObject({ page_key: PAGE, revision: 1, latest_version: 1 });
  // 键必须在：null 与「没有这个键」是两回事。
  expect(page).toHaveProperty(KEY, row.url);
});

it('[AC-F1-18a#17] 只有专题页详情带 h5_url：home、me、search 的详情，页面列表的每一项，专题页发布、改灰度与回滚的返回都没有这个键；没保存过的专题页详情仍是 30701', async () => {
  const f = await setup(h);
  await putRow(h, f.appId, 'h5_base_url', 'https://h5.example.test/');
  const others = ['home', 'me', 'search'];
  for (const key of others) await seedDraft(h, f, key, []);

  await save(f, PAGE, 0);
  expect(await publish(f, PAGE, 1, 1), '全量发布').not.toHaveProperty(KEY);
  await save(f, PAGE, 2);
  expect(await publish(f, PAGE, 3, 2, 10), '灰度发布').not.toHaveProperty(KEY);
  const gray = { gray_percent: 50, expected_revision: 4 };
  expect(await success(await send(f, 'gray', PAGE, gray)), '改灰度').not.toHaveProperty(KEY);
  const back = { version: 2, expected_revision: 5 };
  expect(await success(await send(f, 'rollback', PAGE, back)), '回滚').not.toHaveProperty(KEY);

  for (const key of others) expect(await detail(f, key), key).not.toHaveProperty(KEY);
  const { items } = await success<PageList>(await send(f, 'list'));
  expect(items.map((item) => item.page_key)).toEqual([PAGE, ...others]);
  for (const item of items) expect(item, `列表 ${item.page_key}`).not.toHaveProperty(KEY);
  await rejected(await send(f, 'detail', 'custom:never_saved'), 30701);

  const url = 'https://h5.example.test/custom?slug=autumn_promo';
  expect(await detail(f, PAGE)).toHaveProperty(KEY, url);
});
