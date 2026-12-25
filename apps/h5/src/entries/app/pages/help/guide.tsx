import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, type ReactElement, type ReactNode } from 'react';
import { Button, Card, ListRow } from '../../../../components/base/index.ts';
import { FOCUS_RING } from '../../../../components/base/styles.ts';
import { BRAND_MARK } from '../../../../components/retry/index.ts';
import { ChevronIcon } from '../../../../components/icons/index.tsx';
import { guideTexts as copy, lessons, platformLessons } from '../../../../texts/guide.ts';
import type { HelpBridge, Page } from './parts.tsx';
import type { Practice, PracticeButton } from './practice.tsx';
import { useNavigate } from './router.ts';

export interface Progress {
  read: readonly number[];
  resume: number | null;
}

export interface GuideProps {
  PracticeButton: typeof PracticeButton;
  Page: typeof Page;
  backGuide: string;
  backHome: string;
  bridge: HelpBridge;
  view: string;
  progress: Progress;
  setProgress: (next: Progress) => void;
  directory: (children: ReactElement) => ReactElement;
}

type Chapter = (typeof lessons)[number] | (typeof platformLessons)[number];

function field(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object') return undefined;
  return (value as Record<string, unknown>)[key];
}

/** No platform-specific exercise until native has enabled both search and purchase. */
function usePracticePlatforms(bridge: HelpBridge): readonly (typeof platformLessons)[number][] {
  const config = bridge.isInApp() ? bridge.has('app.getConfig') : null;
  const { data, isError } = useQuery({
    queryKey: ['help', 'practice-platforms'],
    enabled: config !== null,
    queryFn: async () => {
      if (config === null) return [];
      const { values } = await bridge.call(config, { keys: ['features'] });
      const features = values['features'];
      return platformLessons.filter(
        ({ platform }) =>
          field(field(features, 'search_status'), platform) === 'on' &&
          field(field(features, 'platform_status'), platform) === 'on',
      );
    },
    retry: false,
  });
  return config === null || isError ? [] : (data ?? []);
}

function Question({ chapter }: { chapter: Chapter }): ReactElement {
  return (
    <details className="group">
      <summary
        className={
          'flex min-h-couli-interaction-target-minimum list-none items-center justify-between gap-couli-2 text-couli-footnote leading-couli-footnote font-couli-semibold [&::-webkit-details-marker]:hidden ' +
          FOCUS_RING
        }
      >
        {chapter.question}
        <ChevronIcon className="size-5 flex-none rotate-90 text-couli-text-secondary group-open:rotate-270" />
      </summary>
      <p className="pt-couli-1 pb-couli-2 text-couli-footnote leading-couli-footnote text-couli-text-secondary">
        {chapter.answer}
      </p>
    </details>
  );
}

/** No router, bridge, credentials or remote content required. */
export function ManualGuide(): ReactElement {
  return (
    <>
      {lessons.map((chapter, index) => (
        <Card key={chapter.title}>
          <details>
            <summary
              className={
                'min-h-couli-interaction-target-minimum py-couli-2 text-couli-body leading-couli-body font-couli-semibold ' +
                FOCUS_RING
              }
            >
              {copy.number(index + 1)} {chapter.title}
            </summary>
            <ol className="flex list-decimal flex-col gap-couli-3 py-couli-2 ps-couli-5 text-couli-footnote leading-couli-footnote">
              {chapter.steps.map(([title, text]) => (
                <li key={title}>
                  <strong>{title}</strong>
                  <p>{text}</p>
                </li>
              ))}
            </ol>
            <Question chapter={chapter} />
          </details>
        </Card>
      ))}
    </>
  );
}

