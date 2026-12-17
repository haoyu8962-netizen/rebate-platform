// @vitest-environment jsdom
import { act, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { LOADING, mount } from './helpers.ts';
import {
  AGREEMENT_BODY,
  AGREEMENT_TYPES,
  agreementUrls,
  agreementVersions,
  agreements,
  body,
  defaultReply,
  reply,
  server,
  urls,
  type AgreementVersion,
} from './fixtures.ts';

const ERROR_TEXT = /失败|出错|无法/;
const meta = (type: (typeof AGREEMENT_TYPES)[number]): AgreementVersion =>
  agreementVersions[AGREEMENT_TYPES.indexOf(type)]!;
const privacy = meta('privacy');

/** Earlier privacy versions: each agreement version names its own, different article revision. */
const editions = [
  { version: 1, article_version: 3, at: '2026-08-31T18:00:00Z', text: '第一版隐私政策正文。' },
  { version: 2, article_version: 5, at: '2026-09-14T18:00:00Z', text: '第二版隐私政策正文。' },
] as const;

function edition(version: 1 | 2): AgreementVersion {
  const item = editions[version - 1]!;
  return {
    ...privacy,
    version: item.version,
    min_version: item.version,
    article_version: item.article_version,
    url: `https://cdn.example.test/legal/privacy-v${item.version}.html`,
    published_at: item.at,
  };
}

/** defaultReply plus privacy versions 1 and 2 (metadata by version, text by article_version). */
function historyReply(url: URL): Response {
  const version = url.searchParams.get('version');
  if (url.pathname === `/v1/agreements/${privacy.type}`) {
    const item = editions.find((entry) => String(entry.version) === version);
    if (item) return reply(edition(item.version));
  }
  if (url.pathname === `/v1/articles/${privacy.article_id}`) {
    const item = editions.find((entry) => String(entry.article_version) === version);
    if (item) {
      return reply({
        ...agreements[1],
        version: item.article_version,
        published_at: item.at,
        body: body(item.text),
      });
    }
  }
  return defaultReply(url);
}

/** Lets late responses and any follow-up request they would trigger run to completion. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

for (const [number, type] of [
  [1, 'agreement'],
  [2, 'privacy'],
  [3, 'sdk_list'],
  [18, 'labor_agreement'],
  [19, 'collect_list'],
] as const) {
  const article = agreements[AGREEMENT_TYPES.indexOf(type)]!;
  it(`[AC-F1-03c-AGREEMENT#${number}] ${type} 匿名读取对应协议，标题、版本、北京日期和正文来自接口`, async () => {
    const http = server();
    const view = mount(http.api, `/agreement?type=${type}`);
    expect(await screen.findByRole('heading', { name: article.title, level: 1 })).toBeTruthy();
    // The agreement version from getAgreementVersion, not the revision of the article holding it.
    expect(view.container.textContent).toMatch(/版本\s*7/);
    expect(view.container.textContent).not.toMatch(/版本\s*12/);
    expect(view.container.textContent).toMatch(/更新日期\s*2026-10-01/);
    expect(screen.getByText(AGREEMENT_BODY).tagName).toBe('P');
    expect(urls(http.requests)).toEqual(agreementUrls(meta(type)));
    for (const request of http.requests) {
      expect(request.method).toBe('GET');
      expect(request.headers.has('Authorization')).toBe(false);
    }
  });
}

for (const [index, query] of [
  '',
  '?type=arbitrary/../../unsafe?x=1',
  '?type=',
  '?type=Privacy',
].entries()) {
  it(`[AC-F1-03c-AGREEMENT#${4 + index}] 缺省或非法 type ${query} 固定回退 agreement，不拼接任意路径`, async () => {
    const http = server();
    mount(http.api, `/agreement${query}`);
    expect(
      await screen.findByRole('heading', { name: agreements[0]!.title, level: 1 }),
    ).toBeTruthy();
    expect(urls(http.requests)).toEqual(agreementUrls(meta('agreement')));
  });
}

it('[AC-F1-03c-AGREEMENT#8] 30701 显示协议暂未发布空态，不请求协议列表或其他版本', async () => {
  const http = server(() => reply(null, 30701, 404));
  mount(http.api, '/agreement?type=privacy');
  expect(await screen.findByText('协议暂未发布')).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(urls(http.requests)).toEqual(['/v1/agreements/privacy']);
});

it('[AC-F1-03c-AGREEMENT#9] 协议其他错误可重试一次，始终不请求列表', async () => {
  const http = server((url, count) => (count === 1 ? reply(null, 50001, 500) : defaultReply(url)));
  mount(http.api, '/agreement?type=privacy');
  expect((await screen.findByRole('alert')).textContent).toMatch(ERROR_TEXT);
  expect(http.requests).toHaveLength(1);
  await userEvent.setup().click(screen.getByRole('button', { name: /重试|重新加载/ }));
  expect(await screen.findByText(AGREEMENT_BODY)).toBeTruthy();
  expect(urls(http.requests)).toEqual(['/v1/agreements/privacy', ...agreementUrls(privacy)]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('[AC-F1-03c-AGREEMENT#10] 加载协议时有加载态，收到后移除', async () => {
  const metadata = Promise.withResolvers<Response>();
  const text = Promise.withResolvers<Response>();
  const http = server((url) =>
    url.pathname.startsWith('/v1/agreements/') ? metadata.promise : text.promise,
  );
  const view = mount(http.api, '/agreement');
  await waitFor(() => expect(http.requests).toHaveLength(1));
  expect(view.container.querySelector(LOADING)).not.toBeNull();
  expect(screen.queryByText('协议暂未发布')).toBeNull();
  await act(async () => {
    metadata.resolve(reply(meta('agreement')));
  });
  // Metadata alone is not the agreement: loading stays until its text arrives.
  await waitFor(() => expect(http.requests).toHaveLength(2));
  expect(view.container.querySelector(LOADING)).not.toBeNull();
  expect(screen.queryByText(AGREEMENT_BODY)).toBeNull();
  await act(async () => {
    text.resolve(reply(agreements[0]));
  });
  expect(await screen.findByText(AGREEMENT_BODY)).toBeTruthy();
  expect(
    view.container.querySelector('[aria-busy="true"], [data-slot="skeleton-block"]'),
  ).toBeNull();
  expect(urls(http.requests)).toEqual(agreementUrls(meta('agreement')));
});

it('[AC-F1-03c-AGREEMENT#13] 同页更换 type 按新协议请求并更新标题', async () => {
  const http = server();
  const view = mount(http.api, '/agreement?type=privacy');
  await screen.findByRole('heading', { name: agreements[1]!.title, level: 1 });
  await view.go('/agreement?type=sdk_list');
  expect(await screen.findByRole('heading', { name: agreements[2]!.title, level: 1 })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: agreements[1]!.title, level: 1 })).toBeNull();
  expect(urls(http.requests)).toEqual([
    ...agreementUrls(privacy),
    ...agreementUrls(meta('sdk_list')),
  ]);
});

it('[AC-F1-03c-AGREEMENT#14] 协议正文解析失败显示错误态', async () => {
  const http = server((url) =>
    url.pathname.startsWith('/v1/articles/')
      ? reply({ ...agreements[0], body: '{broken' })
      : defaultReply(url),
  );
  mount(http.api, '/agreement');
  expect((await screen.findByRole('alert')).textContent).toMatch(ERROR_TEXT);
  expect(screen.queryByText('{broken')).toBeNull();
  expect(urls(http.requests)).toEqual(agreementUrls(meta('agreement')));
});

for (const [index, path] of [
  '/notice',
  '/notice?article_id=z-maintenance',
  '/agreement?type=privacy',
].entries()) {
  it(`[AC-F1-03c-AGREEMENT#${15 + index}] ${path} 没有 useApi 客户端时显示反馈且不发请求`, async () => {
    const fetch = vi.fn(() => Promise.resolve(reply(null, 50001, 500)));
    vi.stubGlobal('fetch', fetch);
    const view = mount(null, path);
    await waitFor(() =>
      expect(view.container.textContent).toMatch(/失败|出错|无法|尚未|暂未|未开放|未开通|未上线/),
    );
    expect(fetch).not.toHaveBeenCalled();
    expect(screen.queryByText(AGREEMENT_BODY)).toBeNull();
  });
}

it('[AC-F1-03c-AGREEMENT#20] 带 version 按该版本取元数据，再按其 article_id 与 article_version 取正文', async () => {
  const http = server(historyReply);
  const view = mount(http.api, '/agreement?type=privacy&version=2');
  expect(await screen.findByText(editions[1].text)).toBeTruthy();
  expect(screen.getByRole('heading', { name: agreements[1]!.title, level: 1 })).toBeTruthy();
  expect(view.container.textContent).toMatch(/版本\s*2/);
  expect(view.container.textContent).not.toMatch(/版本\s*[57]/);
  expect(view.container.textContent).toMatch(/更新日期\s*2026-09-15/);
  expect(screen.queryByText(AGREEMENT_BODY)).toBeNull();
  expect(urls(http.requests)).toEqual(agreementUrls(edition(2), 2));
  for (const request of http.requests) expect(request.headers.has('Authorization')).toBe(false);
});

it('[AC-F1-03c-AGREEMENT#21] 指定版本不存在（30701）显示暂未发布，不改读当前版本', async () => {
  const http = server(historyReply);
  mount(http.api, '/agreement?type=privacy&version=99');
  expect(await screen.findByText('协议暂未发布')).toBeTruthy();
  await settle();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.queryByText(AGREEMENT_BODY)).toBeNull();
  expect(urls(http.requests)).toEqual(['/v1/agreements/privacy?version=99']);
});

it('[AC-F1-03c-AGREEMENT#22] 正文请求出错显示错误态，重试后按同一 article_id 与 article_version 取到正文', async () => {
  let failures = 0;
  const http = server((url) =>
    url.pathname.startsWith('/v1/articles/') && failures++ === 0
      ? reply(null, 50001, 500)
      : defaultReply(url),
  );
  mount(http.api, '/agreement?type=privacy');
  expect((await screen.findByRole('alert')).textContent).toMatch(ERROR_TEXT);
  expect(urls(http.requests)).toEqual(agreementUrls(privacy));
  await userEvent.setup().click(screen.getByRole('button', { name: /重试|重新加载/ }));
  expect(await screen.findByText(AGREEMENT_BODY)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  // Whether the retry also reloads the metadata is left to the implementation.
  const [metadataUrl, articleUrl] = agreementUrls(privacy);
  const sent = urls(http.requests);
  expect(sent.filter((url) => url === articleUrl)).toHaveLength(2);
  expect(sent.filter((url) => url !== articleUrl).every((url) => url === metadataUrl)).toBe(true);
});

it('[AC-F1-03c-AGREEMENT#23] 同页更换 version 按新版本请求并更新版本、日期与正文', async () => {
  const http = server(historyReply);
  const view = mount(http.api, '/agreement?type=privacy&version=1');
  await screen.findByText(editions[0].text);
  expect(view.container.textContent).toMatch(/更新日期\s*2026-09-01/);
  await view.go('/agreement?type=privacy&version=2');
  expect(await screen.findByText(editions[1].text)).toBeTruthy();
  expect(screen.queryByText(editions[0].text)).toBeNull();
  expect(view.container.textContent).toMatch(/版本\s*2/);
  expect(view.container.textContent).toMatch(/更新日期\s*2026-09-15/);
  expect(urls(http.requests)).toEqual([
    ...agreementUrls(edition(1), 1),
    ...agreementUrls(edition(2), 2),
  ]);
});

it('[AC-F1-03c-AGREEMENT#24] 换 type 后，先前 type 迟到的元数据响应不覆盖新协议', async () => {
  const late = Promise.withResolvers<Response>();
  let held = false;
  const http = server((url) => {
    if (url.pathname === '/v1/agreements/privacy' && !held) {
      held = true;
      return late.promise;
    }
    return defaultReply(url);
  });
  const view = mount(http.api, '/agreement?type=privacy');
  await waitFor(() => expect(http.requests).toHaveLength(1));
  await view.go('/agreement?type=sdk_list');
  expect(await screen.findByRole('heading', { name: agreements[2]!.title, level: 1 })).toBeTruthy();
  await act(async () => {
    late.resolve(reply(privacy));
  });
  await settle();
  expect(screen.getByRole('heading', { name: agreements[2]!.title, level: 1 })).toBeTruthy();
  expect(screen.queryByRole('heading', { name: agreements[1]!.title, level: 1 })).toBeNull();
  expect(screen.getByTestId('location').textContent).toBe('/agreement?type=sdk_list');
});

it('[AC-F1-03c-AGREEMENT#25] 换 version 后，先前版本迟到的正文响应不覆盖新版本', async () => {
  const late = Promise.withResolvers<Response>();
  const first = agreementUrls(edition(1), 1)[1];
  let held = false;
  const http = server((url) => {
    if (url.pathname + url.search === first && !held) {
      held = true;
      return late.promise;
    }
    return historyReply(url);
  });
  const view = mount(http.api, '/agreement?type=privacy&version=1');
  await waitFor(() => expect(urls(http.requests)).toContain(first));
  await view.go('/agreement?type=privacy&version=2');
  expect(await screen.findByText(editions[1].text)).toBeTruthy();
  await act(async () => {
    late.resolve(historyReply(new URL(`https://api.example.invalid${first}`)));
  });
  await settle();
  expect(screen.getByText(editions[1].text)).toBeTruthy();
  expect(screen.queryByText(editions[0].text)).toBeNull();
  expect(view.container.textContent).toMatch(/更新日期\s*2026-09-15/);
});

it('[AC-F1-03c-AGREEMENT#26] 再次打开同一协议重新查当前版本，等待期间不显示上次读到的版本', async () => {
  const NEW_BODY = '隐私政策第八版正文。';
  const current = { ...privacy, version: 8, min_version: 8, article_version: 13 };
  const next = Promise.withResolvers<Response>();
  let metadataReads = 0;
  const http = server((url) => {
    if (url.pathname === '/v1/agreements/privacy' && ++metadataReads === 2) return next.promise;
    if (url.pathname + url.search === agreementUrls(current)[1]) {
      return reply({ ...agreements[1], version: 13, body: body(NEW_BODY) });
    }
    return defaultReply(url);
  });
  const view = mount(http.api, '/agreement?type=privacy');
  await screen.findByText(AGREEMENT_BODY);
  expect(view.container.textContent).toMatch(/版本\s*7/);
  await view.go('/agreement?type=sdk_list');
  await screen.findByRole('heading', { name: agreements[2]!.title, level: 1 });
  await view.go('/agreement?type=privacy');
  await waitFor(() => expect(metadataReads).toBe(2));
  await settle();
  // The current version may have changed: nothing read on an earlier visit stands in for it.
  expect(screen.queryByRole('heading', { name: agreements[1]!.title, level: 1 })).toBeNull();
  expect(screen.queryByText(AGREEMENT_BODY)).toBeNull();
  expect(view.container.textContent).not.toMatch(/版本\s*7/);
  await act(async () => {
    next.resolve(reply(current));
  });
  expect(await screen.findByText(NEW_BODY)).toBeTruthy();
  expect(view.container.textContent).toMatch(/版本\s*8/);
  expect(urls(http.requests)).toEqual([
    ...agreementUrls(privacy),
    ...agreementUrls(meta('sdk_list')),
    ...agreementUrls(current),
  ]);
});

for (const [index, raw] of ['0', '-1', '2.5', 'abc'].entries()) {
  it(`[AC-F1-03c-AGREEMENT#${27 + index}] 显式非法 version=${raw} 不静默显示当前版本`, async () => {
    // A server receiving it answers like the route schema (version: integer ≥ 1) → 20001.
    const http = server((url) =>
      url.pathname.startsWith('/v1/agreements/') &&
      url.searchParams.has('version') &&
      !/^[1-9]\d*$/.test(url.searchParams.get('version')!)
        ? reply(null, 20001, 400)
        : defaultReply(url),
    );
    const view = mount(http.api, `/agreement?type=privacy&version=${raw}`);
    await waitFor(() =>
      expect(view.container.textContent).toMatch(/协议暂未发布|失败|出错|无法|不存在|无效|有误/),
    );
    await settle();
    expect(screen.queryByRole('heading', { name: agreements[1]!.title, level: 1 })).toBeNull();
    expect(screen.queryByText(AGREEMENT_BODY)).toBeNull();
    expect(urls(http.requests)).not.toContain('/v1/agreements/privacy');
    expect(urls(http.requests).some((url) => url.startsWith('/v1/articles'))).toBe(false);
  });
}
