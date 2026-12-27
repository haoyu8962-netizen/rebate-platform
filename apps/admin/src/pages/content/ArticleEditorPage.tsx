// 新建文章（/content/articles/new）与一篇文章（/content/articles/<id>）：最新版本作底稿编辑，保存就是
// 新增一版草稿；发布最新草稿（立即或定时）、整篇下线。协议分类只读。
// 写操作都带打开时读到的 row_version。收到 20902，或没有明确结果时，绝不自动重发：重新读这篇文章，
// 判断这次写是已经生效、没有查到，还是别人先改了；读不到就锁住内容，由操作员点【重新核对】。
// 新建没有请求号，靠前端生成的 article_id 防重复：同一页里再次提交一直用同一个 id。
import {
  Alert,
  Button,
  Card,
  Checkbox,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Radio,
  Result,
  Select,
  Table,
  Tag,
  Tooltip,
  Typography,
  message,
  type TableColumnsType,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { DayField } from '../../components/date-range/index.ts';
import { DRAWER, drawerWidth } from '../../components/dialog/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import { useHoldPage, useLeaveGuard } from '../../components/unsaved/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { componentsTexts } from '../../texts/components.ts';
import { contentTexts } from '../../texts/content.ts';
import {
  EDITABLE_CATEGORIES,
  changedCount,
  checkDraft,
  contentOf,
  openDraft,
  publishedVersions,
  refusedFields,
  resultOf,
  versionOf,
  type Article,
  type ArticleDraft,
  type ArticleVersion,
  type ArticleWrite,
  type DraftErrors,
  type DraftField,
  type EditableCategory,
} from './article.ts';
import { OfflineDialog, PublishDialog } from './ArticleDialogs.tsx';
import { EMPTY_DOC, parseBody } from './body.ts';
import { BodyEditor } from './BodyEditor.tsx';
import { BodyView } from './BodyView.tsx';
import {
  ARTICLES_URL,
  HELP_SECTIONS,
  VERSION_STATE,
  articleUrl,
  beijingTime,
  canReadAgreements,
  canReadArticles,
  categoryName,
  codeOf,
  fieldsOf,
  helpSectionName,
  instantOf,
  refusalText,
  uuidV7,
  versionState,
  type HelpSection,
} from './model.ts';
import { AGREEMENTS_PATH, ARTICLES_PATH, articlePath } from './route.ts';
import {
  ActionBar,
  OutcomeNotice,
  errorIdOf,
  errorProps,
  invalidProps,
  useFocusField,
  type Notice,
  type Phase,
} from './Shared.tsx';
import { useContentApi, useRead } from './useContentApi.ts';

const t = contentTexts.article;

export interface ArticleEditorPageProps {
  readonly access: AccessControl;
  /** undefined: a new article. */
  readonly articleId?: string | undefined;
  /** The console's injected clock. */
  readonly clock?: MarkerClock | undefined;
}

export function ArticleEditorPage({
  access,
  articleId,
  clock = CONSOLE_CLOCK,
}: ArticleEditorPageProps): ReactElement {
  if (!canReadArticles(access))
    return (
      <Flex vertical gap={16}>
        <PageHeader title={articleId === undefined ? t.newTitle : t.viewTitle} />
        <Card>
          <Forbidden name={contentTexts.articles.object} />
        </Card>
      </Flex>
    );
  return articleId === undefined ? (
    <Editor key="new" article={undefined} clock={clock} />
  ) : (
    <ExistingArticle
      key={articleId}
      articleId={articleId}
      agreements={canReadAgreements(access)}
      clock={clock}
    />
  );
}

/** Handed over by 【创建草稿】, for the short notice on the article's own page. */
const CREATED = 'contentArticleCreated';
const justCreated = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && CREATED in state;

function ExistingArticle({
  articleId,
  agreements,
  clock,
}: {
  readonly articleId: string;
  readonly agreements: boolean;
  readonly clock: MarkerClock;
}): ReactElement {
  const api = useContentApi();
  const back = useBackToList(ARTICLES_PATH);
  const [attempt, setAttempt] = useState(0);
  const read = useRead<Article>(String(attempt), () => api.get(articleUrl(articleId)));
  if (read.data !== undefined)
    return read.data.category === 'agreement' ? (
      <AgreementArticle article={read.data} agreements={agreements} />
    ) : (
      <Editor article={read.data} clock={clock} />
    );
  const code = codeOf(read.failure?.cause);
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.editTitle} back={{ label: t.back, onClick: back }} />
      <Card>
        {read.failure === undefined ? (
          <FirstLoad rows={8} />
        ) : code === 30701 ? (
          <Result status="404" title={t.missing} subTitle={t.missingDescription} />
        ) : code === 10403 ? (
          <Forbidden name={contentTexts.articles.object} />
        ) : (
          <ListFailed
            name={contentTexts.articles.object}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        )}
      </Card>
    </Flex>
  );
}

