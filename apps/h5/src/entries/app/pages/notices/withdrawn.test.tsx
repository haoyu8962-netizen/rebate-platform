import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ApiProvider } from '../../../../shared/api/app-api.ts';
import { createApiClient } from '../../../../shared/api/index.ts';
import { createQueryClient, createQueryProvider } from '../../../../shared/query.ts';
import { noticesTexts } from '../../../../texts/notices.ts';
import { agreementsTexts } from '../../../../texts/agreements.ts';
import { AgreementPage } from '../agreements/index.ts';
import { NoticePage } from './index.ts';
import { MemoryRouter } from './router.ts';

const clients: ReturnType<typeof createQueryClient>[] = [];
afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
});

function reply(data: unknown, code = 0, status = 200): Response {
  return new Response(JSON.stringify({ code, msg: '', data, trace_id: 't' }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

const PRIVACY_ARTICLE = '019d3b42-7c95-734c-85dc-09137875f2a2';

function article(id: string, version: number) {
  return {
    article_id: id,
    category: id === PRIVACY_ARTICLE ? 'agreement' : 'notice',
    title: `title ${id}`,
    version,
    published_at: '2026-10-01T00:00:00+08:00',
    body: JSON.stringify({
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: `body ${id}` }] }],
    }),
  };
}

/** The article is published until `withdraw()`; afterwards every detail request answers 30701. */
function fakeApi(articleVersion = 2) {
  let withdrawn = false;
  const requests: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    requests.push(url.pathname + url.search);
    if (url.pathname === '/v1/agreements/privacy') {
      return reply({
        type: 'privacy',
        version: 7,
        min_version: 1,
        article_id: PRIVACY_ARTICLE,
        article_version: 2,
        published_at: '2026-10-02T00:00:00+08:00',
        text_sha256: 'a'.repeat(64),
        url: 'https://app.example.invalid/agreement?type=privacy&version=7',
      });
    }
    const id = decodeURIComponent(url.pathname.split('/').at(-1)!);
    return withdrawn ? reply(null, 30701, 404) : reply(article(id, articleVersion));
  };
  const api = createApiClient({
    baseUrl: 'https://api.example.invalid',
    headers: () => ({}),
    fetch,
  });
  return {
    api,
    requests,
    withdraw() {
      withdrawn = true;
    },
  };
}

function renderAt(
  client: ReturnType<typeof createQueryClient>,
  api: ReturnType<typeof fakeApi>['api'],
  path: string,
) {
  const page = path.startsWith('/agreement') ? <AgreementPage /> : <NoticePage />;
  return render(
    createQueryProvider(
      <ApiProvider api={api}>
        <MemoryRouter initialEntries={[path]}>{page}</MemoryRouter>
      </ApiProvider>,
      client,
    ),
  );
}

it.each([
  { id: 1, requested: 6, returnedBody: 2, reads: 1 },
  { id: 2, requested: 7, returnedBody: 3, reads: 2 },
])(
  '[AC-H5-1199#$id] hides mismatched agreement or article revisions ($requested, $returnedBody)',
  async ({ requested, returnedBody, reads }) => {
    const client = createQueryClient();
    clients.push(client);
    const http = fakeApi(returnedBody);
    renderAt(client, http.api, `/agreement?type=privacy&version=${requested}`);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(http.requests).toHaveLength(reads);
  },
);

for (const [path, id, goneText] of [
  ['/notice?article_id=n1', 'n1', noticesTexts.goneTitle],
  ['/agreement?type=privacy', PRIVACY_ARTICLE, agreementsTexts.unpublishedTitle],
] as const) {
  it(`${path}: a refetch answering 30701 replaces the cached text with the withdrawn state`, async () => {
    const client = createQueryClient();
    clients.push(client);
    const http = fakeApi();
    const first = renderAt(client, http.api, path);
    expect(await screen.findByText(`body ${id}`)).toBeTruthy();
    if (id === PRIVACY_ARTICLE) {
      expect(screen.getByText(agreementsTexts.updatedAt('2026-10-02'))).toBeTruthy();
      expect(screen.queryByText(agreementsTexts.updatedAt('2026-10-01'))).toBeNull();
    }
    first.unmount();

    // Only notices need an explicit invalidation. Reopening an agreement must recheck both
    // the published version and the article, even if the same QueryClient is reused.
    http.withdraw();
    if (id !== PRIVACY_ARTICLE) await client.invalidateQueries({ refetchType: 'none' });
    renderAt(client, http.api, path);
    expect(await screen.findByText(goneText)).toBeTruthy();
    expect(screen.queryByText(`body ${id}`)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    const read =
      id === PRIVACY_ARTICLE
        ? ['/v1/agreements/privacy', `/v1/articles/${id}?version=2`]
        : [`/v1/articles/${id}`];
    expect(http.requests).toEqual([...read, ...read]);
  });
}
