// Home page configuration (design-hifi AdmHomeConfig, AdmHomeConfigPublish, AdmHomeConfigVersions;
// /admin/v1/pages*, permission point content.page, no step-up). Reads the page list, picks home
// (else the first page), then the page detail and its newest saved version, whose sections fill
// the JSON editor. Every page write (save draft, publish, gray, rollback) carries the page's
// `expected_revision` as last read; one write at a time, and after it the detail is read again so
// the next write uses the new revision. 20902 → re-read, the editor text is kept, nothing is
// resent; an unknown result (network, unreadable answer, 5xxxx) is reported and re-read, never
// resent; 20001 lists `data.fields` path by path, those in sections also in words; a refusal
// leaves the dialog open with the reason. All requests go through the data provider.
import { useDataProvider } from '@refinedev/core';
import { Alert, Button, Card, Flex, Input, Modal, message, theme, type GetRef } from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useNavigate } from 'react-router';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { CONSOLE_CLOCK, type MarkerClock } from '../../components/unknown-marker/index.ts';
import { useLeaveGuard, useUnsavedFlag } from '../../components/unsaved/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { CAMPAIGNS_PATH } from '../campaigns/index.ts';
import { NewPageModal } from './custom-page.tsx';
import { EditorView } from './EditorView.tsx';
import { HistoryView, type VersionDetailState, type VersionsState } from './HistoryView.tsx';
import { CancelScheduleModal, ConfirmActionModal, GrayModal, PublishModal } from './Modals.tsx';
import {
  LIST_PAGE_SIZE,
  LIST_URL,
  VERSIONS_PAGE_SIZE,
  actionUrl,
  beijingMinute,
  codeOf,
  defaultPageKey,
  fieldsOf,
  isCustomPage,
  pageAfterSave,
  pageLabel,
  parseSections,
  scheduleUrl,
  sectionsText,
  serverMessage,
  summarize,
  versionUrl,
  versionsUrl,
  pageUrl,
  writeOutcomeUnknown,
  type BlockSummary,
  type PageConfig,
  type PageList,
  type PageSchedule,
  type PageVersion,
  type PreviewToken,
  type Section,
  type VersionList,
  type VersionSummary,
} from './model.ts';
import { SearchWordsView } from './search-words/index.ts';
import { SLOT_PAGES, positionOf } from './slots/slots.ts';
import { useSlots } from './slots/useSlots.tsx';

export interface HomeConfigPageProps {
  readonly access: AccessControl;
  readonly clock?: MarkerClock | undefined;
}

type Status = 'loading' | 'ready' | 'failed' | 'forbidden';

type Dialog =
  | { readonly kind: 'publish'; readonly version: number }
  | { readonly kind: 'adjust' }
  | { readonly kind: 'full' }
  | { readonly kind: 'stop' }
  | { readonly kind: 'rollback'; readonly version: number }
  | { readonly kind: 'cancelSchedule'; readonly schedule: PageSchedule };

type WriteOp =
  | { readonly kind: 'save'; readonly sections: Section[]; readonly text: string }
  | {
      readonly kind: 'publish';
      readonly version: number;
      readonly percent: number;
      /** Only for a scheduled publish. */
      readonly publishAt?: string | undefined;
    }
  | { readonly kind: 'cancelSchedule'; readonly version: number }
  | { readonly kind: 'adjust'; readonly version: number; readonly percent: number }
  | { readonly kind: 'rollback'; readonly version: number; readonly stop: boolean }
  | { readonly kind: 'preview'; readonly version: number };

interface Notice {
  readonly type: 'error' | 'warning' | 'info';
  readonly text: string;
  readonly fields?: readonly string[];
  /** Where each of `fields` stands, in words. */
  readonly positions?: Readonly<Record<string, string>>;
  readonly reload?: boolean;
}

interface PageState {
  readonly page: PageConfig | null;
  readonly latest: PageVersion | null;
}

const EMPTY_VERSIONS: VersionsState = {
  status: 'loading',
  items: [],
  total: 0,
  page: 1,
  pageSize: VERSIONS_PAGE_SIZE,
};

