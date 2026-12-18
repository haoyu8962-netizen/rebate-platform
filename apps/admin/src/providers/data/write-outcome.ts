// 写请求失败后「结果未知」的判定（F1-08co）：网络中断或超时、回复读不成统一应答外壳、外壳 code=0 但
// HTTP 不是 200、带外壳且 HTTP ≥ 500、以及不是 AdminApiError 的异常，都算这次写可能已经生效；带业务码且
// HTTP < 500 是服务端的明确拒绝，不算。发出前就被拒（kind=request，非意外异常）没有发出，也不算。
// 写入口先用自己的业务码分支接住明确拒绝，剩下的再用本函数决定提示「结果未知」并重读，还是提示失败。
import { AdminApiError, LOCAL_MESSAGES } from './index.ts';

export function writeOutcomeUnknown(cause: unknown): boolean {
  if (!(cause instanceof AdminApiError)) return true;
  switch (cause.kind) {
    case 'network':
    case 'parse':
    case 'http':
      return true;
    case 'api':
      return cause.httpStatus >= 500;
    case 'request':
      // Refused before sending; only an unexpected throw (wrapped by the data provider) may have
      // happened after the request left.
      return cause.msg === LOCAL_MESSAGES.unexpected;
  }
}
