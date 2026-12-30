// Request stubs and page checks for the frozen dashboard cases whose placeholder pages are now real
// (F1-10n). They live here, imported inside the case bodies, so the frozen files change only there.
import { waitFor, within } from '@testing-library/react';
import { expect } from 'vitest';
import { ok, type Server } from '../admin-dashboard/dashboard-fixtures.ts';
import { mainElement } from '../admin-dashboard/dashboard-helpers.ts';
import { APPEALS, APPEAL_PAGE } from './risk-stubs.ts';

export { APPEALS };
export const AGREEMENTS = '/admin/v1/agreements';

/** The dashboard server, which also answers `path` with `data` (the request is logged as usual). */
function answering(server: Server, path: string, data: (query: URLSearchParams) => unknown) {
  const base = server.fetch;
  server.fetch = async (input, init) => {
    const answer = await base(input, init);
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.pathname === path ? ok(data(url.searchParams)) : answer;
  };
  return server;
}

/** Answers the agreement list with the contract's example: one labor agreement. */
export function serverWithAgreements(server: Server): Server {
  const version = {
    type: 'labor_agreement',
    version: 2,
    min_version: 2,
    requires_resign: true,
    article_id: '0199a3b4-0000-7000-8000-000000000003',
    article_version: 2,
    text_sha256: '0'.repeat(64),
    url: 'https://cdn.example.test/legal/labor-agreement-v2.html',
    legal_confirmed_by: 'legal-zhang',
    legal_confirm_note: '劳务协议第 2 版需重签',
    published_at: '2026-10-02T09:00:00+08:00',
    published_by: '0199a3b4-0000-7000-8000-00000000000a',
  };
  return answering(server, AGREEMENTS, (query) => {
    const type = query.get('type');
    const items = type === null || type === version.type ? [version] : [];
    return { items, page: 1, page_size: 20, total: items.length };
  });
}
/** The real content page of an account with content.agreement only: its agreements, as read. */
export async function agreementsShown(): Promise<void> {
  const main = within(mainElement());
  await waitFor(() => expect(main.queryByText('legal-zhang')).not.toBeNull());
  expect(main.queryByRole('heading', { name: '内容管理' })).not.toBeNull();
  expect(main.queryByText('legal-zhang')?.closest('tr')?.textContent).toContain('劳务协议');
  expect(mainElement().textContent).not.toContain('尚未接入');
}

/** Answers the appeal list with one open appeal. */
export const serverWithAppeals = (server: Server): Server =>
  answering(server, APPEALS, () => APPEAL_PAGE);