function ChapterView({
  PracticeButton,
  Page,
  chapter,
  headingId,
  label,
  bridge,
  practice,
  children,
}: {
  PracticeButton: GuideProps['PracticeButton'];
  Page: GuideProps['Page'];
  chapter: Chapter;
  headingId: string;
  label: string;
  bridge: HelpBridge;
  practice: Practice;
  children: ReactNode;
}): ReactElement {
  return (
    <Page>
      <Card as="article" className="flex flex-col gap-couli-4">
        <header className="flex flex-col gap-couli-1">
          <p className="text-couli-footnote leading-couli-footnote font-couli-semibold text-couli-brand-emphasis">
            {label}
          </p>
          <h1
            id={headingId}
            tabIndex={-1}
            className="text-couli-title leading-couli-title font-couli-semibold"
          >
            {chapter.title}
          </h1>
        </header>
        <ol className="flex flex-col gap-couli-4">
          {chapter.steps.map(([name, text], index) => (
            <li key={name} className="flex gap-couli-3">
              <span
                aria-hidden="true"
                className={`inline-flex size-6 flex-none items-center justify-center rounded-couli-pill text-couli-footnote font-couli-semibold ${BRAND_MARK}`}
              >
                {index + 1}
              </span>
              <div>
                <h2 className="text-couli-body leading-couli-body font-couli-semibold">{name}</h2>
                <p className="pt-couli-1 text-couli-footnote leading-couli-footnote text-couli-text-secondary">
                  {text}
                </p>
              </div>
            </li>
          ))}
        </ol>
        <div className="border-t border-couli-border-subtle pt-couli-1">
          <Question chapter={chapter} />
        </div>
      </Card>
      <PracticeButton bridge={bridge} practice={practice} />
      {children}
    </Page>
  );
}

function Cover({
  done,
  onContinue,
  label,
}: {
  done: readonly number[];
  onContinue: () => void;
  label: string;
}): ReactElement {
  return (
    <Card as="section" className="flex flex-col gap-couli-3">
      <header className="flex items-center justify-between gap-couli-2">
        <div>
          <h1 className="text-couli-title leading-couli-title font-couli-semibold">
            {done.length === lessons.length ? copy.complete : copy.title}
          </h1>
          <p className="mt-couli-1 text-couli-footnote leading-couli-footnote text-couli-text-secondary">
            {copy.subtitle}
          </p>
        </div>
        <svg
          viewBox="0 0 96 88"
          aria-hidden="true"
          className="w-20 flex-none text-couli-brand-primary"
          fill="none"
        >
          <g transform="rotate(-9 40 43)">
            <path d="M22 29V23a16 16 0 0 1 32 0v6" stroke="currentColor" strokeWidth="5" />
            <path d="M13 25h50l6 47H7Z" fill="currentColor" />
            <path
              d="M23 35a15 15 0 0 0 30 0"
              stroke="var(--color-brand-subtle)"
              strokeWidth="4"
              strokeLinecap="round"
            />
          </g>
          <g transform="rotate(13 69 57)">
            <path d="M47 24h37v52l-6-4-6 4-6-4-6 4-6-4-7 4Z" fill="var(--color-brand-subtle)" />
            <path
              d="M55 35h22M55 43h14"
              stroke="currentColor"
              strokeWidth="3"
              strokeLinecap="round"
            />
            <circle cx="76" cy="63" r="14" fill="var(--color-status-success-text)" />
            <path
              d="m69 63 5 5 9-10"
              stroke="var(--color-status-success-background)"
              strokeWidth="3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </g>
        </svg>
      </header>
      <Button fullWidth onClick={onContinue}>
        {label}
        <ChevronIcon className="size-4" />
      </Button>
      <div className="flex items-center gap-couli-3 text-couli-caption leading-couli-caption text-couli-text-secondary">
        {copy.progress(done.length, lessons.length)}
        <div aria-hidden="true" className="flex flex-1 gap-couli-1">
          {lessons.map((item, i) => (
            <span
              key={item.title}
              className={
                done.includes(i)
                  ? 'h-1 flex-1 rounded-couli-pill bg-couli-status-success-text'
                  : 'h-1 flex-1 rounded-couli-pill bg-couli-background-muted'
              }
            />
          ))}
        </div>
      </div>
    </Card>
  );
}

function Rows({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section className="flex flex-col gap-couli-2">
      <h2 className="px-couli-1 text-couli-body leading-couli-body font-couli-semibold">{title}</h2>
      <Card padding="none" className="divide-y divide-couli-border-subtle overflow-hidden">
        {children}
      </Card>
    </section>
  );
}

