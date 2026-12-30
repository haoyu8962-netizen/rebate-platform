// Message templates (运营 / 消息模板; GET /admin/v1/notify-channels, not paged, CT-24t). The first
// tab switches push and SMS per template; the SMS tab registers signature and template CODE per
// code × variant: saved as 「待测试」, tested, then enabled. Reading needs content.article or
// notify.channels (the server's 10403 shows no permission); every write needs notify.channels. The
// verify phone is adminGetMyPermissions' verify_phone_masked. While the list is still planned the
// whole page says so. The third tab is the send log (SendLogsTab), for notify.channels only.
import { useDataProvider } from '@refinedev/core';
import { Card, Flex, Tabs, Typography, message } from 'antd';
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { DelayedSpin } from '../../components/loading/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { PlannedPage, usePlanned } from '../../components/planned/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { useListAddress, useRestoreScroll } from '../../layout/list-memory.tsx';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { messagesTexts as t } from '../../texts/messages.ts';
import { canOpenUser } from '../orders/model.ts';
import { ChannelsTab } from './ChannelsTab.tsx';
import { NoticeBar } from './NoticeBar.tsx';
import { SendLogsTab } from './SendLogsTab.tsx';
import {
  LIST_URL,
  ME_URL,
  codeOf,
  displayName,
  enableUrl,
  fieldsOf,
  forbiddenWordsOf,
  needsStepUpAgain,
  notAccepted,
  pendingUrl,
  reasonOf,
  retestUrl,
  serverMessage,
  smsUrl,
  variantOf,
  type ChannelItem,
  type EnableRequest,
  type Me,
  type Notice,
  type Notify,
  type RegisterDraft,
  type RegisterRequest,
  type RetestRequest,
  type SmsResult,
} from './model.ts';
import { SmsDrawer, type DrawerErrors } from './SmsDrawer.tsx';
import { SmsTab } from './SmsTab.tsx';
import { TestSendModal, type TestDialog } from './TestSendModal.tsx';
import { useStepUp } from './useStepUp.tsx';

export interface MessagesPageProps {
  readonly access: AccessControl;
  /** Clock of the send log's default window; the console's own when absent. */
  readonly clock?: MarkerClock | undefined;
}

type LoadStatus = 'loading' | 'ready' | 'failed' | 'forbidden';
type TabKey = 'channels' | 'sms' | 'logs';
const tabOf = (key: string | undefined): TabKey =>
  key === 'sms' || key === 'logs' ? key : 'channels';

const TAB_ADDRESS = { keys: ['tab'] } as const;

/** Where 【启用新配置】 was pressed. */
type EnableFrom = 'row' | 'drawer' | 'dialog';

interface Editing {
  readonly code: string;
  readonly variant: string;
  readonly draft?: RegisterDraft;
}

export function MessagesPage({ access, clock }: MessagesPageProps): ReactElement {
  const listPlanned = usePlanned('adminListNotifyChannels');
  if (listPlanned) return <PlannedPage title={t.title} />;
  return (
    <MessagesContent
      canWrite={access.can('notify.channels')}
      canFund={access.can('content.fund_terms')}
      linkUser={canOpenUser(access)}
      clock={clock}
    />
  );
}