/** An agreement's article: read here, published on the 协议 tab. */
function AgreementArticle({
  article,
  agreements,
}: {
  readonly article: Article;
  readonly agreements: boolean;
}): ReactElement {
  const back = useBackToList(ARTICLES_PATH);
  const navigate = useNavigate();
  const newest = article.versions[0];
  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.viewTitle}
        back={{ label: t.back, onClick: back }}
        note={t.agreementOnly}
        extra={
          agreements ? (
            <Button onClick={() => void navigate(AGREEMENTS_PATH)}>{t.openAgreements}</Button>
          ) : null
        }
      />
      {newest === undefined ? null : (
        <Card title={newest.title}>
          <BodyView body={newest.body} />
        </Card>
      )}
      <Versions article={article} />
    </Flex>
  );
}

function Editor({
  article: initial,
  clock,
}: {
  readonly article: Article | undefined;
  readonly clock: MarkerClock;
}): ReactElement {
  const api = useContentApi();
  const navigate = useNavigate();
  const location = useLocation();
  const goBack = useBackToList(ARTICLES_PATH);
  const guard = useLeaveGuard();
  const focusField = useFocusField();
  const [toast, toastHolder] = message.useMessage();

  const [article, setArticle] = useState(initial);
  const [opened, setOpened] = useState(() => openDraft(initial));
  const [draft, setDraft] = useState(opened.draft);
  /** What the draft is compared with: the version opened, or the draft last saved. */
  const [base, setBase] = useState(opened.draft);
  /** A new key opens the editor afresh on `draft.body`. */
  const [round, setRound] = useState(0);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [notice, setNotice] = useState<Notice>();
  const [phase, setPhase] = useState<Phase>('edit');
  const [pending, setPending] = useState<ArticleWrite>();
  const [dialog, setDialog] = useState<'publish' | 'offline'>();
  const [viewing, setViewing] = useState<number>();
  const [newId] = useState(() => uuidV7(clock.now(), crypto.getRandomValues(new Uint8Array(10))));
  const alive = useRef(true);
  // Guards the write itself: a second click before the next render sends nothing.
  const sending = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const state: unknown = location.state;
  const created = initial !== undefined && justCreated(state);
  useEffect(() => {
    if (!created) return;
    void toast.success({ key: 'created', content: t.done.created });
    // Said once: a reload of this address must not say it again.
    const rest = Object.fromEntries(
      Object.entries(state as object).filter(([key]) => key !== CREATED),
    );
    void navigate(articlePath(initial.article_id), { replace: true, state: rest });
  }, [created, initial, state, toast, navigate]);

  const ids: Readonly<Record<DraftField, string>> = {
    category: useId(),
    title: useId(),
    body: useId(),
    section: useId(),
    rank: useId(),
    closable: useId(),
    end: useId(),
  };
  const bodyHintId = useId();

  const newest = article?.versions[0];
  const changes = changedCount(draft, base);
  const dirty = changes > 0;
  const locked = phase !== 'edit';
  useHoldPage(dirty || locked);

  const set = (patch: Partial<ArticleDraft>): void => {
    setDraft((previous) => ({ ...previous, ...patch }));
    setErrors((previous) => {
      const kept = { ...previous };
      for (const field of Object.keys(patch) as DraftField[]) delete kept[field];
      // Whether the end is required depends on `closable`.
      if ('closable' in patch) delete kept.end;
      return kept;
    });
  };

  /** Shows the article as it is now; the form opens it afresh unless something typed would go. */
  const adopt = (found: Article, keepInput: boolean): void => {
    setArticle(found);
    if (keepInput) return;
    const next = openDraft(found);
    setOpened(next);
    setDraft(next.draft);
    setBase(next.draft);
    setErrors({});
    setRound((value) => value + 1);
  };

  const settle = (write: ArticleWrite, found: Article): void => {
    setPhase('edit');
    setPending(undefined);
    setNotice(undefined);
    setErrors({});
    setDialog(undefined);
    switch (write.kind) {
      case 'create': {
        void navigate(articlePath(found.article_id), {
          replace: true,
          state: { ...(typeof state === 'object' ? state : {}), [CREATED]: true },
        });
        return;
      }
      case 'save': {
        setArticle(found);
        setBase(draft);
        setOpened({ draft, unreadable: false });
        const latest = found.versions[0]?.version ?? write.version;
        if (latest > write.version)
          setNotice({
            type: 'warning',
            text: contentTexts.outcome.savedThenChanged(write.version, latest),
            action: viewLatest(latest),
          });
        else void toast.success(t.done.saved(write.version));
        return;
      }
      case 'publish': {
        adopt(found, dirty);
        const { version } = write.request;
        const at = versionOf(found, version)?.published_at ?? '';
        void toast.success(
          version > (found.current_version ?? 0)
            ? t.done.scheduled(version, beijingTime(at))
            : t.done.published(version),
        );
        return;
      }
      case 'offline':
        adopt(found, dirty);
        void toast.success(t.done.offline);
    }
  };

  const viewLatest = (version: number): ReactElement => (
    <Button size="small" onClick={() => setViewing(version)}>
      {contentTexts.outcome.viewLatest}
    </Button>
  );

  /** Somebody else's write came first: nothing typed here is lost, and nothing was sent again. */
  const overtaken = (write: ArticleWrite, found: Article): void => {
    setDialog(undefined);
    if (write.kind === 'create') {
      setNotice({
        type: 'warning',
        text: contentTexts.outcome.createdDifferent,
        action: (
          <Button
            size="small"
            onClick={() =>
              guard(() => void navigate(articlePath(found.article_id), { replace: true }))
            }
          >
            {contentTexts.outcome.openCreated}
          </Button>
        ),
      });
      return;
    }
    const keepInput = write.kind === 'save' || dirty;
    adopt(found, keepInput);
    const latest = found.versions[0]?.version ?? 0;
    const text = contentTexts.outcome.changed[write.kind];
    setNotice({
      type: 'error',
      text: typeof text === 'string' ? text : text(latest),
      action: (
        <Flex gap={8}>
          {viewLatest(latest)}
          {keepInput ? (
            <Popconfirm
              title={componentsTexts.discard.title}
              okText={componentsTexts.discard.ok}
              cancelText={componentsTexts.discard.keep}
              okButtonProps={{ danger: true }}
              onConfirm={() => {
                adopt(found, false);
                setNotice(undefined);
              }}
            >
              <Button size="small">{contentTexts.outcome.loadLatest}</Button>
            </Popconfirm>
          ) : null}
        </Flex>
      ),
    });
  };

  /** Reads back what became of `write`. `refused`: the server said 20902 to it. */
  const check = async (write: ArticleWrite, refused: boolean): Promise<void> => {
    setPhase('checking');
    setPending(write);
    setNotice(undefined);
    let found: Article | undefined;
    try {
      found = await api.get<Article>(articleUrl(article?.article_id ?? newId));
    } catch (cause) {
      if (!alive.current) return;
      if (write.kind !== 'create' || codeOf(cause) !== 30701) {
        setPhase('unchecked');
        return;
      }
    }
    if (!alive.current) return;
    const result = found === undefined ? 'none' : resultOf(write, found);
    if (found !== undefined && result === 'done') {
      settle(write, found);
      return;
    }
    setPhase('edit');
    setPending(undefined);
    if (found !== undefined && (result === 'changed' || refused)) overtaken(write, found);
    else setNotice({ type: 'warning', text: contentTexts.outcome.notFound[write.kind] });
  };

  const refuse = (write: ArticleWrite, cause: unknown): void => {
    setPhase('edit');
    if (codeOf(cause) !== 20001) {
      setNotice({ type: 'error', text: refusalText(cause) });
      return;
    }
    const { errors: next, words, named } = refusedFields(fieldsOf(cause));
    const lines = Object.values(next);
    if (write.kind === 'publish' || write.kind === 'offline') {
      // The dialog has no form of the article: it says everything itself.
      const own = named.includes('published_at')
        ? contentTexts.publish.atPast
        : named.includes('version') || named.includes('article_id')
          ? contentTexts.errors.stale
          : undefined;
      const all = [...(own === undefined ? [] : [own]), ...lines, ...(words ? [words] : [])];
      setNotice({
        type: 'error',
        text: all.length === 0 ? contentTexts.errors.invalid : contentTexts.errors.join(all),
      });
      return;
    }
    setErrors(next);
    setNotice({ type: 'error', text: words ?? contentTexts.errors.invalid });
    focusField(firstOf(next));
  };

  const firstOf = (found: DraftErrors): string | undefined => {
    const field = (Object.keys(ids) as DraftField[]).find((one) => found[one] !== undefined);
    return field === undefined ? undefined : ids[field];
  };

  const send = async (write: ArticleWrite): Promise<void> => {
    if (sending.current) return;
    sending.current = true;
    setPhase('sending');
    setNotice(undefined);
    const id = article?.article_id ?? newId;
    try {
      const found =
        write.kind === 'create'
          ? await api.send<Article>('post', ARTICLES_URL, write.request)
          : write.kind === 'save'
            ? await api.send<Article>('put', articleUrl(id, 'draft'), write.request)
            : await api.send<Article>('post', articleUrl(id, write.kind), write.request);
      if (alive.current) settle(write, found);
    } catch (cause) {
      if (!alive.current) return;
      const conflict = codeOf(cause) === 20902;
      if (conflict || writeOutcomeUnknown(cause)) await check(write, conflict);
      else refuse(write, cause);
    } finally {
      sending.current = false;
    }
  };

  const save = (): void => {
    const found = checkDraft(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) {
      setNotice({ type: 'error', text: contentTexts.errors.check });
      focusField(firstOf(found));
      return;
    }
    const content = contentOf(draft);
    void send(
      article === undefined || newest === undefined
        ? {
            kind: 'create',
            request: { article_id: newId, category: draft.category, ...content },
          }
        : {
            kind: 'save',
            version: newest.version + 1,
            request: { ...content, expected_row_version: article.row_version },
          },
    );
  };

  const outcome = (
    <OutcomeNotice
      phase={phase}
      notice={notice}
      onCheck={() => {
        if (pending !== undefined) void check(pending, false);
      }}
    />
  );
  const closeDialog = (): void => {
    setDialog(undefined);
    // An answer still missing stays on the page; a plain refusal belonged to the dialog.
    if (phase === 'edit') setNotice(undefined);
  };
  const openDialog = (next: 'publish' | 'offline'): void => {
    setNotice(undefined);
    setDialog(next);
  };
  const isDraft = newest?.status === 'draft';
  const publishBlocked = dirty ? t.publishNeedsSave : isDraft ? undefined : t.publishNeedsDraft;
  const offlineBlocked =
    article !== undefined && publishedVersions(article).length === 0 ? t.offlineNothing : undefined;
  const endMs = draft.end === '' ? undefined : instantOf(draft.end);
  const [openedAt] = useState(() => clock.now());
  const back = (): void => guard(goBack);

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader
        title={article === undefined ? t.newTitle : t.editTitle}
        back={{ label: t.back, onClick: back }}
        tags={
          article === undefined || newest === undefined ? null : (
            <Flex gap={8} wrap align="center">
              <StatusTag
                value={versionState(newest, article.current_version)}
                mapping={VERSION_STATE}
              />
              <Typography.Text type="secondary">
                {article.current_version === null ? t.notOnline : t.online(article.current_version)}
              </Typography.Text>
            </Flex>
          )
        }
        extra={
          article === undefined ? null : (
            <>
              <Tooltip title={offlineBlocked}>
                <Button
                  danger
                  disabled={locked || offlineBlocked !== undefined}
                  onClick={() => openDialog('offline')}
                >
                  {t.offline}
                </Button>
              </Tooltip>
              <Tooltip title={publishBlocked}>
                <Button
                  type={publishBlocked === undefined ? 'primary' : 'default'}
                  autoInsertSpace={false}
                  disabled={locked || publishBlocked !== undefined}
                  onClick={() => openDialog('publish')}
                >
                  {t.publish}
                </Button>
              </Tooltip>
            </>
          )
        }
      />
      {opened.unreadable ? <Alert type="error" showIcon message={t.unreadable} /> : null}
      <Form component={false} layout="vertical" disabled={locked}>
        <Card title={t.basics}>
          <Form.Item
            label={<span id={ids.category}>{t.fields.category}</span>}
            {...(article === undefined ? { extra: t.fields.categoryHint } : {})}
          >
            {article === undefined ? (
              <Radio.Group
                aria-labelledby={ids.category}
                value={draft.category}
                options={EDITABLE_CATEGORIES.map((value) => ({
                  value,
                  label: categoryName(value),
                }))}
                onChange={(event) => set({ category: event.target.value as EditableCategory })}
              />
            ) : (
              <Typography.Text>{categoryName(draft.category)}</Typography.Text>
            )}
          </Form.Item>
          <Form.Item
            label={t.fields.title}
            htmlFor={ids.title}
            required
            style={{ maxWidth: 640 }}
            {...errorProps(ids.title, errors.title)}
          >
            <Input
              id={ids.title}
              value={draft.title}
              showCount
              count={{ max: 100, strategy: rawCodePointLength }}
              {...invalidProps(ids.title, errors.title)}
              onChange={(event) => set({ title: event.target.value })}
            />
          </Form.Item>
          {draft.category === 'help' ? (
            <Flex gap={24} wrap>
              <Form.Item
                label={t.fields.section}
                htmlFor={ids.section}
                style={{ width: 320 }}
                {...errorProps(ids.section, errors.section)}
              >
                <Select<HelpSection>
                  id={ids.section}
                  allowClear
                  placeholder={t.fields.sectionPlaceholder}
                  value={draft.section ?? null}
                  options={HELP_SECTIONS.map((value) => ({
                    value,
                    label: helpSectionName(value),
                  }))}
                  onChange={(value: HelpSection | undefined) => set({ section: value })}
                />
              </Form.Item>
              <Form.Item
                label={t.fields.rank}
                htmlFor={ids.rank}
                extra={t.fields.rankHint}
                {...errorProps(ids.rank, errors.rank)}
              >
                <InputNumber<number>
                  id={ids.rank}
                  value={draft.rank ?? null}
                  style={{ width: 160 }}
                  {...invalidProps(ids.rank, errors.rank)}
                  onChange={(value) => set({ rank: value ?? undefined })}
                />
              </Form.Item>
            </Flex>
          ) : null}
          {draft.category === 'notice' ? (
            <>
              <Form.Item>
                <Checkbox
                  id={ids.closable}
                  checked={draft.closable}
                  onChange={(event) => set({ closable: event.target.checked })}
                >
                  {t.fields.closable}
                </Checkbox>
              </Form.Item>
              <Form.Item
                label={draft.closable ? t.fields.endOptional : t.fields.end}
                htmlFor={ids.end}
                required={!draft.closable}
                extra={
                  endMs !== undefined && endMs <= openedAt ? (
                    <Typography.Text type="warning">{t.fields.endPast}</Typography.Text>
                  ) : (
                    t.fields.endHint
                  )
                }
                {...errorProps(ids.end, errors.end)}
              >
                <div style={{ width: 240 }}>
                  <DayField
                    id={ids.end}
                    value={draft.end}
                    showTime
                    disabled={locked}
                    describedBy={errors.end === undefined ? undefined : errorIdOf(ids.end)}
                    onChange={(end) => set({ end })}
                  />
                </div>
              </Form.Item>
            </>
          ) : null}
        </Card>
        <Card title={t.body}>
          <Form.Item
            style={{ marginBottom: 0 }}
            extra={<span id={bodyHintId}>{t.fields.bodyHint}</span>}
            {...errorProps(ids.body, errors.body)}
          >
            <BodyEditor
              key={round}
              id={ids.body}
              label={t.body}
              initial={parseBody(draft.body) ?? EMPTY_DOC}
              disabled={locked}
              invalid={errors.body !== undefined}
              describedBy={errors.body === undefined ? bodyHintId : errorIdOf(ids.body)}
              onChange={(body) => set({ body })}
            />
          </Form.Item>
        </Card>
      </Form>
      {article === undefined ? null : (
        <Versions article={article} viewing={viewing} onView={setViewing} />
      )}
      <ActionBar
        changes={article === undefined ? 0 : changes}
        outcome={dialog === undefined ? outcome : null}
      >
        <Button autoInsertSpace={false} disabled={phase === 'sending'} onClick={back}>
          {t.cancel}
        </Button>
        <Button
          type={article !== undefined && publishBlocked === undefined ? 'default' : 'primary'}
          loading={dialog === undefined && (phase === 'sending' || phase === 'checking')}
          // An unchanged draft has nothing to save; an unchanged published or offline version may
          // be saved as a new draft, the only way to publish it again.
          disabled={locked || (article !== undefined && isDraft && !dirty)}
          onClick={save}
        >
          {article === undefined ? t.createDraft : t.saveDraft}
        </Button>
      </ActionBar>
      {article !== undefined && dialog === 'publish' ? (
        <PublishDialog
          article={article}
          phase={phase}
          outcome={outcome}
          now={clock.now}
          onClose={closeDialog}
          onSubmit={(request) => void send({ kind: 'publish', request })}
        />
      ) : null}
      {article !== undefined && dialog === 'offline' ? (
        <OfflineDialog
          article={article}
          phase={phase}
          outcome={outcome}
          onClose={closeDialog}
          onSubmit={(request) => void send({ kind: 'offline', request })}
        />
      ) : null}
    </Flex>
  );
}

