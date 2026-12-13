import { useMemo, type ReactElement } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArticleBody } from '../../../../components/article-body/index.ts';
import { Card, EmptyState, ErrorState, Skeleton } from '../../../../components/base/index.ts';
import { AlertIcon, DocumentIcon } from '../../../../components/icons/index.tsx';
import { useApi } from '../../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { mediaOrigins } from '../../../../shared/env.ts';
import { agreementsTexts } from '../../../../texts/agreements.ts';
import { Component as PagePending } from '../page-pending.tsx';
import { beijingDate, CenteredState, isArticleNotFound, Page, TITLE } from '../notices/common.tsx';
import { useSearchParams } from '../notices/router.ts';

/** Public agreement and notice types on the Agreement route (contracts/routes.json). */
const AGREEMENT_TYPES = [
  'agreement',
  'privacy',
  'sdk_list',
  'collect_list',
  'labor_agreement',
] as const;
type AgreementType = (typeof AGREEMENT_TYPES)[number];

/** A missing or unknown type falls back to the user agreement; the raw value never reaches a URL. */
function agreementType(value: string | null): AgreementType {
  return AGREEMENT_TYPES.find((type) => type === value) ?? 'agreement';
}

const CHIP =
  'inline-flex h-5.5 items-center rounded-couli-pill bg-couli-background-muted px-couli-2 text-couli-caption leading-couli-caption whitespace-nowrap text-couli-text-secondary tabular-nums';
/** Agreement text is set smaller than notices: 14 body, 12 between paragraphs (design board). */
const BODY = '[&_p]:text-couli-footnote [&_p]:leading-couli-footnote [&>div]:gap-couli-3';

/** Read published text anonymously. Consent and signing stay in the native app. */
export function AgreementPage(): ReactElement {
  const api = useApi();
  // Outside the App or without build configuration there is no API client: the route keeps the
  // shared "page not open yet" placeholder and sends no request (router hooks are not needed).
  if (api === null) return <PagePending />;
  return <AgreementRoute api={api} />;
}

function AgreementRoute({ api }: { api: H5ApiClient }): ReactElement {
  const [params] = useSearchParams();
  const versions = params.getAll('version');
  const raw = versions[0];
  let version: number | undefined;
  if (raw !== undefined) {
    // Only an omitted version means "current". Never silently open a different revision.
    version = Number(raw);
    if (versions.length !== 1 || !/^\d+$/.test(raw) || version < 1 || version > 2_147_483_647) {
      return (
        <Page>
          <CenteredState>
            <ErrorState
              icon={<AlertIcon />}
              title={agreementsTexts.loadFailedTitle}
              description={agreementsTexts.invalidVersion}
            />
          </CenteredState>
        </Page>
      );
    }
  }
  return <AgreementContent api={api} type={agreementType(params.get('type'))} version={version} />;
}

function AgreementContent({
  api,
  type,
  version,
}: {
  api: H5ApiClient;
  type: AgreementType;
  version: number | undefined;
}): ReactElement {
  const configuredOrigins = useMemo(() => mediaOrigins(), []);
  const query = useQuery({
    queryKey: ['agreements', type, version],
    // A version can be withdrawn. Share an in-flight read, but recheck on every visit.
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const agreement = await api.request('GET', '/v1/agreements/{type}', {
        params: { path: { type }, query: version === undefined ? {} : { version } },
        cache: 'no-store',
        signal,
      });
      signal.throwIfAborted();
      if (agreement.type !== type || (version !== undefined && agreement.version !== version)) {
        throw new Error('Unexpected agreement revision');
      }
      // The public agreement and its underlying article have independent version sequences.
      const article = await api.request('GET', '/v1/articles/{article_id}', {
        params: {
          path: { article_id: agreement.article_id },
          query: { version: agreement.article_version },
        },
        cache: 'no-store',
        signal,
      });
      if (
        article.article_id !== agreement.article_id ||
        article.version !== agreement.article_version
      ) {
        throw new Error('Unexpected agreement article');
      }
      return { agreement, article };
    },
  });

  // React Query can retain the old data during a refresh or after a refresh error.
  if (query.isError && !query.isFetching) {
    return (
      <Page>
        <CenteredState>
          {isArticleNotFound(query.error) ? (
            <EmptyState
              icon={<DocumentIcon />}
              title={agreementsTexts.unpublishedTitle}
              description={agreementsTexts.unpublishedDescription}
            />
          ) : (
            <ErrorState
              icon={<AlertIcon />}
              title={agreementsTexts.loadFailedTitle}
              description={agreementsTexts.loadFailedDescription}
              action={{ label: agreementsTexts.retry, onClick: () => void query.refetch() }}
            />
          )}
        </CenteredState>
      </Page>
    );
  }

  if (query.isFetching || query.data === undefined) {
    return (
      <Page>
        <div className="flex flex-col gap-couli-2 px-couli-1 pt-couli-2">
          <Skeleton width="50%" height="1.75rem" />
          <Skeleton width="40%" height="1.375rem" />
        </div>
        <Card className="flex flex-col gap-couli-2">
          <Skeleton width="100%" height="0.75rem" />
          <Skeleton width="92%" height="0.75rem" />
          <Skeleton width="64%" height="0.75rem" />
        </Card>
      </Page>
    );
  }

  const { agreement, article } = query.data;
  const date = beijingDate(agreement.published_at);
  return (
    <Page>
      <header className="flex flex-col gap-couli-2 px-couli-1 pt-couli-2">
        <h1 className={TITLE}>{article.title}</h1>
        <p className="flex flex-wrap gap-couli-2">
          <span className={CHIP}>{agreementsTexts.version(agreement.version)}</span>
          {date === null ? null : <span className={CHIP}>{agreementsTexts.updatedAt(date)}</span>}
        </p>
      </header>
      <Card className={BODY}>
        <ArticleBody body={article.body} mediaOrigins={configuredOrigins} />
      </Card>
    </Page>
  );
}