function MessagesContent({
  canWrite,
  canFund,
  linkUser,
  clock,
}: {
  readonly canWrite: boolean;
  readonly canFund: boolean;
  readonly linkUser: boolean;
  readonly clock: MarkerClock | undefined;
}): ReactElement {
  const getProvider = useDataProvider();
  const switchPlanned = usePlanned('adminSwitchNotifyChannels');
  const stepUp = useStepUp();
  const [items, setItems] = useState<readonly ChannelItem[]>([]);
  const itemsRef = useRef<readonly ChannelItem[]>([]);
  const [status, setStatus] = useState<LoadStatus>('loading');
  // The tab lives in the address (tab=sms, tab=logs): going back or reloading returns to it.
  const address = useListAddress(TAB_ADDRESS);
  const [openedOn] = useState<TabKey>(() => tabOf(address.initial['tab']));
  const [tab, setTab] = useState<TabKey>(openedOn);
  const [focus, setFocus] = useState<string>();
  const [phone, setPhone] = useState<string | null | undefined>(undefined);
  const [phoneUnread, setPhoneUnread] = useState(false);
  const [notice, setNotice] = useState<Notice>();
  const [reloading, setReloading] = useState(false);
  const [toast, toastHolder] = message.useMessage();
  useEffect(() => {
    address.write({ tab: tab === 'channels' ? undefined : tab });
  }, [address, tab]);
  useRestoreScroll(status === 'ready' && openedOn !== 'logs');
  const [editing, setEditing] = useState<Editing>();
  const [fieldErrors, setFieldErrors] = useState<DrawerErrors>({});
  const [drawerNotice, setDrawerNotice] = useState<Notice>();
  const [drawerBusy, setDrawerBusy] = useState(false);
  const [busyRow, setBusyRow] = useState<string>();
  const [dialog, setDialog] = useState<TestDialog>();
  const dialogRef = useRef<TestDialog | undefined>(undefined);
  const listSequence = useRef(0);

  const notify: Notify = useCallback(
    (next) => {
      setNotice(next?.type === 'success' ? undefined : next);
      if (next?.type === 'success') void toast.success(next.text);
    },
    [toast],
  );

  const showDialog = useCallback((next: TestDialog | undefined) => {
    dialogRef.current = next;
    setDialog(next);
  }, []);
  const updateDialog = (patch: Partial<TestDialog>) => {
    const open = dialogRef.current;
    if (open !== undefined) showDialog({ ...open, ...patch });
  };

  const show = useCallback((next: readonly ChannelItem[]) => {
    itemsRef.current = next;
    setItems(next);
  }, []);

  const call = useCallback(
    async <T,>(params: {
      url: string;
      method: 'get' | 'post' | 'put' | 'patch' | 'delete';
      query?: Record<string, string>;
      payload?: unknown;
      stepUpToken?: string;
    }): Promise<T> => {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      const response = await custom<T & object>({
        url: params.url,
        method: params.method,
        ...(params.query === undefined ? {} : { query: params.query }),
        ...(params.payload === undefined ? {} : { payload: params.payload }),
        ...(params.stepUpToken === undefined ? {} : { meta: { stepUpToken: params.stepUpToken } }),
      });
      return response.data;
    },
    [getProvider],
  );

  /** Resolves to false only when the list on screen could not be refreshed. */
  const load = useCallback(
    (first: boolean): Promise<boolean> => {
      const request = ++listSequence.current;
      return call<{ items: ChannelItem[] }>({ url: LIST_URL, method: 'get' }).then(
        (data) => {
          if (request !== listSequence.current) return true;
          show(data.items);
          setStatus('ready');
          return true;
        },
        (cause: unknown) => {
          if (request !== listSequence.current) return true;
          if (codeOf(cause) === 10403) setStatus('forbidden');
          // A failed re-read keeps the list on screen; the write already said what happened.
          else if (first) setStatus('failed');
          return false;
        },
      );
    },
    [call, show],
  );

  useEffect(() => {
    void load(true);
    return () => {
      listSequence.current += 1;
    };
  }, [load]);

  useEffect(() => {
    let live = true;
    call<Me>({ url: ME_URL, method: 'get' }).then(
      (me) => {
        if (live) setPhone(me.verify_phone_masked);
      },
      () => {
        // Unread is not the same as not registered, and the page says which it is.
        if (live) setPhoneUnread(true);
      },
    );
    return () => {
      live = false;
    };
  }, [call]);

  const current = useCallback(
    (code: string) => itemsRef.current.find((item) => item.code === code),
    [],
  );

  /** Takes the item a write returned; reads sent before it no longer count. */
  const apply = useCallback(
    (next: ChannelItem) => {
      listSequence.current += 1;
      show(itemsRef.current.map((item) => (item.code === next.code ? next : item)));
    },
    [show],
  );

  const reload = useCallback(
    (onStale?: () => void) => {
      void load(false).then((fresh) => {
        if (!fresh) onStale?.();
      });
    },
    [load],
  );

  /** 【刷新列表】 of a notice. */
  const reloadNow = () => {
    setReloading(true);
    void load(false).then((fresh) => {
      setReloading(false);
      const next: Notice | undefined = fresh
        ? undefined
        : { type: 'error', text: t.reloadFailed, reload: true };
      setNotice((shown) => (shown === undefined ? shown : next));
      setDrawerNotice((shown) => (shown === undefined ? shown : next));
    });
  };

  /** Says so where the operator is looking: in the drawer while it is open, else on the page. */
  const conflict = (inDrawer: boolean) => {
    const say = inDrawer ? setDrawerNotice : notify;
    say({ type: 'warning', text: t.conflict });
    reload(() => say({ type: 'warning', text: t.conflictStale }));
  };

  const closeDrawer = () => {
    setEditing(undefined);
    setFieldErrors({});
    setDrawerNotice(undefined);
    setDrawerBusy(false);
  };
  const openDrawer = (code: string, variant: string, draft?: RegisterDraft) => {
    setFieldErrors({});
    setDrawerNotice(undefined);
    setDrawerBusy(false);
    setEditing(draft === undefined ? { code, variant } : { code, variant, draft });
  };

  const fundBlocked = (item: ChannelItem): boolean => item.fund_terms && !canFund;

  // ---- save (PUT …/sms?variant=) ----

  const register = async (
    code: string,
    variant: string,
    draft: RegisterDraft,
    test: boolean,
    stepUpToken: string,
  ): Promise<void> => {
    const item = current(code);
    if (item === undefined) return;
    const first = variantOf(item, variant)?.active === null;
    const name = displayName(code, variant);
    const body: RegisterRequest = { ...draft, row_version: item.row_version };
    setDrawerBusy(true);
    setDrawerNotice(undefined);
    try {
      const result = await call<SmsResult>({
        url: smsUrl(code),
        method: 'put',
        query: { variant },
        payload: body,
        stepUpToken,
      });
      apply(result.item);
      closeDrawer();
      if (!test) {
        showDialog(undefined);
        notify({ type: 'success', text: t.saved(name) });
        return;
      }
      const saved = variantOf(result.item, variant);
      const outcome = saved?.pending?.test.status;
      const base = dialogRef.current ?? testDialog(result.item, variant, 'save', draft);
      if (base === undefined) return;
      if (outcome === 'accepted')
        showDialog({ ...base, view: 'accepted', first, sentTo: result.test_send_phone_masked });
      else if (outcome === 'not_sent_no_verify_phone')
        showDialog({ ...base, view: 'noPhone', first, saved: true });
      else showDialog({ ...base, view: 'failed', first });
    } catch (cause) {
      if (needsStepUpAgain(cause)) {
        stepUp.ask({
          operation: t.drawer.operation(displayName(code, variant)),
          again: true,
          run: (token) => void register(code, variant, draft, test, token),
          onCancel: () => {
            setDrawerBusy(false);
            showDialog(undefined);
          },
        });
        return;
      }
      setDrawerBusy(false);
      const failure = codeOf(cause);
      if (notAccepted(cause)) {
        // Saved as 「测试失败」 all the same, with a new row_version: read again. The drawer stays for
        // 【修改配置】.
        updateDialog({ view: 'failed', first, ...(failure === undefined ? {} : { failure }) });
        reload();
        return;
      }
      showDialog(undefined);
      if (failure === 20001) {
        const fields = fieldsOf(cause);
        const reason = reasonOf(cause);
        const next: DrawerErrors = {};
        if (fields.includes('sign_name')) next.sign_name = t.errors.signInvalid;
        if (fields.includes('template_code')) next.template_code = t.errors.templateInvalid;
        if (fields.includes('template_type')) next.template_type = t.errors.typeInvalid;
        if (fields.includes('preview_text')) {
          const words = forbiddenWordsOf(fields);
          next.preview_text =
            reason === 'notify_preview_vars_mismatch'
              ? t.errors.previewVarsMismatch
              : reason === 'notify_code_ttl_mismatch'
                ? t.errors.previewTtlMismatch
                : words.length > 0
                  ? t.errors.previewForbidden(words)
                  : t.errors.previewInvalid;
        }
        setFieldErrors(next);
        if (Object.keys(next).length === 0)
          setDrawerNotice({
            type: 'error',
            text:
              fields.includes('code') && reason === 'notify_channel_locked'
                ? t.errors.codeLocked
                : t.errors.invalid,
          });
      } else if (failure === 20902) conflict(true);
      else if (failure === 10403) setDrawerNotice({ type: 'error', text: t.errors.forbidden });
      else if (writeOutcomeUnknown(cause))
        setDrawerNotice({ type: 'warning', text: t.errors.unknown, reload: true });
      else
        setDrawerNotice({
          type: 'error',
          text: t.errors.refused(serverMessage(cause) ?? t.refusedNoReason),
        });
    }
  };

  /** The test-send dialog for what the drawer holds, else for the saved new configuration. */
  const testDialog = (
    item: ChannelItem,
    variant: string,
    source: TestDialog['source'],
    draft?: RegisterDraft,
  ): TestDialog | undefined => {
    const row = variantOf(item, variant);
    const fresh = draft ?? row?.pending;
    if (row === undefined || fresh === undefined || fresh === null) return undefined;
    return {
      code: item.code,
      variant,
      view: 'confirm',
      source,
      first: row.active === null,
      fresh: { sign_name: fresh.sign_name, template_code: fresh.template_code },
      current: row.active,
      variables: row.variables,
      fundBlocked: fundBlocked(item),
    };
  };

  const save = (draft: RegisterDraft, test: boolean) => {
    if (editing === undefined) return;
    const { code, variant } = editing;
    const ask = () =>
      stepUp.ask({
        operation: t.drawer.operation(displayName(code, variant)),
        confirmed: true,
        run: (token) => void register(code, variant, draft, test, token),
        onCancel: () => showDialog(undefined),
      });
    if (test && phone === undefined) {
      // Whether an SMS would go out is unknown, so the confirmation cannot be skipped.
      setDrawerNotice({
        type: phoneUnread ? 'error' : 'warning',
        text: phoneUnread ? t.test.phoneUnread : t.test.phoneReading,
      });
      return;
    }
    const item = current(code);
    if (!test || phone === null || item === undefined) {
      // Without a verify phone it is still saved as 「待测试」, unsent (D10-339 ⑤).
      ask();
      return;
    }
    const next = testDialog(item, variant, 'save', draft);
    if (next === undefined) return;
    showDialog(next);
  };

  // ---- test send (POST …/sms/pending/test) ----

  const retest = async (code: string, variant: string, stepUpToken: string): Promise<void> => {
    const item = current(code);
    if (item === undefined) return;
    const body: RetestRequest = { row_version: item.row_version };
    try {
      const result = await call<SmsResult>({
        url: retestUrl(code),
        method: 'post',
        query: { variant },
        payload: body,
        stepUpToken,
      });
      apply(result.item);
      const outcome = variantOf(result.item, variant)?.pending?.test.status;
      if (outcome === 'accepted')
        updateDialog({ view: 'accepted', sentTo: result.test_send_phone_masked });
      else updateDialog({ view: 'failed' });
    } catch (cause) {
      if (needsStepUpAgain(cause)) {
        stepUp.ask({
          operation: t.retestOperation(displayName(code, variant)),
          again: true,
          run: (token) => void retest(code, variant, token),
          onCancel: () => showDialog(undefined),
        });
        return;
      }
      const failure = codeOf(cause);
      if (failure === 10003) {
        // verify_phone_missing: no further step-up, the dialog says to register a phone.
        updateDialog({ view: 'noPhone', saved: false });
        return;
      }
      if (notAccepted(cause)) {
        updateDialog({ view: 'failed', ...(failure === undefined ? {} : { failure }) });
        reload();
        return;
      }
      if (failure === 20902) {
        showDialog(undefined);
        conflict(false);
      } else if (failure === 20001) {
        showDialog(undefined);
        notify({ type: 'error', text: t.test.refused });
        reload(() => notify({ type: 'error', text: t.test.refusedStale }));
      } else if (failure !== 10403 && writeOutcomeUnknown(cause)) {
        showDialog(undefined);
        notify({ type: 'warning', text: t.test.unknown, reload: true });
      } else
        updateDialog({
          view: 'confirm',
          refusal:
            failure === 10403
              ? t.forbiddenWrite
              : t.test.rejected(serverMessage(cause) ?? t.refusedNoReason),
        });
    }
  };

  const startTest = (code: string, variant: string) => {
    const item = current(code);
    if (item === undefined) return;
    const next = testDialog(item, variant, 'row');
    if (next === undefined) return;
    if (phone === undefined) {
      notify({
        type: phoneUnread ? 'error' : 'warning',
        text: phoneUnread ? t.test.phoneUnread : t.test.phoneReading,
      });
      return;
    }
    // Known to have no verify phone: the dialog says so at once, nothing is sent.
    showDialog(phone === null ? { ...next, view: 'noPhone', saved: false } : next);
  };

  /** What the drawer held on 【保存】; written once 【发送测试短信】 is confirmed. */
  const savingDraft = useRef<RegisterDraft | undefined>(undefined);

  const send = () => {
    const open = dialogRef.current;
    if (open === undefined || open.view !== 'confirm') return;
    const { code, variant } = open;
    stepUp.ask({
      operation:
        open.source === 'save'
          ? t.drawer.operation(displayName(code, variant))
          : t.retestOperation(displayName(code, variant)),
      confirmed: true,
      run: (token) => {
        updateDialog({ view: 'busy', refusal: undefined });
        if (open.source === 'save') {
          const pendingDraft = savingDraft.current;
          if (pendingDraft !== undefined) void register(code, variant, pendingDraft, true, token);
        } else void retest(code, variant, token);
      },
    });
  };

  // ---- enable the new configuration (POST …/sms/pending/enable) ----

  const enable = async (
    code: string,
    variant: string,
    from: EnableFrom,
    stepUpToken: string,
  ): Promise<void> => {
    const item = current(code);
    if (item === undefined) return;
    const body: EnableRequest = { row_version: item.row_version };
    const name = displayName(code, variant);
    // From a row, another row's drawer or dialog may be open by the time the answer arrives.
    const fromRow = from === 'row';
    if (!fromRow) setDrawerBusy(true);
    setBusyRow(`${code}/${variant}`);
    setDrawerNotice(undefined);
    updateDialog({ refusal: undefined });
    try {
      const result = await call<ChannelItem>({
        url: enableUrl(code),
        method: 'post',
        query: { variant },
        payload: body,
        stepUpToken,
      });
      apply(result);
      if (!fromRow) {
        showDialog(undefined);
        closeDrawer();
      }
      setBusyRow(undefined);
      notify({ type: 'success', text: t.enabled(name) });
    } catch (cause) {
      if (needsStepUpAgain(cause)) {
        stepUp.ask({
          operation: t.enableOperation(displayName(code, variant)),
          again: true,
          run: (token) => void enable(code, variant, from, token),
          onCancel: () => {
            if (!fromRow) setDrawerBusy(false);
            setBusyRow(undefined);
          },
        });
        return;
      }
      if (!fromRow) setDrawerBusy(false);
      setBusyRow(undefined);
      const inDrawer = from === 'drawer';
      const say = inDrawer ? setDrawerNotice : notify;
      const failure = codeOf(cause);
      if (failure === 20902) {
        if (!fromRow) showDialog(undefined);
        conflict(inDrawer);
      } else if (failure === 20001) {
        if (!fromRow) showDialog(undefined);
        say({ type: 'error', text: t.enableRefused });
        reload(() => say({ type: 'error', text: t.enableRefusedStale }));
      } else if (failure !== 10403 && writeOutcomeUnknown(cause)) {
        if (!fromRow) showDialog(undefined);
        say({ type: 'warning', text: t.enableUnknown, reload: true });
      } else {
        const text =
          failure === 10403
            ? t.forbiddenWrite
            : t.enableRejected(serverMessage(cause) ?? t.refusedNoReason);
        if (from !== 'dialog') say({ type: 'error', text });
        else updateDialog({ refusal: text });
      }
    }
  };

  const startEnable = (code: string, variant: string, from: EnableFrom) => {
    const item = current(code);
    const next = item === undefined ? undefined : variantOf(item, variant)?.pending;
    stepUp.ask({
      operation: t.enableOperation(displayName(code, variant)),
      ...(next === undefined || next === null
        ? {}
        : { details: t.enableDetails(t.signedCode(next.sign_name, next.template_code)) }),
      run: (token) => void enable(code, variant, from, token),
    });
  };

  // ---- discard the new configuration (DELETE …/sms/pending, no step-up) ----

  const discard = async (code: string, variant: string): Promise<void> => {
    const item = current(code);
    if (item === undefined) return;
    try {
      const result = await call<ChannelItem>({
        url: pendingUrl(code),
        method: 'delete',
        query: { variant, row_version: String(item.row_version) },
      });
      apply(result);
      notify({ type: 'success', text: t.discarded(displayName(code, variant)) });
    } catch (cause) {
      if (codeOf(cause) === 20902) conflict(false);
      else if (codeOf(cause) === 10403) notify({ type: 'error', text: t.forbiddenWrite });
      else if (writeOutcomeUnknown(cause))
        notify({ type: 'warning', text: t.discardUnknown, reload: true });
      else
        notify({
          type: 'error',
          text: t.discardRefused(serverMessage(cause) ?? t.refusedNoReason),
        });
    }
  };

  const onFocused = useCallback(() => setFocus(undefined), []);

  let body: ReactElement;
  if (status === 'forbidden')
    body = (
      <Card>
        <Forbidden name={t.title} />
      </Card>
    );
  else if (status === 'loading')
    body = (
      <Card>
        <Flex aria-busy="true" align="center" justify="center" gap={8} style={{ minHeight: 160 }}>
          <DelayedSpin />
          <Typography.Text type="secondary">{t.loading}</Typography.Text>
        </Flex>
      </Card>
    );
  else if (status === 'failed')
    body = (
      <Card>
        <ListFailed
          name={t.title}
          onRetry={() => {
            setStatus('loading');
            void load(true);
          }}
        />
      </Card>
    );
  else
    body = (
      <Tabs
        activeKey={tab}
        destroyOnHidden
        onChange={(key) => {
          setFocus(undefined);
          setTab(tabOf(key));
        }}
        items={[
          {
            key: 'channels',
            label: t.tabs.channels,
            children: (
              <ChannelsTab
                items={items}
                current={current}
                stepUp={stepUp}
                canWrite={canWrite}
                switchPlanned={switchPlanned}
                onItem={apply}
                onReload={reload}
                notify={notify}
                onGoSms={(code) => {
                  setFocus(code);
                  setTab('sms');
                }}
              />
            ),
          },
          {
            key: 'sms',
            label: t.tabs.sms,
            children: (
              <SmsTab
                items={items}
                canWrite={canWrite}
                canFund={canFund}
                busyRow={busyRow}
                focus={focus}
                onFocused={onFocused}
                onEnable={(code, variant) => startEnable(code, variant, 'row')}
                onEdit={(code, variant) => openDrawer(code, variant)}
                onTest={startTest}
                onDiscard={(code, variant) => void discard(code, variant)}
              />
            ),
          },
          {
            key: 'logs',
            label: t.tabs.logs,
            children: (
              <SendLogsTab
                items={items}
                canRead={canWrite}
                linkUser={linkUser}
                restoreScroll={openedOn === 'logs'}
                clock={clock}
              />
            ),
          },
        ]}
      />
    );

  const editItem = editing === undefined ? undefined : items.find((i) => i.code === editing.code);
  const editRow =
    editing === undefined || editItem === undefined
      ? undefined
      : variantOf(editItem, editing.variant);

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader title={t.title} />
      {notice === undefined ? null : (
        <NoticeBar
          notice={notice}
          reloading={reloading}
          onReload={reloadNow}
          onClose={() => setNotice(undefined)}
        />
      )}
      {body}
      {canWrite && editing !== undefined && editItem !== undefined && editRow !== undefined ? (
        <SmsDrawer
          key={`${editing.code}/${editing.variant}`}
          item={editItem}
          row={editRow}
          readOnly={fundBlocked(editItem)}
          busy={drawerBusy}
          errors={fieldErrors}
          notice={
            drawerNotice === undefined ? null : (
              <NoticeBar notice={drawerNotice} reloading={reloading} onReload={reloadNow} />
            )
          }
          draft={editing.draft}
          onErrors={setFieldErrors}
          onSave={(draft, test) => {
            savingDraft.current = draft;
            setEditing({ ...editing, draft });
            save(draft, test);
          }}
          onEnable={() => startEnable(editing.code, editing.variant, 'drawer')}
          onClose={closeDrawer}
        />
      ) : null}
      {/* Not drawn under the step-up dialog: under test antd gives every Modal title the same id,
          and the step-up dialog would lose its name to this one. */}
      {dialog === undefined || stepUp.open ? null : (
        <TestSendModal
          dialog={dialog}
          phone={phone ?? null}
          enabling={drawerBusy && dialog.view === 'accepted'}
          onSend={send}
          onClose={() => {
            const open = dialogRef.current;
            showDialog(undefined);
            // Leaving a test that was not accepted leaves the drawer too.
            if (open?.view === 'failed') closeDrawer();
          }}
          onEnable={() => {
            const open = dialogRef.current;
            if (open !== undefined) startEnable(open.code, open.variant, 'dialog');
          }}
          onRevise={() => {
            const open = dialogRef.current;
            showDialog(undefined);
            if (open !== undefined && editing === undefined) openDrawer(open.code, open.variant);
          }}
        />
      )}
      {stepUp.modal}
    </Flex>
  );
}
