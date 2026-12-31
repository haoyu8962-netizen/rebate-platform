// @vitest-environment jsdom
// F1-18b 进页：没有桥、slug 不合格、活动已结束的几种来路、失败重试、登录与未登录。
import { fireEvent, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import {
  banner,
  bannerItem,
  card,
  grid,
  notFound,
  ok,
  pageData,
  serverError,
  success,
  TEXT,
} from './fixtures.ts';
import {
  lacks,
  lacksBanner,
  open,
  quiet,
  retryButtons,
  sees,
  seesBanner,
  seesCard,
} from './helpers.ts';

const MAIN = '冬日主会场';
const main = banner('top', [bannerItem(MAIN)]);

it('[AC-F1-18b#4] 没有桥：显示「请在凑狸 App 内打开」且没有任何网络请求；有桥时取页并显示内容', async () => {
  const outside = await open({ sections: [main], bridge: null });
  await sees(TEXT.openInApp);
  await quiet();
  expect(outside.http.requests).toEqual([]);
  lacksBanner(MAIN);

  const inside = await open({ sections: [main] });
  await seesBanner(MAIN);
  lacks(TEXT.openInApp);
  expect(inside.http.pageRequests()).toHaveLength(1);
});

it('[AC-F1-18b#5] slug 缺失、为空、含大写、58 位：显示「活动已结束」，没有取页请求', async () => {
  for (const search of ['', '?slug=', '?slug=Double12', `?slug=${'a'.repeat(58)}`]) {
    const { http } = await open({ sections: [main], search });
    await sees(TEXT.ended);
    await quiet();
    expect(http.requests, `地址参数 ${search}`).toEqual([]);
    lacksBanner(MAIN);
  }
});

it('[AC-F1-18b#6] 57 位合法 slug：发一次取页请求，路径解码后是 /v1/pages/custom:<slug>', async () => {
  const slug = `${'a'.repeat(50)}-2026_z`;
  expect(slug).toHaveLength(57);
  const { http } = await open({
    page: () => success(pageData([main], slug)),
    search: `?slug=${slug}`,
  });
  await seesBanner(MAIN);
  await quiet();
  expect(http.pageRequests().map(({ path }) => path)).toEqual([`/v1/pages/custom:${slug}`]);
  lacks(TEXT.ended);
});

it('[AC-F1-18b#7] 取页得到 30701 或 sections 为空：显示「活动已结束」，不给重试；有内容时不显示这句', async () => {
  await open({ page: notFound });
  await sees(TEXT.ended);
  expect(retryButtons()).toHaveLength(0);

  await open({ sections: [] });
  await sees(TEXT.ended);
  expect(retryButtons()).toHaveLength(0);

  await open({ sections: [main] });
  await seesBanner(MAIN);
  lacks(TEXT.ended);
});

it('[AC-F1-18b#8] 区块全部被过滤，或商品列表取到空、又没有 banner：显示「活动已结束」；多一张 banner 就照常显示', async () => {
  const unknown = { id: 'future', type: 'future_card', version: 1 };
  await open({ sections: [unknown] });
  await sees(TEXT.ended);

  const goods = grid('goods', '今日好物');
  await open({ sections: [goods], items: { goods: [] } });
  await sees(TEXT.ended);
  lacks('今日好物');

  await open({ sections: [unknown, goods, main], items: { goods: [] } });
  await seesBanner(MAIN);
  await quiet();
  lacks(TEXT.ended, '今日好物');
});

it('[AC-F1-18b#9] 其他失败（服务端错误、断网）：显示重试按钮而不是「活动已结束」，点它重新请求，成功后显示内容', async () => {
  const failures = [serverError, () => Promise.reject(new TypeError('Failed to fetch'))];
  for (const failure of failures) {
    let attempts = 0;
    const { http } = await open({
      page: () => {
        attempts += 1;
        return attempts === 1 ? failure() : success(pageData([main]));
      },
    });
    await waitFor(() => expect(retryButtons()).toHaveLength(1));
    lacks(TEXT.ended);
    lacksBanner(MAIN);
    expect(http.pageRequests()).toHaveLength(1);

    fireEvent.click(retryButtons()[0] as HTMLElement);
    await seesBanner(MAIN);
    expect(http.pageRequests()).toHaveLength(2);
    expect(retryButtons()).toHaveLength(0);
  }
});

it('[AC-F1-18b#10] 未登录（取不到令牌）能看到内容、请求不带令牌；已登录时取页与取商品的请求都带令牌', async () => {
  const sections = [main, grid('goods', '今日好物')];
  const items = { goods: [card('保温杯')] };

  const guest = await open({
    sections,
    items,
    bridge: {
      answers: { 'auth.getH5Token': (request) => ({ id: request.id, code: 90401, msg: '' }) },
    },
  });
  await seesBanner(MAIN);
  await seesCard('保温杯');
  expect(guest.http.requests.map(({ authorization }) => authorization)).toEqual([null, null]);

  const member = await open({
    sections,
    items,
    bridge: {
      answers: {
        'auth.getH5Token': (request) =>
          ok(request, {
            token: 'h5-test-member',
            expire_at: '2099-01-01T00:00:00Z',
            scope: 'standard',
          }),
      },
    },
  });
  await seesBanner(MAIN);
  await seesCard('保温杯');
  expect(member.http.requests.map(({ authorization }) => authorization)).toEqual([
    'Bearer h5-test-member',
    'Bearer h5-test-member',
  ]);
});
