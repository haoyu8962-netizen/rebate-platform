import { call, has, on } from '@couli/bridge-sdk';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useSearchParams } from 'react-router';
import { ErrorState } from '../../../../components/base/index.ts';
import { AlertIcon } from '../../../../components/icons/index.tsx';
import { useApi } from '../../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { t } from '../../../../shared/texts.ts';
import { customTexts } from '../../../../texts/custom.ts';
import { loadFailureDescription } from '../load-failure.ts';
import { CenteredState, isArticleNotFound, Page } from '../notices/common.tsx';
import { Banner } from './banner.tsx';
import {
  activeSections,
  decodePage,
  nextBoundary,
  type CustomPageData,
  type CustomSection,
  type ProductSection,
} from './decode.ts';
import { loadFirstCards } from './items.ts';
import {
  disclaimerText,
  footerKeys,
  mapProductCard,
  type ProductCard,
  type ProductCardView,
} from './product-card.ts';
import { ProductGrid, ProductGridFailure, ProductGridSkeleton } from './product-grid.tsx';
import { useNavOpen } from './use-nav-open.ts';

/** `slug` of the CustomPage route (contracts/routes.json). */
const SLUG = /^[a-z0-9_-]{1,57}$/;
/** Longest delay setTimeout takes; a later boundary is reached in several steps. */
const MAX_DELAY_MS = 2 ** 31 - 1;

/** The device clock (epoch milliseconds), injected by index.ts; the page reads no other one. */
type Now = () => number;

/** Read once per page entry; only a tap on retry asks again. */
const ONCE = {
  networkMode: 'always',
  retry: false,
  staleTime: Infinity,
  gcTime: 0,
  refetchOnReconnect: false,
  refetchOnWindowFocus: false,
} as const;

/**
 * Campaign page (F1-18b, route CustomPage, `/custom?slug=<slug>`): a small renderer of the
 * page configuration custom:<slug> with two section types, banner and a product grid on a pool.
 */
export function CustomPage({ now }: { now: Now }): ReactElement {
  const api = useApi();
  // Before any router hook: outside the App there is no API client and nothing is requested.
  if (api === null) return <Message text={customTexts.openInApp} />;
  return <CustomRoute api={api} now={now} />;
}

function Message({ text }: { text: string }): ReactElement {
  return (
    <Page>
      <CenteredState>
        <p className="text-couli-body leading-couli-body text-couli-text-secondary">{text}</p>
      </CenteredState>
    </Page>
  );
}

function CustomRoute({ api, now }: { api: H5ApiClient; now: Now }): ReactElement {
  const [params] = useSearchParams();
  const slug = params.get('slug') ?? '';
  if (!SLUG.test(slug)) return <Message text={customTexts.ended} />;
  return <CustomContent key={slug} api={api} pageKey={`custom:${slug}`} now={now} />;
}

async function loadPage(api: H5ApiClient, pageKey: string): Promise<CustomPageData> {
  const getEnv = has('app.getEnv');
  if (getEnv === null) throw new Error('app.getEnv is not supported');
  const [page, env] = await Promise.all([
    api.request('GET', '/v1/pages/{page_key}', { params: { path: { page_key: pageKey } } }),
    call(getEnv, {}),
  ]);
  return decodePage(page, env);
}

/**
 * Platforms whose features.platform_status is not_launched. Any failure reads as none: rebates
 * then show as usual (native already falls back to its last good and bundled configuration).
 */
async function loadNotLaunched(): Promise<string[]> {
  const getConfig = has('app.getConfig');
  if (getConfig === null) return [];
  try {
    const { values } = await call(getConfig, { keys: ['features'] });
    const features = values['features'] as { platform_status?: unknown } | null | undefined;
    return Object.entries(features?.platform_status ?? {}).flatMap(([platform, status]) =>
      status === 'not_launched' ? [platform] : [],
    );
  } catch {
    return [];
  }
}

function reportErrors({ version, errors }: CustomPageData): void {
  const track = has('track.event');
  if (track === null) return;
  for (const error of errors) {
    call(track, {
      name: 'sdui_card_error',
      props: {
        type: error.type,
        ...(error.version === null ? {} : { version: error.version }),
        page_version: version,
        reason: error.reason,
        schema_version: error.version === null ? 'unknown' : String(error.version),
        // H5 has no build number to report yet.
        h5_release: 'unknown',
      },
    }).catch(() => undefined);
  }
}

