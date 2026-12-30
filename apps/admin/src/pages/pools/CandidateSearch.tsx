// Searches one platform's union for products to add (adminSearchPoolCandidates). The answer is paged
// by an opaque cursor and has no total: 【加载更多】 sends `next_cursor` back with the same platform
// and keyword, and products already shown are dropped from the next page. Only the answer to the last
// search counts.
import {
  Alert,
  Button,
  Empty,
  Flex,
  Form,
  Input,
  Popconfirm,
  Select,
  Table,
  Typography,
  type TableColumnsType,
} from 'antd';
import { useEffect, useId, useRef, useState, type ReactElement } from 'react';
import { FirstLoad } from '../../components/list-state/index.ts';
import {
  ROW_ACTION,
  actionsColumn,
  moneyColumn,
  tablePreset,
} from '../../components/table-preset/index.ts';
import { codePointLength } from '../../text-length.ts';
import { poolsTexts } from '../../texts/pools.ts';
import { usePoolsApi } from './api.ts';
import {
  KEYWORD_MAX,
  SEARCH_PLATFORMS,
  mergeCandidates,
  platformName,
  searchFailure,
  type Candidate,
  type PlatformCode,
  type SearchFailure,
} from './model.ts';
import { Price, Product } from './parts.tsx';

const t = poolsTexts.add;
const MIN_WIDTH = 480;

interface Search {
  readonly platform: PlatformCode;
  readonly q: string;
}

interface Results {
  readonly search: Search;
  readonly rows: readonly Candidate[];
  readonly cursor: string | null;
  /** `first`: a new search; `more`: the next page of the rows shown. */
  readonly loading: 'first' | 'more' | undefined;
  readonly failure: SearchFailure | undefined;
  /** The last page held only products already shown. */
  readonly nothingNew: boolean;
}

export interface CandidateSearchProps {
  /** Keys known to be in the pool (the list page shown, and what was added since). */
  readonly inPool: ReadonlySet<string>;
  /** Tags are set and would replace those of a product already in the pool. */
  readonly withTags: boolean;
  /** The row whose add is under way. */
  readonly adding: string | undefined;
  readonly disabled: boolean;
  readonly onAdd: (candidate: Candidate) => void;
}