export default function Guide({
  PracticeButton,
  Page,
  backGuide,
  backHome,
  bridge,
  view,
  progress,
  setProgress,
  directory,
}: GuideProps): ReactElement {
  const navigate = useNavigate();
  const platforms = usePracticePlatforms(bridge);
  const { read, resume } = progress;
  const id = useId();
  const previous = useRef(view);
  useEffect(() => {
    const from = previous.current;
    previous.current = view;
    if (from === view) return;
    if (view === 'guide')
      document
        .getElementById(id + from)
        ?.closest('button')
        ?.focus();
    else document.getElementById(id)?.focus();
  }, [id, view]);
  const back = (): void => void navigate(-1);
  const returnToGuide = (
    <Button variant="text" fullWidth onClick={back}>
      {backGuide}
    </Button>
  );
  function openLesson(index: number, completed = read): void {
    setProgress({ read: completed, resume: index });
    void navigate({ search: '' }, { state: 'lesson:' + index, replace: view !== 'guide' });
  }

  const index = lessons.findIndex((_, i) => view === 'lesson:' + i);
  const chapter = lessons[index];
  if (chapter !== undefined) {
    const completed = read.includes(index) ? read : [...read, index];
    const finish =
      index === lessons.length - 1 ||
      (!read.includes(index) && completed.length === lessons.length);
    function advance(): void {
      if (finish) {
        setProgress({ read: completed, resume: null });
        back();
      } else openLesson(index + 1, completed);
    }
    return (
      <ChapterView
        PracticeButton={PracticeButton}
        Page={Page}
        key={view}
        headingId={id}
        chapter={chapter}
        label={copy.number(index + 1)}
        bridge={bridge}
        practice={index === 4 ? 'ledger' : index === 3 ? 'orders' : { q: copy.query }}
      >
        {finish && read.includes(index) ? null : (
          <Button fullWidth onClick={advance}>
            {finish ? copy.finish : read.includes(index) ? copy.next : copy.mark}
          </Button>
        )}
        {returnToGuide}
      </ChapterView>
    );
  }

  const platform = platforms.find((item) => view === 'lesson:' + item.platform);
  if (platform !== undefined) {
    return (
      <ChapterView
        PracticeButton={PracticeButton}
        Page={Page}
        key={view}
        headingId={id}
        chapter={platform}
        label={platform.name}
        bridge={bridge}
        practice={{ q: platform.query, platform: platform.platform }}
      >
        {returnToGuide}
      </ChapterView>
    );
  }

  const unread = lessons.findIndex((_, i) => !read.includes(i));
  const next = resume !== null && !read.includes(resume) ? resume : unread;
  const label =
    next < 0
      ? copy.review
      : resume === null && read.length === 0
        ? copy.begin
        : copy.resume(next + 1);
  return directory(
    <>
      <Cover done={read} label={label} onContinue={() => openLesson(Math.max(0, next))} />
      <Rows title={copy.chapters}>
        {lessons.map((item, i) => {
          const done = read.includes(i);
          const status = done ? copy.read : resume === i ? copy.recent : '';
          return (
            <ListRow
              key={item.title}
              title={<span id={id + 'lesson:' + i}>{item.title}</span>}
              subtitle={item.summary}
              aria-label={[copy.number(i + 1), item.title, status]
                .filter(Boolean)
                .join(copy.separator)}
              leading={
                <span
                  className={
                    done
                      ? 'font-couli-semibold text-couli-status-success-text'
                      : 'font-couli-semibold text-couli-brand-emphasis'
                  }
                >
                  {done ? copy.read : String(i + 1).padStart(2, '0')}
                </span>
              }
              trailing={
                <>
                  {!done && resume === i && (
                    <span className="text-couli-caption leading-couli-caption">
                      {copy.recentMark}
                    </span>
                  )}
                  <ChevronIcon />
                </>
              }
              onClick={() => openLesson(i)}
            />
          );
        })}
      </Rows>
      {platforms.length > 0 ? (
        <Rows title={copy.practice}>
          {platforms.map((item) => (
            <ListRow
              key={item.platform}
              title={<span id={id + 'lesson:' + item.platform}>{item.name}</span>}
              subtitle={item.title}
              trailing={<ChevronIcon />}
              onClick={() => void navigate({ search: '' }, { state: 'lesson:' + item.platform })}
            />
          ))}
        </Rows>
      ) : null}
      <Rows title={copy.questions}>
        {lessons.map((item) => (
          <div key={item.title} className="px-couli-4 py-couli-1">
            <Question chapter={item} />
          </div>
        ))}
      </Rows>
      <Button variant="text" onClick={back}>
        {backHome}
      </Button>
    </>,
  );
}
