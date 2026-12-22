import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import {
  ANOMALY,
  ANOMALY_TRADE_NO,
  BASE_URL,
  ORDER,
  OUT_TRADE_NO,
  TRACE_ID,
  VERIFY,
  VIEW_REFUND_GRANTS,
  VIEW_RESOLVE_GRANTS,
  anomalyRefundPath,
  createServer,
  failure,
  refundPath,
  resolvePath,
  type RequestLog,
  type Server,
} from '../admin-pay-orders-write/fixtures.ts';
import {
  fillRefund,
  freshText,
  mount,
  openAnomalies,
  openAnomalyRefund,
  openDetail,
  openRefund,
  permitWrites,
  reopenAnomalyRefund,
  settled,
  snapshotText,
  startResolve,
  submitRefund,
  verify,
} from '../admin-pay-orders-write/helpers.ts';

export const WAIT = { timeout: 6_000 };
export const UNCONFIRMED =
  /未(?:能|得到|获得)?确认|尚未确定|无法(?:确认|确定)|不能(?:确认|确定)|(?:结果|是否受理)(?:仍)?未知|结果(?:尚)?不(?:明|确定|清楚)|待确认/;
export const FAILED = /(?:退款(?:提交)?|提交(?:退款)?|(?:立即)?查询)(?:结果)?(?:已)?失败/;
export const CHECK_RECORDS =
  /(?:核对|核实|查看|检查|查询|查阅|确认)[^。；]{0,20}退款(?:记录|单)|退款(?:记录|单)[^。；]{0,20}(?:核对|核实|查看|检查|查询|确认)/;
const REPEAT_RISK =
  /可能(?:会)?重复(?:退款|提交|退回)|重复退款(?:的)?风险|可能(?:已|已经)(?:受理|退款|提交|生效|退回)/;
const CHECK = /核对|核实|查证|确认后|确认清楚|检查/;

export function warnsOfRepeat(text: string): boolean {
  return REPEAT_RISK.test(text) && CHECK.test(text);
}

type Answer = (accepted: Response) => Response | Promise<Response>;

export const serverError = () => failure(50001, undefined, '服务端错误');
export const emptyError = () => new Response(null, { status: 500 });
export const gatewayError = () =>
  new Response('<html><body>Bad Gateway</body></html>', {
    status: 502,
    headers: { 'Content-Type': 'text/html' },
  });
export const dependencyTimeout = () =>
  Response.json({ code: 50401, msg: '依赖超时', trace_id: TRACE_ID }, { status: 504 });
export const wrongEnvelope = () => Response.json({ result: 'ok' });
export const unexpectedStatus = async (accepted: Response) =>
  Response.json(await accepted.json(), { status: 201 });

export const commonUnknown = [
  { name: '50001', answer: serverError },
  { name: 'HTTP 500 空体', answer: emptyError },
  { name: 'HTTP 502 HTML', answer: gatewayError },
] satisfies readonly { name: string; answer: Answer }[];

/**
 * 让假服务端受理操作后再给页面答复。内层转发的日志只属于夹具，
 * 页面请求数由 pagePosts 统计，受理状态由用例在页面请求结束后检查。
 */
export function acceptThenReply(server: Server, path: string, answer: Answer) {
  const forwarded: RequestLog[] = [];
  let accepted: Response | undefined;
  server.once('POST', path, async (request) => {
    const result = server.fetch(BASE_URL + path, {
      method: 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
    });
    const forwardedRequest = server.log.at(-1);
    if (forwardedRequest !== undefined) forwarded.push(forwardedRequest);
    accepted = await result;
    return answer(accepted);
  });
  return {
    pagePosts: () =>
      server.requests('POST', path).filter((request) => !forwarded.includes(request)),
    assertAccepted: () => expect(accepted?.status, '假服务端已受理这次操作').toBe(200),
  };
}

export type RefundKind = 'order' | 'anomaly';

export function refundCase(kind: RefundKind) {
  const server = createServer(undefined, { permissions: VIEW_REFUND_GRANTS });
  const path = kind === 'order' ? refundPath(ORDER.paid) : anomalyRefundPath(ANOMALY.open);
  permitWrites(server, ['POST', path]);
  return {
    server,
    path,
    reads: () =>
      kind === 'order' ? server.detailReads(ORDER.paid).length : server.anomalyReads().length,
    async open() {
      if (kind === 'order') {
        await openDetail(server, ORDER.paid, OUT_TRADE_NO.paid);
        return openRefund();
      }
      await mount(server);
      return openAnomalyRefund(await openAnomalies(ANOMALY_TRADE_NO.open));
    },
    reopen: () => (kind === 'order' ? openRefund() : reopenAnomalyRefund(ANOMALY_TRADE_NO.open)),
    fill: (modal: HTMLElement) =>
      fillRefund(modal, {
        amount: kind === 'order' ? '5.00' : '2.00',
        reason: kind === 'order' ? 'USER_REQUEST' : 'ANOMALY_RECEIPT',
      }),
  };
}

/** 等一次操作的答复完成，返回该操作后新出现的提示。 */
export async function submitAndRead(
  server: Server,
  modal: HTMLElement,
  pagePosts: () => RequestLog[],
  count: number,
): Promise<string> {
  const before = snapshotText();
  await submitRefund(modal);
  await waitFor(() => expect(pagePosts().length).toBeGreaterThanOrEqual(count), WAIT);
  await settled(server);
  await waitFor(() => expect(freshText(before)).not.toBe(''), WAIT);
  return freshText(before);
}

export function resolveCase() {
  const server = createServer(undefined, { permissions: VIEW_RESOLVE_GRANTS });
  const path = resolvePath(ORDER.manual);
  permitWrites(server, ['POST', VERIFY], ['POST', path]);
  return {
    server,
    path,
    reads: () => server.detailReads(ORDER.manual).length,
    open: () => openDetail(server, ORDER.manual, OUT_TRADE_NO.manual),
  };
}

export async function resolveAndRead(
  server: Server,
  pagePosts: () => RequestLog[],
): Promise<string> {
  const modal = await startResolve();
  const before = snapshotText();
  await verify(modal);
  await waitFor(() => expect(pagePosts().length).toBeGreaterThanOrEqual(1), WAIT);
  await settled(server);
  await waitFor(() => expect(freshText(before)).not.toBe(''), WAIT);
  return freshText(before);
}