const VERSIONS_PER_PAGE = 10;

/** Every version of the article, newest first; one opens beside the form, which it never changes. */
function Versions({
  article,
  viewing: given,
  onView,
}: {
  readonly article: Article;
  readonly viewing?: number | undefined;
  readonly onView?: (version: number | undefined) => void;
}): ReactElement {
  const [own, setOwn] = useState<number>();
  const viewing = onView === undefined ? own : given;
  const view = onView ?? setOwn;
  const shown = viewing === undefined ? undefined : versionOf(article, viewing);
  const time = (iso: string | null): string =>
    iso === null ? contentTexts.dash : beijingTime(iso);
  const status = (row: ArticleVersion): ReactElement => (
    <Flex gap={4} wrap>
      <StatusTag value={versionState(row, article.current_version)} mapping={VERSION_STATE} />
      {row.version === article.current_version ? (
        <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
          {t.current}
        </Tag>
      ) : null}
    </Flex>
  );
  const columns: TableColumnsType<ArticleVersion> = [
    {
      key: 'version',
      title: t.versionColumns.version,
      width: 104,
      render: (_, row) => contentTexts.versionName(row.version),
    },
    {
      key: 'status',
      title: t.versionColumns.status,
      width: 128,
      render: (_, row) => status(row),
    },
    { key: 'title', title: t.versionColumns.title, dataIndex: 'title' },
    {
      key: 'saved',
      title: t.versionColumns.saved,
      ...timeColumn<ArticleVersion>('full'),
      render: (_, row) => time(row.created_at),
    },
    {
      key: 'published',
      title: t.versionColumns.published,
      ...timeColumn<ArticleVersion>('full'),
      render: (_, row) => time(row.published_at),
    },
    {
      key: 'actions',
      title: t.versionColumns.actions,
      ...actionsColumn<ArticleVersion>(1, (row) => (
        <Button
          {...ROW_ACTION}
          autoInsertSpace={false}
          aria-label={t.viewVersionOf(row.version)}
          onClick={() => view(row.version)}
        >
          {t.viewVersion}
        </Button>
      )),
    },
  ];
  return (
    <Card title={t.versions} styles={TABLE_CARD_STYLES}>
      <Table<ArticleVersion>
        {...tablePreset({
          pagination:
            article.versions.length > VERSIONS_PER_PAGE ? { pageSize: VERSIONS_PER_PAGE } : false,
        })}
        rowKey="version"
        columns={edgePadded<ArticleVersion>(columns)}
        dataSource={article.versions}
      />
      {shown === undefined ? null : (
        <Drawer
          open
          title={contentTexts.version.title(categoryName(article.category), shown.version)}
          width={drawerWidth(DRAWER.detail)}
          onClose={() => view(undefined)}
        >
          <Flex vertical gap={24}>
            <Descriptions
              size="small"
              column={1}
              colon={false}
              styles={{ label: { width: 112, flex: 'none' } }}
              items={[
                {
                  key: 'title',
                  label: contentTexts.version.name,
                  children: shown.title,
                },
                { key: 'status', label: contentTexts.version.status, children: status(shown) },
                {
                  key: 'saved',
                  label: t.versionColumns.saved,
                  children: time(shown.created_at),
                },
                {
                  key: 'published',
                  label: t.versionColumns.published,
                  children: time(shown.published_at),
                },
                ...(article.category === 'notice'
                  ? [
                      {
                        key: 'end',
                        label: t.fields.end,
                        children: time(shown.notice_end_at),
                      },
                    ]
                  : []),
              ]}
            />
            <Card size="small" title={contentTexts.version.body}>
              <BodyView body={shown.body} />
            </Card>
          </Flex>
        </Drawer>
      )}
    </Card>
  );
}