export function CandidateSearch({
  inPool,
  withTags,
  adding,
  disabled,
  onAdd,
}: CandidateSearchProps): ReactElement {
  const api = usePoolsApi();
  const platformId = useId();
  const keywordId = useId();
  const [platform, setPlatform] = useState<PlatformCode>('taobao');
  const [keyword, setKeyword] = useState('');
  const [keywordError, setKeywordError] = useState<string>();
  const [results, setResults] = useState<Results>();
  const asked = useRef(0);
  useEffect(
    () => () => {
      asked.current += 1;
    },
    [],
  );

  const load = async (search: Search, before: Results | undefined): Promise<void> => {
    asked.current += 1;
    const current = asked.current;
    const cursor = before?.cursor ?? undefined;
    const rows = before?.rows ?? [];
    const base: Results = {
      search,
      rows,
      cursor: before?.cursor ?? null,
      loading: before === undefined ? 'first' : 'more',
      failure: undefined,
      nothingNew: false,
    };
    setResults(base);
    let next: Results;
    try {
      const page = await api.candidates({ ...search, ...(cursor === undefined ? {} : { cursor }) });
      const merged = mergeCandidates(rows, page.items);
      next = {
        ...base,
        loading: undefined,
        rows: merged,
        cursor: page.next_cursor,
        nothingNew: before !== undefined && merged.length === rows.length,
      };
    } catch (cause) {
      const failure = searchFailure(cause, search.platform);
      next = {
        ...base,
        loading: undefined,
        failure,
        ...(failure.expired ? { rows: [], cursor: null } : {}),
      };
    }
    if (current === asked.current) setResults(next);
  };

  const submit = () => {
    const q = keyword.trim();
    if (q === '' || codePointLength(q) > KEYWORD_MAX) {
      setKeywordError(t.keywordInvalid);
      return;
    }
    setKeywordError(undefined);
    void load({ platform, q }, undefined);
  };

  const columns: TableColumnsType<Candidate> = [
    {
      key: 'product',
      title: poolsTexts.items.columns.product,
      render: (_, row) => <Product title={row.title} image={row.image} platform={row.platform} />,
    },
    {
      key: 'price',
      title: poolsTexts.items.columns.price,
      ...moneyColumn<Candidate>(),
      render: (_, row) => <Price finalFen={row.final_price_fen} couponFen={row.coupon_fen} />,
    },
    {
      key: 'actions',
      title: poolsTexts.items.columns.actions,
      ...actionsColumn<Candidate>(2, (row) => {
        const known = inPool.has(row.product_key);
        const button = (
          <Button
            {...ROW_ACTION}
            autoInsertSpace={false}
            aria-label={t.submitOf(row.title)}
            disabled={disabled}
            loading={adding === row.product_key}
            {...(known ? {} : { onClick: () => onAdd(row) })}
          >
            {t.submit}
          </Button>
        );
        if (!known) return button;
        return (
          <Flex vertical align="flex-start">
            <Popconfirm
              title={t.confirmTitle}
              description={withTags ? t.confirmTextTags : t.confirmText}
              okText={t.confirmOk}
              cancelText={poolsTexts.cancel}
              disabled={disabled}
              onConfirm={() => onAdd(row)}
            >
              {button}
            </Popconfirm>
            <Typography.Text type="secondary">{t.already}</Typography.Text>
          </Flex>
        );
      }),
    },
  ];

  const errorId = `${keywordId}-error`;
  const failure = results?.failure;
  return (
    <Flex vertical gap={16}>
      <Form layout="vertical" component="div">
        <Flex gap={12} align="flex-start">
          <Form.Item
            label={t.platform}
            htmlFor={platformId}
            style={{ marginBottom: 0, width: 128, flex: 'none' }}
          >
            <Select<PlatformCode>
              id={platformId}
              virtual={false}
              disabled={disabled}
              value={platform}
              onChange={setPlatform}
              options={SEARCH_PLATFORMS.map((code) => ({ value: code, label: platformName(code) }))}
            />
          </Form.Item>
          <Form.Item
            label={t.keyword}
            htmlFor={keywordId}
            style={{ marginBottom: 0, flex: 1 }}
            {...(keywordError === undefined
              ? {}
              : { validateStatus: 'error', help: <span id={errorId}>{keywordError}</span> })}
          >
            <Input
              id={keywordId}
              allowClear
              disabled={disabled}
              placeholder={t.keywordPlaceholder}
              value={keyword}
              {...(keywordError === undefined
                ? {}
                : { 'aria-invalid': true, 'aria-describedby': errorId })}
              onChange={(event) => {
                setKeyword(event.target.value);
                setKeywordError(undefined);
              }}
              onPressEnter={submit}
            />
          </Form.Item>
          {/* The blank label keeps the button level with the boxes beside it. */}
          <Form.Item label={<span aria-hidden>&nbsp;</span>} style={{ marginBottom: 0 }}>
            <Button
              type="primary"
              autoInsertSpace={false}
              disabled={disabled}
              loading={results?.loading === 'first'}
              onClick={submit}
            >
              {t.search}
            </Button>
          </Form.Item>
        </Flex>
      </Form>
      {results === undefined ? null : results.loading === 'first' ? (
        <FirstLoad />
      ) : results.rows.length === 0 && failure === undefined ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t.noResult} />
      ) : (
        <>
          {results.rows.length === 0 ? null : (
            <Table<Candidate>
              {...tablePreset({ pagination: false, minWidth: MIN_WIDTH })}
              rowKey="product_key"
              columns={columns}
              dataSource={[...results.rows]}
            />
          )}
          {failure === undefined ? null : (
            <Alert
              type="error"
              showIcon
              message={failure.text}
              action={
                failure.retry ? (
                  <Button
                    size="small"
                    autoInsertSpace={false}
                    onClick={() =>
                      void load(results.search, results.rows.length === 0 ? undefined : results)
                    }
                  >
                    {t.retry}
                  </Button>
                ) : null
              }
            />
          )}
          {results.rows.length === 0 ? null : (
            <Flex vertical align="center" gap={8}>
              <Typography.Text type="secondary" role="status">
                {results.nothingNew && results.cursor !== null
                  ? t.nothingNew
                  : t.shown(results.rows.length)}
              </Typography.Text>
              {results.cursor === null ? (
                <Typography.Text type="secondary">{t.noMore}</Typography.Text>
              ) : failure === undefined ? (
                <Button
                  loading={results.loading === 'more'}
                  onClick={() => void load(results.search, results)}
                >
                  {t.more}
                </Button>
              ) : null}
            </Flex>
          )}
        </>
      )}
    </Flex>
  );
}
