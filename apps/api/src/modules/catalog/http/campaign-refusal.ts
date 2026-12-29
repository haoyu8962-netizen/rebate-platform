// B1-38: the envelope of a CampaignError on the catalog routes; anything else is rethrown (50001).
import { HttpException } from '@nestjs/common';
import { fieldsErrorEnvelope } from '../../platform/index.ts';
import { CampaignError } from '../campaigns/errors.ts';

/** Statuses of contracts/error-codes.yaml and fallback texts; clients show their dictionary. */
function answerOf(code: CampaignError['code']): { readonly status: number; readonly msg: string } {
  if (code === 20902) return { status: 409, msg: '状态已变化，请刷新后重试' };
  if (code === 30701) return { status: 404, msg: '内容不存在或已下线' };
  // campaign_unavailable, the only other code (20001 is answered before).
  return { status: 422, msg: '暂时不能设置提醒' };
}

export function campaignRefusal(error: unknown, traceId: string): unknown {
  if (!(error instanceof CampaignError)) return error;
  if (error.code === 20001) {
    const refused = fieldsErrorEnvelope(error.data.fields ?? [], traceId);
    return new HttpException(refused.body, refused.statusCode);
  }
  const { status, msg } = answerOf(error.code);
  return new HttpException(
    {
      code: error.code,
      msg,
      ...(error.code === 30701 ? {} : { data: { ...error.data } }),
      trace_id: traceId,
    },
    status,
  );
}
