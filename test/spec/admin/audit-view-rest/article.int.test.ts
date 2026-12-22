import { it } from 'vitest';
import { signedIn, useHarness } from '../../content/articles-admin/harness.ts';
import { create, publish, setup } from '../../content/articles-admin/kit.ts';
import { expectView, windowAt } from '../audit-view-funds-auth/kit.ts';

const h = useHarness(() => import('@couli/db/testing'));

it('[AC-B1-34w-CHAIN#7] 发布文章后可按三栏查询操作日志', async () => {
  const f = await setup(h);
  const { article_id } = await create(f);
  await publish(f, article_id, 0, 1);
  const at = f.clock.now();
  const token = await signedIn(h, f, f.owner);
  await expectView(
    {
      token,
      read: async (token, url = '/admin/v1/audit-logs') => {
        const response = await f.app.inject({
          method: 'GET',
          url,
          headers: { authorization: `Bearer ${token}` },
          remoteAddress: '127.0.0.1',
        });
        return { statusCode: response.statusCode, json: response.json.bind(response), headers: {} };
      },
    },
    windowAt(at),
    {
      action: 'article_publish',
      target_type: 'article',
      target_id: article_id,
      permission: 'content.article',
    },
  );
});
