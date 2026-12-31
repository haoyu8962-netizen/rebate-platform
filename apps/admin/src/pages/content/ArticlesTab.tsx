// 文章列表（契约 adminListArticles）：一篇一行，按最新版本显示；条件与页码写进地址，从编辑页返回时
// 还原。协议分类的文章只能查看，正文在【协议】页签发布。
import { Button, Card, Flex, Select, Table, Typography, theme, type TableColumnsType } from 'antd';
import { useEffect, useId, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { FilterCard, FilterField } from '../../components/filter-card/index.ts';
import { FirstLoad, Forbidden, ListEmpty, ListFailed } from '../../components/list-state/index.ts';
import { StatusTag } from '../../components/status-tag/index.ts';
import {
  ROW_ACTION,
  TABLE_CARD_STYLES,
  actionsColumn,
  edgePadded,
  tablePreset,
  timeColumn,
} from '../../components/table-preset/index.ts';
import { FROM_LIST, useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import { delayedLoading, useLoadingClock } from '../../motion.ts';
import { contentTexts } from '../../texts/content.ts';
import type { ArticleList, ArticleRow } from './article.ts';
import {
  ARTICLES_URL,
  ARTICLE_STATUSES,
  CATEGORIES,
  PAGE_SIZE,
  VERSION_STATE,
  beijingTime,
  categoryName,
  codeOf,
  helpSectionName,
  versionState,
  type ArticleCategory,
  type ArticleStatus,
} from './model.ts';
import { articlePath } from './route.ts';
import { useContentApi, useRead } from './useContentApi.ts';

const t = contentTexts.articles;
const ADDRESS = { keys: ['category', 'status', 'page'] } as const;

interface Conditions {
  readonly category: ArticleCategory | undefined;
  readonly status: ArticleStatus | undefined;
}
interface Query extends Conditions {
  readonly page: number;
}
const NO_CONDITIONS: Conditions = { category: undefined, status: undefined };

function queryOf(values: Readonly<Record<string, string>>): Query {
  const page = Number(values['page']);
  return {
    category: CATEGORIES.find((one) => one === values['category']),
    status: ARTICLE_STATUSES.find((one) => one === values['status']),
    page: Number.isSafeInteger(page) && page >= 1 ? page : 1,
  };
}

export function ArticlesTab(): ReactElement {
  const api = useContentApi();
  const navigate = useNavigate();
  const { token } = theme.useToken();
  const loadingClock = useLoadingClock();
  const address = useListAddress(ADDRESS);
  const [query, setQuery] = useState<Query>(() => queryOf(address.initial));
  const [draft, setDraft] = useState<Conditions>(query);
  const [attempt, setAttempt] = useState(0);
  const ids = { category: useId(), status: useId() };

  const list = useRead<ArticleList>(JSON.stringify([query, attempt]), () =>
    api.get(ARTICLES_URL, {
      page: query.page,
      page_size: PAGE_SIZE,
      ...(query.category === undefined ? {} : { category: query.category }),
      ...(query.status === undefined ? {} : { status: query.status }),
    }),
  );
  useEffect(() => {
    address.write({
      category: query.category,
      status: query.status,
      page: query.page === 1 ? undefined : String(query.page),
    });
  }, [address, query]);
  useRestoreScroll(list.data !== undefined);

  // The page asked for is past the end: go to the last one.
  const total = list.data?.total ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (!list.loading && list.data?.items.length === 0 && query.page > lastPage)
    setQuery({ ...query, page: lastPage });

  const apply = (conditions: Conditions): void => {
    setDraft(conditions);
    setQuery({ ...conditions, page: 1 });
    setAttempt((value) => value + 1);
  };
  const filtered = query.category !== undefined || query.status !== undefined;

  const columns: TableColumnsType<ArticleRow> = [
    { key: 'title', title: t.columns.title, dataIndex: 'title' },
    {
      key: 'category',
      title: t.columns.category,
      width: 88,
      render: (_, row) => categoryName(row.category),
    },
    {
      key: 'section',
      title: t.columns.section,
      width: 128,
      render: (_, row) => (
        <Flex vertical>
          <span>
            {row.help_section === undefined ? contentTexts.dash : helpSectionName(row.help_section)}
          </span>
          {row.faq_rank === undefined ? null : (
            <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
              {t.rank(row.faq_rank)}
            </Typography.Text>
          )}
        </Flex>
      ),
    },
    {
      key: 'latest',
      title: t.columns.latest,
      width: 112,
      render: (_, row) => (
        <Flex vertical align="start" gap={4}>
          <StatusTag
            value={versionState(
              { version: row.latest_version, status: row.latest_status },
              row.current_version,
            )}
            mapping={VERSION_STATE}
          />
          <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
            {contentTexts.versionName(row.latest_version)}
          </Typography.Text>
        </Flex>
      ),
    },
    {
      key: 'online',
      title: t.columns.online,
      width: 164,
      render: (_, row) =>
        row.current_version === null ? (
          t.offline
        ) : (
          <Flex vertical>
            <span>{contentTexts.versionName(row.current_version)}</span>
            {row.published_at === null ? null : (
              <Typography.Text type="secondary" style={{ fontSize: token.fontSizeSM }}>
                {beijingTime(row.published_at)}
              </Typography.Text>
            )}
          </Flex>
        ),
    },
    {
      key: 'updated',
      title: t.columns.updated,
      ...timeColumn<ArticleRow>(),
      render: (_, row) => beijingTime(row.updated_at),
    },
    {
      key: 'actions',
      title: t.columns.actions,
      ...actionsColumn<ArticleRow>(1, (row) => {
        const action = row.category === 'agreement' ? t.view : t.edit;
        return (
          <Button
            {...ROW_ACTION}
            autoInsertSpace={false}
            aria-label={t.actionOf(action, row.title)}
            onClick={() => void navigate(articlePath(row.article_id), { state: FROM_LIST })}
          >
            {action}
          </Button>
        );
      }),
    },
  ];

  let body: ReactElement;
  if (list.failure !== undefined)
    body = (
      <Card>
        {codeOf(list.failure.cause) === 10403 ? (
          <Forbidden name={t.object} />
        ) : (
          <ListFailed name={t.object} onRetry={() => setAttempt((value) => value + 1)} />
        )}
      </Card>
    );
  else if (list.data === undefined)
    body = (
      <Card>
        <FirstLoad rows={8} />
      </Card>
    );
  else
    body = (
      <Card styles={TABLE_CARD_STYLES}>
        <Table<ArticleRow>
          {...tablePreset({
            total,
            pagination: {
              current: query.page,
              pageSize: PAGE_SIZE,
              onChange: (page) => setQuery({ ...query, page }),
            },
          })}
          rowKey="article_id"
          columns={edgePadded<ArticleRow>(columns)}
          dataSource={list.data.items}
          loading={delayedLoading(list.loading, loadingClock)}
          locale={{
            emptyText: (
              <ListEmpty name={t.object} filtered={filtered} onReset={() => apply(NO_CONDITIONS)} />
            ),
          }}
        />
      </Card>
    );

  return (
    <Flex vertical gap={16}>
      <FilterCard
        dirty={draft.category !== query.category || draft.status !== query.status}
        loading={list.loading && list.data !== undefined}
        onSubmit={() => apply(draft)}
        onReset={() => apply(NO_CONDITIONS)}
      >
        <FilterField label={t.filters.category} htmlFor={ids.category}>
          <Select<ArticleCategory>
            id={ids.category}
            allowClear
            placeholder={t.filters.all}
            value={draft.category ?? null}
            options={CATEGORIES.map((value) => ({ value, label: categoryName(value) }))}
            onChange={(value: ArticleCategory | undefined) =>
              setDraft({ ...draft, category: value })
            }
          />
        </FilterField>
        <FilterField label={t.filters.status} htmlFor={ids.status}>
          <Select<ArticleStatus>
            id={ids.status}
            allowClear
            placeholder={t.filters.all}
            value={draft.status ?? null}
            options={ARTICLE_STATUSES.map((value) => ({
              value,
              label: VERSION_STATE[value].label,
            }))}
            onChange={(value: ArticleStatus | undefined) => setDraft({ ...draft, status: value })}
          />
        </FilterField>
      </FilterCard>
      {body}
    </Flex>
  );
}
