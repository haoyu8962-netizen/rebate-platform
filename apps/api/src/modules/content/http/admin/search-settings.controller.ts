// B1-36: /admin/v1/search/{settings,hot-words,keyword-routes,default-word} (contracts
// adminGetSearchSettings, adminUpdateSearchHotWords, adminUpdateSearchKeywordRoutes,
// adminUpdateSearchDefaultWord). Permission point content.page, no step-up.
import { Body, Controller, Get, HttpCode, HttpException, Inject, Put, Req } from '@nestjs/common';
import { RouteSchema } from '@nestjs/platform-fastify';
import type { Schema } from '@couli/contracts-ts';
import {
  AdminOperationGuard,
  contractRouteSchema,
  fieldsErrorEnvelope,
  type CheckedRequest,
  type ContractOperationId,
} from '../../../platform/index.ts';
import {
  ConfigItemConflictError,
  ConfigItemFieldsError,
  type ConfigItemActor,
} from '../../application/config-item-admin.ts';
import { SearchSettingsAdmin } from '../../application/search-settings-admin.ts';

interface SearchSettingsRequest extends CheckedRequest {
  readonly id: string;
  readonly ip?: string;
}

type Settings = Schema<'AdminSearchSettings'>;
type Answer = Schema<'AdminSearchSettingsResponse'>;

/** Mounted on the admin entry only; guard identities are the sole source of app and author. */
export class AdminSearchSettingsController {
  readonly #guard: AdminOperationGuard;
  readonly #search: SearchSettingsAdmin;

  constructor(guard: AdminOperationGuard, search: SearchSettingsAdmin) {
    this.#guard = guard;
    this.#search = search;
  }

  settings(request: SearchSettingsRequest): Promise<Answer> {
    return this.#run(request, true, (actor) => this.#search.settings(actor.appId));
  }

  hotWords(
    request: SearchSettingsRequest,
    body: Schema<'AdminSearchHotWordsUpdateRequest'>,
  ): Promise<Answer> {
    return this.#run(request, false, (actor) => this.#search.updateHotWords(actor, body));
  }

  keywordRoutes(
    request: SearchSettingsRequest,
    body: Schema<'AdminSearchKeywordRoutesUpdateRequest'>,
  ): Promise<Answer> {
    return this.#run(request, false, (actor) => this.#search.updateKeywordRoutes(actor, body));
  }

  defaultWord(
    request: SearchSettingsRequest,
    body: Schema<'AdminSearchDefaultWordUpdateRequest'>,
  ): Promise<Answer> {
    return this.#run(request, false, (actor) => this.#search.updateDefaultWord(actor, body));
  }

  async #run(
    request: SearchSettingsRequest,
    readOnly: boolean,
    work: (actor: ConfigItemActor) => Promise<Settings>,
  ): Promise<Answer> {
    let response: Answer | undefined;
    try {
      await this.#guard.run(
        { request, permission: 'content.page', ...(readOnly ? { readOnly } : {}) },
        async (actor) => {
          const data = await work({
            appId: actor.appId,
            adminId: actor.adminId,
            loginName: actor.loginName,
            ip: typeof request.ip === 'string' && request.ip.length > 0 ? request.ip : null,
            traceId: request.id,
          });
          response = { code: 0, msg: '', data, trace_id: request.id };
          return { statusCode: 200, body: response };
        },
      );
    } catch (error) {
      if (error instanceof ConfigItemFieldsError) {
        const refused = fieldsErrorEnvelope(error.fields, request.id);
        throw new HttpException(refused.body, refused.statusCode);
      }
      if (error instanceof ConfigItemConflictError) {
        throw new HttpException(
          {
            code: 20902,
            msg: '状态已变化，请刷新后重试',
            data: { resource: 'config_item' },
            trace_id: request.id,
          },
          409,
        );
      }
      throw error;
    }
    if (response === undefined) throw new Error('content: admin guard returned without an answer');
    return response;
  }
}

// Plain decorator calls also compile in the test project's erasable-syntax mode.
{
  const prototype = AdminSearchSettingsController.prototype;
  Inject(AdminOperationGuard)(AdminSearchSettingsController, undefined, 0);
  Inject(SearchSettingsAdmin)(AdminSearchSettingsController, undefined, 1);
  Req()(prototype, 'settings', 0);
  for (const method of ['hotWords', 'keywordRoutes', 'defaultWord'] as const) {
    Req()(prototype, method, 0);
    Body()(prototype, method, 1);
  }
  const routes = [
    ['settings', Get('settings'), 'adminGetSearchSettings'],
    ['hotWords', Put('hot-words'), 'adminUpdateSearchHotWords'],
    ['keywordRoutes', Put('keyword-routes'), 'adminUpdateSearchKeywordRoutes'],
    ['defaultWord', Put('default-word'), 'adminUpdateSearchDefaultWord'],
  ] as const;
  for (const [method, route, operation] of routes) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, method)!;
    route(prototype, method, descriptor);
    HttpCode(200)(prototype, method, descriptor);
    RouteSchema(contractRouteSchema(operation as ContractOperationId))(
      prototype,
      method,
      descriptor,
    );
  }
  Controller('admin/v1/search')(AdminSearchSettingsController);
}
