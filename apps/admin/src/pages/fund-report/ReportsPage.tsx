// 报表（菜单 数据 / 报表；01 F-ADM-20，F1-08gb）：资金看板四张卡。已入账未回款、负余额与垫资水位取
// GET /admin/v1/fund-ledger，待打款取 GET /admin/v1/withdrawals 的 total（只有笔数）。进页各读一次，
// 之后只在点【刷新】【重试】时再读；两个请求各自失败、各自重试。没有 fund.view 时不渲染资金区、
// 不发请求。转链与成交漏斗、Agent 看板的入口还没有，只如实说明。
// 目录不叫 reports：.gitignore、eslint 与测试机同步都排除这个名字的目录。
import { ReloadOutlined } from '@ant-design/icons';
import { useDataProvider, type DataProvider } from '@refinedev/core';
import { Button, Card, Col, Flex, Row, Statistic, Tag, Typography, theme } from 'antd';
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import { Link } from 'react-router';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { MoneyText } from '../../components/money-text/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPlaceholder } from '../../components/planned/index.ts';
import { WHOLE_ADDRESS } from '../../layout/list-memory.tsx';
import { useAdminTier } from '../../layout/viewport.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { reportsTexts as t } from '../../texts/reports.ts';
import { PAYOUT_QUEUE_ROUTE } from '../dashboard/model.ts';
import { canReadFundLedger } from '../fund-ledger/FundLedgerPage.tsx';
import { codeOf } from '../fund-ledger/model.ts';
import { LIST_URL, type WithdrawalPage } from '../withdrawals/model.ts';
import {
  FUNDS_URL,
  PENDING_QUERY,
  WATER_VIEW,
  countOf,
  toFundsView,
  type FundLedger,
  type FundsView,
} from './model.ts';

type ReadState<T> =
  | { readonly status: 'loading' | 'failed' | 'forbidden' }
  | { readonly status: 'ready'; readonly data: T };

interface Read<T> {
  readonly state: ReadState<T>;
  /** The answer is still out; a refresh keeps the earlier figures on screen meanwhile. */
  readonly reading: boolean;
  readonly again: () => void;
}

function customOf(provider: DataProvider): NonNullable<DataProvider['custom']> {
  if (provider.custom === undefined) throw new Error('Missing custom data provider');
  return provider.custom;
}

async function readFunds(provider: DataProvider): Promise<FundsView> {
  const response = await customOf(provider)<FundLedger>({ url: FUNDS_URL, method: 'get' });
  return toFundsView(response.data);
}

async function readPending(provider: DataProvider): Promise<string> {
  const response = await customOf(provider)<WithdrawalPage>({
    url: LIST_URL,
    method: 'get',
    query: PENDING_QUERY,
  });
  return countOf(response.data.total);
}

/** One read on entry and one per `again` (`request` must be a stable function). */
function useRead<T>(request: (provider: DataProvider) => Promise<T>): Read<T> {
  const getProvider = useDataProvider();
  const [state, setState] = useState<ReadState<T>>({ status: 'loading' });
  const [reading, setReading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    request(getProvider()).then(
      (data) => {
        if (!current) return;
        setReading(false);
        setState({ status: 'ready', data });
      },
      (cause: unknown) => {
        if (!current) return;
        setReading(false);
        // A failed read never keeps the figures of an earlier answer on screen.
        setState({ status: codeOf(cause) === 10403 ? 'forbidden' : 'failed' });
      },
    );
    return () => {
      current = false;
    };
  }, [getProvider, request, attempt]);

  return {
    state,
    reading,
    again: () => {
      // One read at a time.
      if (reading) return;
      setReading(true);
      if (state.status !== 'ready') setState({ status: 'loading' });
      setAttempt((value) => value + 1);
    },
  };
}

/** One figure card; cards of a row are equally high, with the refresh mark at the bottom. */
function FigureCard(props: {
  readonly title: string;
  readonly mark?: string | undefined;
  readonly children: ReactNode;
}): ReactElement {
  const { token } = theme.useToken();
  return (
    <Card size="small" style={{ height: '100%' }} styles={{ body: { height: '100%' } }}>
      <Flex vertical gap={8} style={{ height: '100%' }}>
        <Typography.Text type="secondary">{props.title}</Typography.Text>
        {props.children}
        {props.mark === undefined ? null : (
          <Typography.Text
            type="secondary"
            style={{ marginBlockStart: 'auto', fontSize: token.fontSizeSM }}
          >
            {props.mark}
          </Typography.Text>
        )}
      </Flex>
    </Card>
  );
}

function Line(props: { readonly label: string; readonly children: ReactNode }): ReactElement {
  return (
    <Flex wrap justify="space-between" gap={8}>
      <Typography.Text type="secondary">{props.label}</Typography.Text>
      {props.children}
    </Flex>
  );
}

