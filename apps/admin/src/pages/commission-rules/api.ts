// 分佣规则页用到的八个接口（经 admin data provider 的 custom）。写请求不带 Idempotency-Key 与
// X-Step-Up-Token，也从不自动重发；成功回答的内容对不上就不算成功（结果未知）。
import { useDataProvider, type BaseRecord, type DataProvider } from '@refinedev/core';
import { useMemo } from 'react';
import {
  publishedVersionOf,
  savedDraftOf,
  trialOf,
  validationOf,
  type DraftRequest,
  type Problem,
  type PublishRequest,
  type Trial,
} from './answers.ts';
import {
  UnreadableAnswer,
  assertDeleted,
  assertRevoked,
  versionDetailOf,
  versionListOf,
  type ListQuery,
  type PublishedVersion,
  type Version,
  type VersionDetail,
  type VersionList,
  type VersionStatus,
} from './model.ts';

const LIST_URL = '/admin/v1/commission-rules';
const versionUrl = (versionId: string): string => `${LIST_URL}/${encodeURIComponent(versionId)}`;
/** The contract's largest page: what is read to the end is read in pages of it. */
const FULL_PAGE = 200;
/** How often the pages are read from the first one, at most. */
const MAX_PASSES = 4;

/** Two readings found the same versions in the same states, whatever order they came in. */
function sameVersions(left: readonly Version[], right: readonly Version[]): boolean {
  if (left.length !== right.length) return false;
  const known = new Map(left.map((version) => [version.rule_version_id, version]));
  return right.every((version) => {
    const other = known.get(version.rule_version_id);
    return (
      other !== undefined &&
      other.status === version.status &&
      other.in_effect === version.in_effect &&
      other.effective_from === version.effective_from
    );
  });
}

export interface RulesApi {
  list(query: ListQuery): Promise<VersionList>;
  /**
   * Every published version (all pages) as they were at one moment, or a rejection: never only a
   * part of them, nor pages from before and after one of them took effect.
   */
  published(): Promise<readonly Version[]>;
  /** Every draft, in the same way. */
  drafts(): Promise<readonly Version[]>;
  /** The detail of this very version, or a rejection. */
  detail(versionId: string): Promise<VersionDetail>;
  /** Resolves only when the answer says that this version is revoked now. */
  revoke(versionId: string): Promise<void>;
  /** Resolves only when the answer says that this draft is deleted. */
  deleteDraft(versionId: string): Promise<void>;
  /** Saves a new draft (a saved one is never changed); resolves with the draft of the answer. */
  saveDraft(body: DraftRequest): Promise<VersionDetail>;
  /** The problems of a saved draft, none when it may be tried and published. */
  validate(versionId: string): Promise<readonly Problem[]>;
  /** One trial of a saved draft; it changes no commission. */
  trial(versionId: string): Promise<Trial>;
  /** Resolves only when the answer says that this version is published now. */
  publish(versionId: string, trialId: string): Promise<PublishedVersion>;
}

export function createRulesApi(getProvider: () => DataProvider): RulesApi {
  const request = async (
    method: 'get' | 'post' | 'delete',
    url: string,
    {
      query,
      payload,
    }: {
      readonly query?: Readonly<Record<string, string | number>>;
      readonly payload?: DraftRequest | PublishRequest;
    } = {},
  ): Promise<unknown> => {
    const custom = getProvider().custom;
    if (custom === undefined) throw new Error('Missing custom data provider');
    const response = await custom<BaseRecord>({
      url,
      method,
      ...(query === undefined ? {} : { query }),
      ...(payload === undefined ? {} : { payload }),
    });
    return response.data;
  };

  const list = async ({ status, page, pageSize }: ListQuery): Promise<VersionList> =>
    versionListOf(
      await request('get', LIST_URL, {
        query: { page, page_size: pageSize, ...(status === undefined ? {} : { status }) },
      }),
    );

  /**
   * All versions in `status` read once, or undefined when the pages do not fit together: a
   * version was added or left in between, and the one missing could be the one in effect. Every
   * page has to give the first page's total and be exactly as long as that total makes it, and no
   * version may come twice.
   */
  const readOnce = async (status: VersionStatus): Promise<readonly Version[] | undefined> => {
    const versions = new Map<string, Version>();
    let total = 0;
    for (let page = 1; page === 1 || (page - 1) * FULL_PAGE < total; page += 1) {
      const answer = await list({ status, page, pageSize: FULL_PAGE });
      if (page === 1) total = answer.total;
      const due = Math.min(FULL_PAGE, total - (page - 1) * FULL_PAGE);
      if (answer.total !== total || answer.items.length !== due) return undefined;
      for (const version of answer.items) versions.set(version.rule_version_id, version);
    }
    return versions.size === total ? [...versions.values()] : undefined;
  };

  /**
   * One page is one moment. Several pages are not, even when they fit together: a version may take
   * effect between two of them, and then none or two are marked as the one in effect. So they
   * count only once two readings in a row found the same. A request that fails fails the whole
   * reading at once.
   */
  const readAll = async (status: VersionStatus): Promise<readonly Version[]> => {
    let before: readonly Version[] | undefined;
    for (let pass = 1; pass <= MAX_PASSES; pass += 1) {
      const versions = await readOnce(status);
      if (versions !== undefined) {
        if (versions.length <= FULL_PAGE) return versions;
        if (before !== undefined && sameVersions(before, versions)) return versions;
      }
      before = versions;
    }
    throw new UnreadableAnswer();
  };

  return {
    list,
    published: () => readAll('published'),
    drafts: () => readAll('draft'),
    async detail(versionId) {
      return versionDetailOf(await request('get', versionUrl(versionId)), versionId);
    },
    async revoke(versionId) {
      assertRevoked(await request('post', `${versionUrl(versionId)}/revoke`), versionId);
    },
    async deleteDraft(versionId) {
      assertDeleted(await request('delete', versionUrl(versionId)), versionId);
    },
    async saveDraft(body) {
      return savedDraftOf(await request('post', LIST_URL, { payload: body }));
    },
    async validate(versionId) {
      return validationOf(await request('get', `${versionUrl(versionId)}/validation`));
    },
    async trial(versionId) {
      return trialOf(await request('post', `${versionUrl(versionId)}/trials`));
    },
    async publish(versionId, trialId) {
      const payload: PublishRequest = { trial_id: trialId };
      return publishedVersionOf(
        await request('post', `${versionUrl(versionId)}/publish`, { payload }),
        versionId,
      );
    },
  };
}

export function useRulesApi(): RulesApi {
  const getProvider = useDataProvider();
  return useMemo(() => createRulesApi(() => getProvider()), [getProvider]);
}