function summaryOf(version: PageVersion | null): VersionSummary | null {
  if (version === null) return null;
  const { page_key, sections, ...summary } = version;
  void page_key;
  void sections;
  return summary;
}

const withPageKey = (keys: readonly string[], key: string): readonly string[] =>
  keys.includes(key) ? keys : [...keys, key].sort((a, b) => a.localeCompare(b));

export function HomeConfigPage({
  access,
  clock = CONSOLE_CLOCK,
}: HomeConfigPageProps): ReactElement {
  const allowed = access.can('content.page');
  const getProvider = useDataProvider();
  const navigate = useNavigate();
  const guardLeave = useLeaveGuard();
  const [status, setStatus] = useState<Status>(allowed ? 'loading' : 'forbidden');
  const [pageKeys, setPageKeys] = useState<readonly string[]>([]);
  const [pageKey, setPageKey] = useState('');
  const [page, setPage] = useState<PageConfig | null>(null);
  /** From the page detail only: the answers of the writes do not have it. */
  const [address, setAddress] = useState<string | null>();
  /** Saved, but the read after it failed; until the next successful read of a page. */
  const [addressUnread, setAddressUnread] = useState(false);
  const [creating, setCreating] = useState(false);
  const [latest, setLatest] = useState<VersionSummary | null>(null);
  const [text, setText] = useState('[]');
  // 后台体验 F-3：最近读入或保存成功的编辑器内容；与 text 不同即有未保存的修改。
  const [baseline, setBaseline] = useState('[]');
  const dirty = text !== baseline;
  useUnsavedFlag(dirty);
  const [leaveModal, leaveHolder] = Modal.useModal();
  const [toast, toastHolder] = message.useMessage();
  const [blocks, setBlocks] = useState<readonly BlockSummary[]>([]);
  const [blocksStale, setBlocksStale] = useState(false);
  const [basedOn, setBasedOn] = useState<number | null>(null);
  const [switching, setSwitching] = useState(false);
  const [view, setView] = useState<'editor' | 'history' | 'searchWords'>('editor');
  const [versions, setVersions] = useState<VersionsState>(EMPTY_VERSIONS);
  const [detail, setDetail] = useState<VersionDetailState | null>(null);
  const [dialog, setDialog] = useState<Dialog>();
  /** Paths the last save was refused for, while they still point into the text. */
  const [refusedPaths, setRefusedPaths] = useState<readonly string[]>([]);
  const [writing, setWritingState] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  /** Why the server refused the write of the open dialog. */
  const [refusal, setRefusal] = useState<Notice>();
  const [textError, setTextError] = useState<string>();
  const textArea = useRef<GetRef<typeof Input.TextArea>>(null);
  const [preview, setPreview] = useState<PreviewToken | null>(null);
  const writingRef = useRef(false);
  const loadSequence = useRef(0);
  const versionsSequence = useRef(0);
  const detailSequence = useRef(0);
  const versionsPage = useRef(1);

  const setWriting = useCallback((value: boolean) => {
    writingRef.current = value;
    setWritingState(value);
  }, []);

  const custom = useCallback(() => {
    const call = getProvider().custom;
    if (call === undefined) throw new Error('Missing custom data provider');
    return call;
  }, [getProvider]);

  const applyText = useCallback((next: string) => {
    setText(next);
    const parsed = parseSections(next);
    if (parsed.ok) {
      setBlocks(summarize(parsed.sections));
      setBlocksStale(false);
    } else setBlocksStale(true);
  }, []);

  /** All pages, page by page (page_size ≤ 200) until the server's total. */
  const readList = useCallback(async (): Promise<PageConfig[]> => {
    const collected: PageConfig[] = [];
    for (let number = 1; ; number += 1) {
      const response = await custom()<PageList>({
        url: LIST_URL,
        method: 'get',
        query: { page: number, page_size: LIST_PAGE_SIZE },
      });
      collected.push(...response.data.items);
      if (response.data.items.length === 0 || collected.length >= response.data.total) break;
    }
    return collected;
  }, [custom]);

  /** The page detail and its newest saved version; a page with no saved version (30701) → null. */
  const readPage = useCallback(
    async (key: string): Promise<PageState> => {
      let detailData: PageConfig;
      try {
        detailData = (await custom()<PageConfig>({ url: pageUrl(key), method: 'get' })).data;
      } catch (cause) {
        if (codeOf(cause) === 30701) return { page: null, latest: null };
        throw cause;
      }
      if (detailData.latest_version === null) return { page: detailData, latest: null };
      const version = await custom()<PageVersion>({
        url: versionUrl(key, detailData.latest_version),
        method: 'get',
      });
      return { page: detailData, latest: version.data };
    },
    [custom],
  );

  const applyPage = useCallback(
    (key: string, state: PageState, resetEditor: boolean) => {
      setPage(state.page);
      setAddress(state.page?.h5_url);
      setAddressUnread(false);
      setLatest(summaryOf(state.latest));
      if (state.page !== null) setPageKeys((keys) => withPageKey(keys, key));
      if (resetEditor) {
        const loadedText = sectionsText(state.latest?.sections ?? []);
        applyText(loadedText);
        setBaseline(loadedText);
        setRefusedPaths([]);
        setBasedOn(state.latest?.version ?? null);
      }
    },
    [applyText],
  );

  /**
   * The page list, the chosen page (preferred if listed, or a slot page or custom page not saved
   * yet, else home, else the first) and it.
   */
  const fetchAll = useCallback(
    async (
      preferred: string | undefined,
    ): Promise<{ keys: string[]; key: string; state: PageState }> => {
      const list = await readList();
      const keys = list.map((entry) => entry.page_key);
      const known = [...keys, ...SLOT_PAGES];
      const key =
        preferred !== undefined && (known.includes(preferred) || isCustomPage(preferred))
          ? preferred
          : defaultPageKey(list);
      const state = await readPage(key);
      return { keys, key, state };
    },
    [readList, readPage],
  );

  const loadAll = useCallback(
    (preferred?: string): void => {
      const sequence = ++loadSequence.current;
      void fetchAll(preferred).then(
        ({ keys, key, state }) => {
          if (sequence !== loadSequence.current) return;
          setPageKeys(keys);
          setPageKey(key);
          applyPage(key, state, true);
          setStatus('ready');
        },
        (cause: unknown) => {
          if (sequence !== loadSequence.current) return;
          setStatus(codeOf(cause) === 10403 ? 'forbidden' : 'failed');
        },
      );
    },
    [fetchAll, applyPage],
  );

  useEffect(() => {
    if (allowed) loadAll();
    return () => {
      loadSequence.current += 1;
      versionsSequence.current += 1;
      detailSequence.current += 1;
    };
  }, [allowed, loadAll]);

  // 有未保存的修改时，关页或刷新先由浏览器确认一次。
  useEffect(() => {
    if (!dirty) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', hold);
    return () => window.removeEventListener('beforeunload', hold);
  }, [dirty]);

  const loadVersions = useCallback(
    async (key: string, number: number): Promise<void> => {
      const sequence = ++versionsSequence.current;
      versionsPage.current = number;
      setVersions((previous) => ({ ...previous, status: 'loading', page: number }));
      try {
        const response = await custom()<VersionList>({
          url: versionsUrl(key),
          method: 'get',
          query: { page: number, page_size: VERSIONS_PAGE_SIZE },
        });
        if (sequence !== versionsSequence.current) return;
        setVersions({
          status: 'ready',
          items: response.data.items,
          total: response.data.total,
          page: number,
          pageSize: VERSIONS_PAGE_SIZE,
        });
      } catch (cause) {
        if (sequence !== versionsSequence.current) return;
        if (codeOf(cause) === 30701) {
          setVersions({ ...EMPTY_VERSIONS, status: 'ready', page: number });
          return;
        }
        if (codeOf(cause) === 10403) setStatus('forbidden');
        setVersions((previous) => ({ ...previous, status: 'failed' }));
      }
    },
    [custom],
  );

  /** Reads the page again after a write (or its failure); the editor text is kept. */
  const reread = async (key: string): Promise<boolean> => {
    const sequence = ++loadSequence.current;
    const versionsRead = loadVersions(key, versionsPage.current);
    try {
      const state = await readPage(key);
      if (sequence !== loadSequence.current) return true;
      applyPage(key, state, false);
      await versionsRead;
      return true;
    } catch (cause) {
      await versionsRead;
      if (sequence !== loadSequence.current) return true;
      if (codeOf(cause) === 10403) setStatus('forbidden');
      return false;
    }
  };

  const reloadNow = () => {
    if (writingRef.current) return;
    setWriting(true);
    void reread(pageKey).then((ok) => {
      setWriting(false);
      setNotice(ok ? undefined : { type: 'error', text: t.errors.rereadFailed, reload: true });
    });
  };

  const retry = () => {
    setStatus('loading');
    loadAll(pageKey === '' ? undefined : pageKey);
  };

  const selectPage = (key: string) => {
    if (writingRef.current || key === pageKey) return;
    if (!dirty) {
      switchPage(key);
      return;
    }
    void leaveModal.confirm({
      title: t.leave.title,
      content: t.leave.content,
      okText: t.leave.ok,
      cancelText: t.leave.cancel,
      // F1-08cy: staying is the primary button and has the focus; leaving is a danger secondary one.
      autoFocusButton: 'cancel',
      okButtonProps: { danger: true, type: 'default' },
      cancelButtonProps: { type: 'primary' },
      onOk: () => switchPage(key),
    });
  };

  const switchPage = (key: string) => {
    if (writingRef.current) return;
    const sequence = ++loadSequence.current;
    setPageKey(key);
    setSwitching(true);
    setNotice(undefined);
    setTextError(undefined);
    setPreview(null);
    setDetail(null);
    setVersions(EMPTY_VERSIONS);
    void readPage(key).then(
      (state) => {
        if (sequence !== loadSequence.current) return;
        applyPage(key, state, true);
        setSwitching(false);
      },
      (cause: unknown) => {
        if (sequence !== loadSequence.current) return;
        setSwitching(false);
        setStatus(codeOf(cause) === 10403 ? 'forbidden' : 'failed');
      },
    );
  };

  const successText = (op: Exclude<WriteOp, { kind: 'preview' }>, result: unknown): string => {
    switch (op.kind) {
      case 'save':
        return t.success.saved((result as PageVersion).version);
      case 'cancelSchedule':
        return t.success.scheduleCancelled(op.version);
      case 'publish':
        if (op.publishAt !== undefined)
          return t.success.scheduled(op.version, beijingMinute(op.publishAt));
        return op.percent === 100
          ? t.success.publishedFull(op.version)
          : t.success.publishedGray(op.version, op.percent);
      case 'adjust':
        return op.percent === 100 ? t.success.full(op.version) : t.success.adjusted(op.percent);
      case 'rollback':
        return op.stop ? t.success.stopped(op.version) : t.success.rolledBack(op.version);
    }
  };

  const perform = async (op: WriteOp): Promise<void> => {
    if (writingRef.current || status !== 'ready') return;
    const key = pageKey;
    const revision = page?.revision ?? 0;
    setWriting(true);
    setNotice(undefined);
    setRefusal(undefined);
    toast.destroy('done');
    if (op.kind === 'save') setRefusedPaths([]);
    try {
      let result: unknown;
      if (op.kind === 'save') {
        const response = await custom()<PageVersion>({
          url: versionsUrl(key),
          method: 'post',
          payload: { sections: op.sections, expected_revision: revision },
        });
        result = response.data;
        setBaseline(op.text);
        setBasedOn(response.data.version);
        setLatest(summaryOf(response.data));
        // Known also when reading the page again fails.
        setPage(pageAfterSave(page, response.data, revision));
        // The page exists now, also when reading it again fails.
        setPageKeys((keys) => withPageKey(keys, key));
      } else if (op.kind === 'preview') {
        // A refused or unknown re-issue must not leave the previous token's QR code on screen.
        setPreview(null);
        const response = await custom()<PreviewToken>({
          url: actionUrl(key, 'preview'),
          method: 'post',
          payload: { version: op.version },
        });
        // The preview card itself says it worked.
        setPreview(response.data);
        return;
      } else if (op.kind === 'cancelSchedule') {
        const response = await custom()<PageConfig>({
          url: scheduleUrl(key),
          method: 'delete',
          query: { expected_revision: revision },
        });
        result = response.data;
        setPage(response.data);
      } else {
        const payload =
          op.kind === 'publish'
            ? {
                version: op.version,
                gray_percent: op.percent,
                expected_revision: revision,
                ...(op.publishAt === undefined ? {} : { publish_at: op.publishAt }),
              }
            : op.kind === 'adjust'
              ? { gray_percent: op.percent, expected_revision: revision }
              : { version: op.version, expected_revision: revision };
        const response = await custom()<PageConfig>({
          url: actionUrl(key, op.kind),
          method: 'post',
          payload,
        });
        result = response.data;
        setPage(response.data);
      }
      setDialog(undefined);
      void toast.success({ key: 'done', content: successText(op, result) });
      const ok = await reread(key);
      if (!ok) {
        if (op.kind === 'save') setAddressUnread(true);
        setNotice({
          type: 'warning',
          text: `${successText(op, result)} ${t.errors.rereadFailed}`,
          reload: true,
        });
      }
    } catch (cause) {
      const refuse = op.kind === 'save' || op.kind === 'preview' ? setNotice : setRefusal;
      const code = codeOf(cause);
      if (code === 10403) {
        setDialog(undefined);
        setNotice({ type: 'error', text: t.errors.forbidden });
        setStatus('forbidden');
      } else if (
        code === 20902 ||
        writeOutcomeUnknown(cause) ||
        (op.kind === 'cancelSchedule' && code === 30701)
      ) {
        // What the dialog was opened on may no longer hold.
        setDialog(undefined);
        const reason =
          code === 20902 ? t.errors.conflict : code === 30701 ? t.scheduled.gone : t.errors.unknown;
        setNotice({ type: code === 20902 ? 'error' : 'warning', text: reason });
        const ok = await reread(key);
        if (!ok)
          setNotice({ type: 'error', text: `${reason} ${t.errors.rereadFailed}`, reload: true });
      } else if (code === 20001) {
        const fields = fieldsOf(cause);
        const sent = op.kind === 'save' ? op.sections : [];
        if (op.kind === 'save') setRefusedPaths(fields);
        refuse(
          fields.length === 0
            ? { type: 'error', text: t.errors.invalidNoFields }
            : {
                type: 'error',
                text: t.errors.invalid,
                fields,
                positions: Object.fromEntries(
                  fields.map((field) => [field, positionOf(field, key, sent)]),
                ),
              },
        );
      } else if (code === 42901) {
        refuse({ type: 'error', text: t.errors.rateLimited });
      } else {
        refuse({ type: 'error', text: t.errors.failed(serverMessage(cause)) });
      }
    } finally {
      setWriting(false);
    }
  };

  const save = () => {
    if (writingRef.current) return;
    const parsed = parseSections(text);
    if (!parsed.ok) {
      setNotice(undefined);
      setTextError(parsed.message);
      textArea.current?.focus();
      return;
    }
    void perform({ kind: 'save', sections: parsed.sections, text });
  };

  const openDialog = (next: Dialog) => {
    if (writingRef.current) return;
    setNotice(undefined);
    setRefusal(undefined);
    setDialog(next);
  };

  const cancelSchedule = () => {
    const schedule = page?.scheduled ?? null;
    if (schedule !== null) openDialog({ kind: 'cancelSchedule', schedule });
  };

  const openHistory = () => {
    if (writingRef.current) return;
    setNotice(undefined);
    setView('history');
    setDetail(null);
    void loadVersions(pageKey, 1);
  };

  const openSearchWords = () => {
    if (writingRef.current) return;
    setNotice(undefined);
    setView('searchWords');
  };

  const viewVersion = (version: number) => {
    const sequence = ++detailSequence.current;
    setDetail({ version, status: 'loading' });
    void custom()<PageVersion>({ url: versionUrl(pageKey, version), method: 'get' }).then(
      (response) => {
        if (sequence !== detailSequence.current) return;
        setDetail({ version, status: 'ready', sections: response.data.sections });
      },
      () => {
        if (sequence !== detailSequence.current) return;
        setDetail({ version, status: 'failed' });
      },
    );
  };

  // 营销活动 is a subpage of this menu (same permission point); unsaved text is asked about first.
  const openCampaigns = () => guardLeave(() => void navigate(CAMPAIGNS_PATH));

  const slots = useSlots({
    pageKey,
    text,
    disabled: writing || switching,
    refused: refusedPaths,
    onOpen: () => toast.destroy('done'),
    onApply: (next, refused) => {
      setTextError(undefined);
      applyText(next);
      setRefusedPaths(refused);
      void toast.success({ key: 'done', content: t.slots.applied });
    },
  });

  const noticeNode =
    notice === undefined ? null : (
      <NoticeBar
        notice={notice}
        busy={writing}
        onReload={reloadNow}
        onClose={() => setNotice(undefined)}
      />
    );

  if (status === 'forbidden')
    return (
      <Flex vertical gap={16}>
        <PageHeader title={t.title} />
        {noticeNode}
        <Card>
          <Forbidden name={t.title} />
        </Card>
      </Flex>
    );
  if (status !== 'ready')
    return (
      <Flex vertical gap={16} aria-busy={status === 'loading'}>
        <PageHeader
          title={t.title}
          extra={<Button onClick={openCampaigns}>{t.actions.campaigns}</Button>}
        />
        <Card>
          {status === 'loading' ? (
            <FirstLoad rows={8} />
          ) : (
            <ListFailed name={t.title} onRetry={retry} />
          )}
        </Card>
      </Flex>
    );

  // A new custom page is in no list until it is saved.
  const offeredKeys = [
    ...new Set([...pageKeys, ...SLOT_PAGES, ...(isCustomPage(pageKey) ? [pageKey] : [])]),
  ];
  const grayNote = isCustomPage(pageKey) ? t.customPage.gray : undefined;
  const gray = page?.gray_version ?? null;
  let modal: ReactElement | null = null;
  const common = {
    page: pageLabel(pageKey),
    writing,
    refusal: refusal === undefined ? null : <NoticeBar notice={refusal} busy={writing} />,
    onCancel: () => setDialog(undefined),
  };
  if (dialog?.kind === 'publish')
    modal = (
      <PublishModal
        {...common}
        version={dialog.version}
        dirty={dirty}
        current={page?.current_version ?? null}
        clock={clock}
        grayNote={grayNote}
        fullFirst={isCustomPage(pageKey)}
        onSubmit={(percent, publishAt) =>
          void perform({ kind: 'publish', version: dialog.version, percent, publishAt })
        }
      />
    );
  else if (dialog?.kind === 'adjust' && gray !== null && page !== null)
    modal = (
      <GrayModal
        {...common}
        version={gray}
        percent={page.gray_percent}
        grayNote={grayNote}
        onSubmit={(percent) => void perform({ kind: 'adjust', version: gray, percent })}
      />
    );
  else if (dialog?.kind === 'full' && gray !== null)
    modal = (
      <ConfirmActionModal
        {...common}
        title={t.confirm.fullTitle(gray)}
        effect={t.confirm.fullBody(gray)}
        submit={t.confirm.fullSubmit}
        danger={false}
        onSubmit={() => void perform({ kind: 'adjust', version: gray, percent: 100 })}
      />
    );
  else if (dialog?.kind === 'stop' && gray !== null)
    modal = (
      <ConfirmActionModal
        {...common}
        title={t.confirm.stopTitle(gray)}
        effect={t.confirm.stopBody(gray)}
        submit={t.confirm.stopSubmit}
        danger
        onSubmit={() => void perform({ kind: 'rollback', version: gray, stop: true })}
      />
    );
  else if (dialog?.kind === 'cancelSchedule')
    modal = (
      <CancelScheduleModal
        {...common}
        schedule={dialog.schedule}
        onSubmit={() => void perform({ kind: 'cancelSchedule', version: dialog.schedule.version })}
      />
    );
  else if (dialog?.kind === 'rollback') {
    const target = dialog.version;
    modal = (
      <ConfirmActionModal
        {...common}
        title={
          target === gray ? t.confirm.rollbackGrayTitle(target) : t.confirm.rollbackTitle(target)
        }
        effect={target === gray ? t.confirm.stopBody(target) : t.confirm.rollbackBody(target)}
        submit={t.confirm.rollbackSubmit}
        danger
        onSubmit={() => void perform({ kind: 'rollback', version: target, stop: target === gray })}
      />
    );
  }

  return (
    <>
      {leaveHolder}
      {toastHolder}
      {view === 'editor' ? (
        <EditorView
          pageKeys={offeredKeys}
          pageKey={pageKey}
          page={page}
          address={address}
          addressUnread={addressUnread}
          onReload={reloadNow}
          latest={latest}
          text={text}
          textRef={textArea}
          textError={textError}
          dirty={dirty}
          blocks={blocks}
          blocksStale={blocksStale}
          basedOn={basedOn}
          preview={preview}
          busy={writing}
          switching={switching}
          notice={noticeNode}
          onSelectPage={selectPage}
          onText={(next) => {
            setTextError(undefined);
            // Which sections the refused paths meant is unknown once the text is edited by hand.
            setRefusedPaths([]);
            applyText(next);
          }}
          onNewPage={() => setCreating(true)}
          onSave={save}
          onPublish={() => {
            if (page?.latest_version != null)
              openDialog({ kind: 'publish', version: page.latest_version });
          }}
          onPreview={() => {
            if (page?.latest_version != null)
              void perform({ kind: 'preview', version: page.latest_version });
          }}
          onClosePreview={() => setPreview(null)}
          onHistory={openHistory}
          onCampaigns={openCampaigns}
          onSearchWords={openSearchWords}
          onCancelSchedule={cancelSchedule}
          blockActions={slots.rowActions}
          addBlock={slots.add}
        />
      ) : view === 'searchWords' ? (
        <SearchWordsView onBack={() => setView('editor')} />
      ) : (
        <HistoryView
          pageKey={pageKey}
          page={page}
          versions={versions}
          detail={detail}
          busy={writing}
          notice={noticeNode}
          onBack={() => {
            setNotice(undefined);
            setView('editor');
            setDetail(null);
          }}
          onPage={(number) => void loadVersions(pageKey, number)}
          onRetry={() => void loadVersions(pageKey, versionsPage.current)}
          onView={viewVersion}
          onCloseDetail={() => {
            detailSequence.current += 1;
            setDetail(null);
          }}
          onPublish={(version) => openDialog({ kind: 'publish', version })}
          onRollback={(version) => openDialog({ kind: 'rollback', version })}
          onAdjust={() => openDialog({ kind: 'adjust' })}
          onFull={() => openDialog({ kind: 'full' })}
          onStop={() => openDialog({ kind: 'stop' })}
          onCancelSchedule={cancelSchedule}
        />
      )}
      {modal}
      {creating ? (
        <NewPageModal
          keys={offeredKeys}
          onCancel={() => setCreating(false)}
          onCreate={(key) => {
            setCreating(false);
            selectPage(key);
          }}
        />
      ) : null}
      {slots.drawer}
    </>
  );
}

function NoticeBar({
  notice,
  busy,
  onReload,
  onClose,
}: {
  readonly notice: Notice;
  readonly busy: boolean;
  readonly onReload?: () => void;
  readonly onClose?: () => void;
}): ReactElement {
  const { token } = theme.useToken();
  return (
    <Alert
      type={notice.type}
      showIcon
      closable={onClose !== undefined}
      message={notice.text}
      description={
        notice.fields === undefined ? undefined : (
          <ul style={{ margin: 0, paddingInlineStart: token.padding }}>
            {notice.fields.map((field) => (
              <li key={field}>
                {Object.hasOwn(t.errors.fields, field) ? t.errors.fields[field] : field}
                {notice.positions?.[field]}
              </li>
            ))}
          </ul>
        )
      }
      action={
        notice.reload === true ? (
          <Button size="small" disabled={busy} onClick={onReload}>
            {t.actions.reload}
          </Button>
        ) : undefined
      }
      {...(onClose === undefined ? {} : { onClose })}
    />
  );
}