function WaterFigures({ water }: { readonly water: FundsView['water'] }): ReactElement {
  const { label, color, note } = WATER_VIEW[water.state];
  return (
    <>
      <div>
        <Tag bordered={false} color={color} style={{ marginInlineEnd: 0 }}>
          {label}
        </Tag>
      </div>
      <Line label={t.available}>
        {water.availableFen === null ? t.unentered : <MoneyText fen={water.availableFen} />}
      </Line>
      <Line label={t.forecast}>
        <MoneyText fen={water.forecastFen} />
      </Line>
      <Line label={t.measuredAt}>{water.measuredAt}</Line>
      {note === undefined ? null : <Typography.Text>{note}</Typography.Text>}
    </>
  );
}

function PendingCard({ read }: { readonly read: Read<string> }): ReactElement {
  const { state } = read;
  let body: ReactElement;
  if (state.status === 'ready') body = <Statistic value={state.data} suffix={t.pendingUnit} />;
  else if (state.status === 'loading') body = <FirstLoad rows={2} />;
  else if (state.status === 'forbidden') body = <Forbidden name={t.pending} />;
  else body = <ListFailed name={t.pending} onRetry={read.again} />;
  return (
    <FigureCard title={t.pending} mark={state.status === 'ready' ? t.live : undefined}>
      {body}
      <Link to={PAYOUT_QUEUE_ROUTE} state={WHOLE_ADDRESS}>
        {t.openQueue}
      </Link>
    </FigureCard>
  );
}

function FundCards(props: {
  readonly funds: Read<FundsView>;
  readonly pending: Read<string>;
}): ReactElement {
  const tier = useAdminTier();
  const span = tier === 'narrow' ? 24 : tier === 'compact' ? 12 : 6;
  const { state, again } = props.funds;
  const pending = (
    <Col span={span}>
      <PendingCard read={props.pending} />
    </Col>
  );

  // The three figures of one answer fail together: one notice, one 【重试】.
  if (state.status === 'failed' || state.status === 'forbidden')
    return (
      <Row gutter={[16, 16]}>
        <Col span={Math.min(24, span * 3)}>
          <Card style={{ height: '100%' }}>
            {state.status === 'failed' ? (
              <ListFailed name={t.funds} onRetry={again} />
            ) : (
              <Forbidden name={t.funds} />
            )}
          </Card>
        </Col>
        {pending}
      </Row>
    );

  const view = state.status === 'ready' ? state.data : undefined;
  const mark = view === undefined ? undefined : t.asOf(view.asOf);
  const loading = <FirstLoad rows={2} />;
  return (
    <Row gutter={[16, 16]}>
      <Col span={span}>
        <FigureCard title={t.receivable} mark={mark}>
          {view === undefined ? (
            loading
          ) : (
            <>
              <Statistic formatter={() => <MoneyText fen={view.receivableFen} />} />
              {view.receivables.map((item) => (
                <Line key={item.label} label={item.label}>
                  <MoneyText fen={item.fen} />
                </Line>
              ))}
            </>
          )}
        </FigureCard>
      </Col>
      <Col span={span}>
        <FigureCard title={t.negative} mark={mark}>
          {view === undefined ? (
            loading
          ) : (
            <>
              <Statistic formatter={() => <MoneyText fen={view.negativeFen} />} />
              <Typography.Text>{t.negativeUsers(view.negativeUsers)}</Typography.Text>
            </>
          )}
        </FigureCard>
      </Col>
      {pending}
      <Col span={span}>
        <FigureCard title={t.water} mark={mark}>
          {view === undefined ? loading : <WaterFigures water={view.water} />}
        </FigureCard>
      </Col>
    </Row>
  );
}

function FundsReport(): ReactElement {
  const funds = useRead(readFunds);
  const pending = useRead(readPending);
  // 【刷新】 reads both again, so it waits until neither answer is out.
  const reading = funds.reading || pending.reading;
  return (
    <>
      <PageHeader
        title={t.title}
        extra={
          // Not antd loading: its icon would rename the button while it spins.
          <Button
            icon={<ReloadOutlined aria-hidden="true" spin={reading} />}
            aria-busy={reading}
            onClick={() => {
              if (reading) return;
              funds.again();
              pending.again();
            }}
          >
            {t.refresh}
          </Button>
        }
      />
      <Typography.Title level={5} style={{ margin: 0 }}>
        {t.funds}
      </Typography.Title>
      <FundCards funds={funds} pending={pending} />
    </>
  );
}

export interface ReportsPageProps {
  readonly access: AccessControl;
}

export function ReportsPage({ access }: ReportsPageProps): ReactElement {
  return (
    <Flex vertical gap={16}>
      {canReadFundLedger(access) ? <FundsReport /> : <PageHeader title={t.title} />}
      <PlannedPlaceholder description={t.notYet} />
    </Flex>
  );
}
