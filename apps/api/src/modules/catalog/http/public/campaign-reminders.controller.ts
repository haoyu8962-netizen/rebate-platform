// B1-38: the caller's campaign reminders (listCampaignReminders, setCampaignReminder,
// removeCampaignReminder; x-auth login). The subject is the verified token only. Set and remove are
// idempotent by themselves (one row per user and campaign), so they take no Idempotency-Key.
// Without a database the routes fail closed (50001 by the global filter).
// Nest metadata is applied below without decorator syntax (same as FavoritesController).
import { Controller, Delete, Get, HttpException, Inject, Param, Put, Req } from '@nestjs/common';
import { RouteSchema } from '@nestjs/platform-fastify';
import type { Schema } from '@couli/contracts-ts';
import { contractRouteSchema, tokenPrincipal } from '../../../platform/index.ts';
import { CampaignError, type CampaignErrorData } from '../../campaigns/errors.ts';
import type { CampaignReminders } from '../../campaigns/reminders.ts';

/** Nest injection token: CampaignReminders, or null in a process without a database. */
export const CAMPAIGN_REMINDERS = Symbol('CATALOG_CAMPAIGN_REMINDERS');

interface RemindersRequest {
  /** Trace id set by `genReqId`. */
  readonly id: string;
}

/** BR-TEXT-14 fallback texts; clients show error.30149.<reason> / error.30701. */
const REASON_MSG: Readonly<Record<NonNullable<CampaignErrorData['reason']>, string>> = {
  remind_disabled: '暂时不能设置提醒',
  reminder_limit: '提醒已满，请先取消一些',
  already_started: '活动已经开始，不用提醒了',
};
const NOT_FOUND_MSG = '内容不存在或已下线';

/** The envelope of a refusal; any other failure goes to the global filter as it is. */
function refusal(error: unknown, traceId: string): unknown {
  if (!(error instanceof CampaignError)) return error;
  if (error.code === 30701) {
    return new HttpException({ code: 30701, msg: NOT_FOUND_MSG, trace_id: traceId }, 404);
  }
  const { reason } = error.data;
  if (error.code !== 30149 || reason === undefined) return error;
  return new HttpException(
    { code: 30149, msg: REASON_MSG[reason], data: { reason }, trace_id: traceId },
    422,
  );
}

export class CampaignRemindersController {
  readonly #reminders: CampaignReminders | null;

  constructor(reminders: CampaignReminders | null) {
    this.#reminders = reminders;
  }

  #session(request: RemindersRequest): {
    appId: string;
    userId: string;
    reminders: CampaignReminders;
  } {
    const principal = tokenPrincipal(request);
    const reminders = this.#reminders;
    if (reminders === null || principal === undefined) {
      throw new Error('catalog: campaign reminders need the database and a verified token');
    }
    return { appId: principal.app_id, userId: principal.uid, reminders };
  }

  async list(request: RemindersRequest): Promise<Schema<'CampaignReminderListResponse'>> {
    const { appId, userId, reminders } = this.#session(request);
    const data = await reminders.list(appId, userId);
    return { code: 0, msg: '', data, trace_id: request.id };
  }

  async set(
    request: RemindersRequest,
    campaignId: string,
  ): Promise<Schema<'CampaignReminderResponse'>> {
    const { appId, userId, reminders } = this.#session(request);
    try {
      const data = await reminders.set(appId, userId, campaignId);
      return { code: 0, msg: '', data, trace_id: request.id };
    } catch (error: unknown) {
      throw refusal(error, request.id);
    }
  }

  async remove(request: RemindersRequest, campaignId: string): Promise<Schema<'EmptyResponse'>> {
    const { appId, userId, reminders } = this.#session(request);
    await reminders.remove(appId, userId, campaignId);
    return { code: 0, msg: '', data: {}, trace_id: request.id };
  }
}

{
  const prototype = CampaignRemindersController.prototype;
  const list = Object.getOwnPropertyDescriptor(prototype, 'list')!;
  const set = Object.getOwnPropertyDescriptor(prototype, 'set')!;
  const remove = Object.getOwnPropertyDescriptor(prototype, 'remove')!;
  Inject(CAMPAIGN_REMINDERS)(CampaignRemindersController, undefined, 0);
  Req()(prototype, 'list', 0);
  Get('me/campaign-reminders')(prototype, 'list', list);
  RouteSchema(contractRouteSchema('listCampaignReminders'))(prototype, 'list', list);
  Req()(prototype, 'set', 0);
  Param('campaign_id')(prototype, 'set', 1);
  Put('me/campaign-reminders/:campaign_id')(prototype, 'set', set);
  RouteSchema(contractRouteSchema('setCampaignReminder'))(prototype, 'set', set);
  Req()(prototype, 'remove', 0);
  Param('campaign_id')(prototype, 'remove', 1);
  Delete('me/campaign-reminders/:campaign_id')(prototype, 'remove', remove);
  RouteSchema(contractRouteSchema('removeCampaignReminder'))(prototype, 'remove', remove);
  Controller('v1')(CampaignRemindersController);
}
