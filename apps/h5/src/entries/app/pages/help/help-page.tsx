import { lazy, Suspense, useLayoutEffect, useRef, useState, type ReactElement } from 'react';
import { Card, ListRow, Skeleton } from '../../../../components/base/index.ts';
import { ChevronIcon } from '../../../../components/icons/index.tsx';
import { useApi } from '../../../../shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../shared/api/index.ts';
import { helpActions, helpTexts } from '../../../../texts/help.ts';
import { Component as PagePending } from '../page-pending.tsx';
import type { Topic } from './help-home.tsx';
import type { GuideProps, Progress } from './guide.tsx';
import { lessonProgress } from './lesson-progress.ts';
import { DEFAULT_BRIDGE, Page, useSupport, type HelpBridge } from './parts.tsx';
import { useLocation, useNavigate, useSearchParams } from './router.ts';

// The article reader, question list, and bundled lessons load independently.
const HelpHome = lazy(async () => ({ default: (await import('./help-home.tsx')).HelpHome }));
const HelpArticle = lazy(async () => ({
  default: (await import('./help-article.tsx')).HelpArticle,
}));
// Resolve the action with the course. Its offline directions must be available on first paint.
const Guide = lazy(async () => {
  const [{ default: Lessons }, { PracticeButton }] = await Promise.all([
    import('./guide.tsx'),
    import('./practice.tsx'),
  ]);
  return {
    default: (props: Omit<GuideProps, 'PracticeButton'>) => (
      <Lessons {...props} PracticeButton={PracticeButton} />
    ),
  };
});
const ManualGuide = lazy(async () => ({ default: (await import('./guide.tsx')).ManualGuide }));

export interface HelpPageProps {
  /** Injectable SDK facade; production uses @couli/bridge-sdk. */
  bridge?: HelpBridge;
}

/** Help remains the only public entry. The guide uses in-session history, not new route params. */
export function HelpPage({ bridge = DEFAULT_BRIDGE }: HelpPageProps): ReactElement {
  const api = useApi();
  // A WebView without a configured client may only read the packaged tutorial.
  if (api === null)
    return (
      <Suspense fallback={<PagePending />}>
        <Page>
          <h1 className="text-couli-title leading-couli-title font-couli-semibold">
            {helpActions.guide}
          </h1>
          <p className="text-couli-footnote leading-couli-footnote text-couli-text-secondary">
            {helpActions.manual}
          </p>
          <ManualGuide />
        </Page>
      </Suspense>
    );
  return (
    <Suspense
      fallback={
        <Page>
          <Skeleton width="100%" height="10rem" />
        </Page>
      }
    >
      <HelpContent api={api} bridge={bridge} />
    </Suspense>
  );
}

function HelpContent({ api, bridge }: { api: H5ApiClient; bridge: HelpBridge }): ReactElement {
  const openSupport = useSupport(bridge);
  const [params] = useSearchParams();
  const articleId = params.get('article_id');
  const navigate = useNavigate();
  const { key, state } = useLocation();
  const [issue, setIssue] = useState(0);
  const [topic, setTopic] = useState<Topic>('');
  const [progress, setProgress] = useState<Progress>({ read: lessonProgress.read, resume: null });
  const positions = useRef({ home: 0, directory: 0 });
  const inGuide = typeof state === 'string' && (state === 'guide' || state.startsWith('lesson:'));
  const scrollSlot = state === 'guide' ? 'directory' : inGuide || articleId ? null : 'home';
  useLayoutEffect(() => {
    const scroller = document.scrollingElement as Element | null | undefined;
    if (scroller == null) return;
    const offsets = positions.current;
    scroller.scrollTop = scrollSlot === null ? 0 : offsets[scrollSlot];
    return () => {
      if (scrollSlot !== null) offsets[scrollSlot] = scroller.scrollTop;
    };
  }, [key, scrollSlot]);

  if (articleId !== null && articleId !== '') {
    const back = {
      label: state === 'guide-article' ? helpActions.backGuide : helpTexts.backHome,
      onClick: () => {
        if (state === 'guide-article' || state === 'help-article') void navigate(-1);
        else void navigate({ search: '' }, { replace: true });
      },
    };
    return (
      <HelpArticle
        key={articleId}
        api={api}
        articleId={articleId}
        openSupport={openSupport}
        back={back}
      />
    );
  }
  if (inGuide) {
    return (
      <Guide
        Page={Page}
        backHome={helpTexts.backHome}
        backGuide={helpActions.backGuide}
        bridge={bridge}
        view={state}
        progress={progress}
        setProgress={(next) => {
          lessonProgress.read = next.read;
          setProgress(next);
        }}
        directory={(content) => (
          <HelpHome api={api} inGuide openSupport={openSupport}>
            {content}
          </HelpHome>
        )}
      />
    );
  }
  return (
    <HelpHome
      api={api}
      inGuide={false}
      openSupport={openSupport}
      filter={{ topic, setTopic }}
      orderHelp={{ bridge, selected: issue, onSelect: setIssue }}
    >
      <h1 className="sr-only">{helpTexts.title}</h1>
      <Card
        padding="none"
        className="overflow-hidden shadow-couli-none! [&>button]:bg-couli-brand-subtle [&>button:active]:opacity-70"
      >
        <ListRow
          title={
            <span className="block text-couli-footnote leading-couli-footnote font-couli-semibold text-couli-brand-emphasis">
              {helpActions.guide}
            </span>
          }
          subtitle={
            <span className="mt-couli-1 block text-couli-caption leading-couli-caption text-couli-brand-emphasis">
              {progress.read.length === 0
                ? helpActions.guideIntro
                : helpActions.progress(progress.read.length)}
            </span>
          }
          trailing={<ChevronIcon className="size-4 text-couli-brand-emphasis" />}
          onClick={() => void navigate({ search: '' }, { state: 'guide' })}
        />
      </Card>
    </HelpHome>
  );
}
