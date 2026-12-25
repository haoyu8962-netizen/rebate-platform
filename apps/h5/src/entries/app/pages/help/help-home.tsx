import type { Schema } from '@couli/contracts-ts';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useMemo, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import {
  Button,
  Card,
  Chip,
  EmptyState,
  ErrorState,
  ListRow,
  Skeleton,
} from '../../../../components/base/index.ts';
import { AlertIcon, ChevronIcon, DocumentIcon } from '../../../../components/icons/index.tsx';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { t } from '../../../../shared/texts.ts';
import { helpTexts } from '../../../../texts/help.ts';
import { CategoryFilters } from '../category-filters.tsx';
import { loadFailureDescription } from '../load-failure.ts';
import { OrderHelp } from './order-help.tsx';
import { CenteredState, ChatIcon, Page } from './parts.tsx';
import { useNavigate } from './router.ts';

/** Help questions change rarely; going back from an article reuses the loaded list. */
const STALE_MS = 5 * 60 * 1000;
/** Page size of the question list (contract maximum 50). */
const PAGE_LIMIT = 20;
export type Topic = Schema<'ArticleHelpSection'> | '';
const sections = [
  ['getting_started', t('help.section.getting_started.name')],
  ['rebate_settlement', t('help.section.rebate_settlement.name')],
  ['orders_claims', t('help.section.orders_claims.name')],
  ['withdraw', t('help.section.withdraw.name')],
  ['invite', t('help.section.invite.name')],
  ['account_privacy', t('help.section.account_privacy.name')],
] as const satisfies readonly (readonly [Topic, string])[];

function SupportCard({ onOpen }: { onOpen: () => void }): ReactElement {
  return (
    <Card as="section" className="flex flex-wrap items-center justify-between gap-couli-3">
      <p className="flex flex-col">
        <span className="text-couli-footnote leading-couli-footnote font-couli-semibold">
          {helpTexts.supportTitle}
        </span>
        <span className="text-couli-caption leading-couli-caption text-couli-text-secondary">
          {helpTexts.supportDescription}
        </span>
      </p>
      <Button variant="secondary" onClick={onOpen}>
        <ChatIcon className="size-5 flex-none" />
        {helpTexts.contactSupport}
      </Button>
    </Card>
  );
}

function ListSkeleton(): ReactElement {
  return (
    <Card className="flex flex-col gap-couli-4">
      <Skeleton width="80%" height="1.0625rem" />
      <Skeleton width="65%" height="1.0625rem" />
      <Skeleton width="75%" height="1.0625rem" />
    </Card>
  );
}

/**
 * Help home: the `help` articles in server order as a question list (title + chevron), a
 * "load more" that appends the next page with the server cursor only when tapped, and the support
 * card. Loading, empty (support stays) and error states; a retry resends the failed request once.
 */
export function HelpHome({
  api,
  openSupport,
  children,
  inGuide,
  filter,
  orderHelp,
}: {
  orderHelp?: ComponentProps<typeof OrderHelp>;
  filter?: { topic: Topic; setTopic: (topic: Topic) => void };
  children: ReactNode;
  inGuide: boolean;
  api: H5ApiClient;
  openSupport: (() => void) | null;
}): ReactElement {
  const navigate = useNavigate();
  const topic = filter?.topic ?? '';
  const list = useInfiniteQuery({
    queryKey: ['articles', 'help', topic],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      api.request('GET', '/v1/articles', {
        params: {
          query: {
            category: 'help',
            limit: PAGE_LIMIT,
            ...(topic ? { help_section: topic } : {}),
            ...(pageParam === null ? {} : { cursor: pageParam }),
          },
        },
      }),
    getNextPageParam: (last, _pages, lastCursor) =>
      last.next_cursor === null || last.next_cursor === '' || last.next_cursor === lastCursor
        ? undefined
        : last.next_cursor,
    staleTime: STALE_MS,
  });
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = list;

  const items = useMemo(() => {
    // Server order across pages; an article repeated on a later page keeps its first place.
    const seen = new Set<string>();
    const result = [];
    for (const page of list.data?.pages ?? []) {
      for (const item of page.items) {
        if (seen.has(item.article_id)) continue;
        seen.add(item.article_id);
        result.push(item);
      }
    }
    return result;
  }, [list.data]);

  const loadMore = (): void => {
    // In flight: a second tap neither cancels nor repeats the request.
    if (isFetchingNextPage) return;
    fetchNextPage({ cancelRefetch: false }).catch(() => undefined);
  };

  let content: ReactElement;
  if (list.data === undefined && list.isError && !list.isFetching) {
    content = (
      <CenteredState>
        <ErrorState
          icon={<AlertIcon />}
          title={helpTexts.loadFailedTitle}
          description={loadFailureDescription(list.error)}
          action={{ label: helpTexts.retry, onClick: () => void list.refetch() }}
        />
      </CenteredState>
    );
  } else if (list.data === undefined) {
    content = <ListSkeleton />;
  } else if (items.length === 0) {
    content = (
      <Card padding="none" className="py-couli-8">
        <EmptyState
          icon={<DocumentIcon />}
          title={helpTexts.emptyTitle}
          description={helpTexts.emptyDescription}
        />
      </Card>
    );
  } else {
    content = (
      <Card padding="none" className="overflow-hidden py-couli-3">
        <ul className="mx-couli-4 flex flex-col divide-y divide-couli-border-subtle [&>li>button]:px-0 [&>li>button]:py-couli-2">
          {items.map((item) => (
            <li key={item.article_id}>
              <ListRow
                title={
                  <span className="block text-couli-footnote leading-couli-footnote break-words">
                    {item.title}
                  </span>
                }
                trailing={<ChevronIcon className="size-4" />}
                onClick={() => {
                  void navigate(
                    {
                      search: `?${new URLSearchParams({ article_id: item.article_id })}`,
                    },
                    { state: inGuide ? 'guide-article' : 'help-article' },
                  );
                }}
              />
            </li>
          ))}
        </ul>
        {hasNextPage ? (
          <div className="flex flex-col items-center border-t border-couli-border-subtle px-couli-4 py-couli-1">
            {isFetchNextPageError && !isFetchingNextPage ? (
              <p
                role="alert"
                className="pt-couli-2 text-couli-caption leading-couli-caption text-couli-text-secondary"
              >
                {helpTexts.moreFailed}
              </p>
            ) : null}
            <Button variant="text" fullWidth disabled={isFetchingNextPage} onClick={loadMore}>
              {helpTexts.loadMore}
            </Button>
          </div>
        ) : null}
      </Card>
    );
  }

  return (
    <Page>
      {children}
      <section aria-busy={list.isPending} className="flex flex-col gap-couli-2">
        <h2
          hidden={list.isPending}
          className={
            filter !== undefined
              ? 'sr-only'
              : 'px-couli-1 text-couli-body leading-couli-body font-couli-semibold'
          }
        >
          {helpTexts.faq}
        </h2>
        {filter !== undefined ? (
          <CategoryFilters label={helpTexts.filters}>
            <Chip selected={!topic} onSelectedChange={() => filter.setTopic('')}>
              {helpTexts.all}
            </Chip>
            {sections.map(([key, name]) => (
              <Chip
                key={key}
                selected={topic === key}
                onSelectedChange={() => filter.setTopic(key)}
              >
                {name}
              </Chip>
            ))}
          </CategoryFilters>
        ) : null}
        {content}
      </section>
      {orderHelp === undefined ? null : <OrderHelp {...orderHelp} />}
      {openSupport === null ? null : <SupportCard onOpen={openSupport} />}
    </Page>
  );
}