function CustomContent({
  api,
  pageKey,
  now,
}: {
  api: H5ApiClient;
  pageKey: string;
  now: Now;
}): ReactElement {
  const page = useQuery({
    ...ONCE,
    queryKey: ['custom-page', pageKey],
    queryFn: () => loadPage(api, pageKey),
  });
  const { data } = page;
  const reported = useRef<CustomPageData | null>(null);
  useEffect(() => {
    if (data === undefined || reported.current === data) return;
    reported.current = data;
    reportErrors(data);
  }, [data]);

  if (data !== undefined) return <Sections api={api} pageKey={pageKey} data={data} now={now} />;
  if (page.isError && !page.isFetching) {
    if (isArticleNotFound(page.error)) return <Message text={customTexts.ended} />;
    return (
      <Page>
        <CenteredState>
          <ErrorState
            icon={<AlertIcon />}
            title={t('state.load_failed.title')}
            description={loadFailureDescription(page.error)}
            action={{ label: t('state.retry'), onClick: () => void page.refetch() }}
          />
        </CenteredState>
      </Page>
    );
  }
  return (
    <Page>
      <ProductGridSkeleton columns={2} />
    </Page>
  );
}

/** Sections shown now, read again exactly when a section or an item starts or ends. */
function useActiveSections(sections: readonly CustomSection[], now: Now): CustomSection[] {
  const [time, setTime] = useState(now);
  useEffect(() => {
    const next = nextBoundary(sections, time);
    if (next === null) return;
    const delay = Math.min(Math.max(next - now(), 0), MAX_DELAY_MS);
    const timer = setTimeout(() => setTime(now()), delay);
    return () => clearTimeout(timer);
  }, [sections, time, now]);
  // Timers may stand still in the background: read the clock again when the App is back.
  useEffect(() => on('app.resume', () => setTime(now())), [now]);
  return activeSections(sections, time);
}

/** Loads one product grid; shown until the page has its cards, so a failure stays in this block. */
function GridLoader({
  api,
  pageKey,
  section,
  onLoaded,
}: {
  api: H5ApiClient;
  pageKey: string;
  section: ProductSection;
  onLoaded: (id: string, cards: ProductCard[]) => void;
}): ReactElement {
  const { id, columns } = section;
  const list = useQuery({
    ...ONCE,
    queryKey: ['custom-page', pageKey, 'items', id],
    queryFn: () =>
      loadFirstCards((cursor) =>
        api.request('GET', '/v1/pages/{page_key}/sections/{section_id}/items', {
          params: {
            path: { page_key: pageKey, section_id: id },
            query: cursor === null ? {} : { cursor },
          },
        }),
      ),
  });
  const { data } = list;
  useEffect(() => {
    if (data !== undefined) onLoaded(id, data);
  }, [data, id, onLoaded]);
  return list.isError && !list.isFetching ? (
    <ProductGridFailure error={list.error} onRetry={() => void list.refetch()} />
  ) : (
    <ProductGridSkeleton columns={columns} />
  );
}

function Sections({
  api,
  pageKey,
  data,
  now,
}: {
  api: H5ApiClient;
  pageKey: string;
  data: CustomPageData;
  now: Now;
}): ReactElement {
  const sections = useActiveSections(data.sections, now);
  const { open, failed } = useNavOpen();
  const notLaunched = useQuery({
    ...ONCE,
    queryKey: ['custom-page', 'not-launched'],
    queryFn: loadNotLaunched,
  }).data;
  /** Cards of every grid loaded so far, by section id. */
  const [lists, setLists] = useState<ReadonlyMap<string, ProductCard[]>>(new Map());
  const onLoaded = useCallback((id: string, cards: ProductCard[]) => {
    setLists((current) => new Map(current).set(id, cards));
  }, []);

  // Only a loaded, empty list hides a grid: one still loading or failed keeps the page open.
  const shown = sections.filter((section) => lists.get(section.id)?.length !== 0);
  if (shown.length === 0) return <Message text={customTexts.ended} />;

  const allViews: ProductCardView[] = [];
  const blocks = shown.map((section) => {
    if (section.type === 'banner') return <Banner key={section.id} section={section} open={open} />;
    const cards = lists.get(section.id);
    if (cards === undefined) {
      return (
        <GridLoader
          key={section.id}
          api={api}
          pageKey={pageKey}
          section={section}
          onLoaded={onLoaded}
        />
      );
    }
    // Until the platform status is known no card is drawn, so no rebate shows and disappears again.
    if (notLaunched === undefined) {
      return <ProductGridSkeleton key={section.id} columns={section.columns} />;
    }
    const views = cards.flatMap(
      (card) => mapProductCard(card, notLaunched.includes(card.platform)) ?? [],
    );
    allViews.push(...views);
    return <ProductGrid key={section.id} section={section} views={views} open={open} />;
  });
  const footer = footerKeys(allViews);

  return (
    <Page>
      {blocks}
      {footer.length === 0 ? null : (
        <div className="text-couli-caption leading-couli-caption text-couli-text-secondary">
          {footer.map((key) => (
            <p key={key}>{disclaimerText(key)}</p>
          ))}
        </div>
      )}
      {/* Stays in view at the bottom, however far the page is scrolled. */}
      {failed ? (
        <p
          role="alert"
          className="sticky bottom-couli-6 rounded-couli-button bg-couli-background-muted px-couli-3 py-couli-2 text-center text-couli-footnote leading-couli-footnote"
        >
          {customTexts.openFailed}
        </p>
      ) : null}
    </Page>
  );
}
