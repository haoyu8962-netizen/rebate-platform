// Editor of one platform and channel (adminGetAppVersion / adminSaveAppVersion). It reads that row
// only; 30701 means there is none yet and the save creates it (expected_row_version null). A save
// replaces the whole row. The totp code is asked first only when the save raises the minimum
// version; on 10003 the same body is sent once more after verifying. Whether the stores are good
// enough is the server's answer: a failing default store is a field error, other lagging stores
// ([confirmed_stores]) are listed in one dialog and confirmed together. 20902 reads the row again.
// An unknown result is never resent; 【读取最新内容】 tells whether it was saved. The form is locked
// during both reads, because their answer replaces what is typed.
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  DeleteOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import { useDataProvider } from '@refinedev/core';
import {
  Alert,
  AutoComplete,
  Button,
  Card,
  Descriptions,
  Flex,
  Form,
  Input,
  Modal,
  Select,
  Typography,
} from 'antd';
import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from 'react';
import type { Schema } from '@couli/contracts-ts';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { PageHeader } from '../../components/page-header/index.ts';
import { StepUpModal, type StepUpResult } from '../../components/step-up/index.ts';
import { useUnsavedFlag } from '../../components/unsaved/index.ts';
import type { AccessControl } from '../../providers/access-control/index.ts';
import { AdminApiError } from '../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../providers/data/write-outcome.ts';
import { appVersionsTexts as t } from '../../texts/app-versions.ts';
import {
  PERMISSION,
  RAISE_OPERATION,
  STEP_UP_URL,
  changedCount,
  codeLabel,
  codeOf,
  draftOf,
  draftChanged,
  fieldNameOf,
  fieldsOf,
  laggingStores,
  newListingId,
  raisesMinimum,
  requestOf,
  rowUrl,
  savedStores,
  serverMessage,
  targetLabel,
  tierOf,
  unknownStore,
  type AppVersionRow,
  type ChannelCode,
  type Draft,
  type EditablePlatform,
  type FieldName,
  type ListingDraft,
  type SaveRequest,
} from './model.ts';

export interface AppVersionEditorProps {
  readonly access: AccessControl;
  readonly platform: EditablePlatform;
  readonly channel: ChannelCode;
  /** Opened inside the page: 【返回列表】. */
  readonly onBack?: () => void;
  /** Saved, with the row of the answer. Without it the editor stays and shows that row. */
  readonly onSaved?: (row: AppVersionRow) => void;
}

type Load =
  | { readonly status: 'loading' }
  | { readonly status: 'failed' }
  | { readonly status: 'forbidden' }
  | { readonly status: 'ready'; readonly row: AppVersionRow | undefined };

/** All cards share three columns, so their fields line up. */
const COLUMNS = {
  display: 'grid',
  gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
  columnGap: 'var(--space-4)',
} as const;
const FOOTER = {
  position: 'sticky',
  bottom: 'calc(-1 * var(--space-6))',
  zIndex: 1,
  borderRadius: 0,
  borderBlockStart: '1px solid var(--color-border-subtle)',
} as const;
/** Store rows: code, listed version, buttons; also under their column names. */
const STORE_COLUMNS = {
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 280px) minmax(0, 200px) auto auto',
  justifyContent: 'start',
  alignItems: 'center',
  gap: 'var(--space-2)',
} as const;

type Errors = Partial<Record<FieldName, string>>;
interface Notice {
  readonly type: 'error' | 'success' | 'warning' | 'info';
  readonly text: string;
  /** Offers 【读取最新内容】. */
  readonly check?: boolean;
}

interface StepUpAsk {
  readonly tier: 'totp' | 'sms';
  readonly details: readonly string[];
  readonly run: (token: string) => void;
}

interface Confirm {
  readonly body: SaveRequest;
  readonly stores: readonly { store: string; listed: string }[];
  readonly token: string | undefined;
}

export function AppVersionEditor({
  access,
  platform,
  channel,
  onBack,
  onSaved,
}: AppVersionEditorProps): ReactElement {
  const getProvider = useDataProvider();
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [draft, setDraft] = useState<Draft>(() => draftOf(undefined));
  const [errors, setErrors] = useState<Errors>({});
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);
  /** The row is being read again: on 【读取最新内容】, or after 20902. */
  const [reading, setReading] = useState<'check' | 'conflict'>();
  /** The store row being typed in: its code is judged once the field is left. */
  const [typing, setTyping] = useState<number>();
  const [stepUp, setStepUp] = useState<StepUpAsk>();
  const [confirm, setConfirm] = useState<Confirm>();
  const alive = useRef(true);
  const attempt = useRef(0);
  const ids = {
    platform: useId(),
    channel: useId(),
    latest: useId(),
    minimum: useId(),
    recommended: useId(),
    defaultStore: useId(),
    title: useId(),
    notes: useId(),
    storeUrl: useId(),
    stores: useId(),
  };
  const target = targetLabel(platform, channel);
  const url = rowUrl(platform, channel);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** Reads the row; `keepNotice` after 20902, when the form and the notice stay until it answers. */
  const read = useCallback(
    (keepNotice: boolean): Promise<void> => {
      attempt.current += 1;
      const current = attempt.current;
      const call = getProvider().custom;
      if (call === undefined) return Promise.reject(new Error('Missing custom data provider'));
      const stale = (): boolean => !alive.current || current !== attempt.current;
      return call<AppVersionRow>({ url, method: 'get' }).then(
        (response) => {
          if (stale()) return;
          setReading(undefined);
          setDraft(draftOf(response.data));
          setErrors({});
          setLoad({ status: 'ready', row: response.data });
        },
        (cause: unknown) => {
          if (stale()) return;
          setReading(undefined);
          const code = codeOf(cause);
          if (code === 30701) {
            setDraft(draftOf(undefined));
            setErrors({});
            setLoad({ status: 'ready', row: undefined });
          } else if (keepNotice) {
            setNotice({ type: 'error', text: `${t.errors.conflict}${t.errors.reloadFailed}` });
          } else {
            setLoad({ status: code === 10403 ? 'forbidden' : 'failed' });
          }
        },
      );
    },
    [getProvider, url],
  );

  useEffect(() => {
    void read(false);
  }, [read]);

  const original = load.status === 'ready' ? load.row : undefined;

  /** After an unknown result: has the row changed? What was typed stays when it has not. */
  const check = async (): Promise<void> => {
    const call = getProvider().custom;
    if (call === undefined) return;
    attempt.current += 1;
    const current = attempt.current;
    setReading('check');
    let row: AppVersionRow | undefined;
    let failed = false;
    try {
      row = (await call<AppVersionRow>({ url, method: 'get' })).data;
    } catch (cause) {
      failed = codeOf(cause) !== 30701;
    }
    if (!alive.current || current !== attempt.current) return;
    setReading(undefined);
    if (failed) setNotice({ type: 'error', text: t.errors.reloadFailed, check: true });
    else if (row === undefined || row.row_version === original?.row_version)
      setNotice({ type: 'warning', text: t.errors.unchanged, check: true });
    else {
      setDraft(draftOf(row));
      setLoad({ status: 'ready', row });
      setNotice({ type: 'info', text: t.errors.reloaded });
    }
  };

  // Compared with the row read, or with an empty form when there is none yet.
  const dirty = load.status === 'ready' && draftChanged(draft, original);
  useUnsavedFlag(dirty);
  // The form is longer than the screen: bring the first field the server refused into view.
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Object.keys(errors).length === 0) return;
    const first = form.current?.querySelector('[data-refused]');
    if (typeof first?.scrollIntoView === 'function') first.scrollIntoView({ block: 'center' });
  }, [errors]);
  const [leaveModal, leaveHolder] = Modal.useModal();
  useEffect(() => {
    if (!dirty) return;
    const hold = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', hold);
    return () => window.removeEventListener('beforeunload', hold);
  }, [dirty]);
  const back = (): void => {
    if (onBack === undefined) return;
    if (!dirty) {
      onBack();
      return;
    }
    void leaveModal.confirm({
      title: t.leave.title,
      content: t.leave.content,
      okText: t.leave.ok,
      cancelText: t.leave.cancel,
      // F1-08cy: staying is the primary button and has the focus.
      autoFocusButton: 'cancel',
      okButtonProps: { danger: true, type: 'default' },
      cancelButtonProps: { type: 'primary' },
      onOk: onBack,
    });
  };
  const stepUpTier = (cause?: unknown): 'totp' | 'sms' => {
    // AdminStepUpTier also lists sudo / strict (CT-24zzv); the access snapshot only yields totp / sms.
    const tier: Schema<'AdminStepUpTier'> =
      tierOf(cause) ?? access.stepUpTier(PERMISSION, RAISE_OPERATION) ?? 'totp';
    return tier === 'sms' ? 'sms' : 'totp';
  };

  const verify = async (code: string): Promise<StepUpResult> => {
    const call = getProvider().custom;
    if (call === undefined || stepUp === undefined) return { ok: false, code: 0 };
    const payload: Schema<'AdminStepUpRequest'> = { tier: stepUp.tier, code };
    try {
      const response = await call<Schema<'AdminStepUpResponse'>['data']>({
        url: STEP_UP_URL,
        method: 'post',
        payload,
      });
      return { ok: true, stepUpToken: response.data.step_up_token };
    } catch (cause) {
      if (cause instanceof AdminApiError)
        return cause.retryAfterSeconds === undefined
          ? { ok: false, code: cause.code }
          : { ok: false, code: cause.code, retryAfterSeconds: cause.retryAfterSeconds };
      return { ok: false, code: 0 };
    }
  };

  /** One PUT. `verified`: its token was obtained for it, so another 10003 only shows a notice. */
  const put = async (
    body: SaveRequest,
    token: string | undefined,
    verified: boolean,
  ): Promise<void> => {
    if (!alive.current) return;
    setBusy(true);
    setNotice(undefined);
    setErrors({});
    const call = getProvider().custom;
    try {
      if (call === undefined) throw new Error('Missing custom data provider');
      const response = await call<AppVersionRow>({
        url,
        method: 'put',
        payload: body,
        ...(token === undefined ? {} : { meta: { stepUpToken: token } }),
      });
      if (!alive.current) return;
      setBusy(false);
      if (onSaved !== undefined) {
        onSaved(response.data);
        return;
      }
      setDraft(draftOf(response.data));
      setLoad({ status: 'ready', row: response.data });
      setNotice({ type: 'success', text: t.savedNotice(target) });
    } catch (cause) {
      if (!alive.current) return;
      setBusy(false);
      const code = codeOf(cause);
      if (code === 10003) {
        if (verified) {
          setNotice({ type: 'error', text: t.errors.stepUpFailed });
          return;
        }
        setBusy(true);
        setStepUp({
          tier: stepUpTier(cause),
          details: [t.editor.stepUpAgain],
          run: (next) => void put(body, next, next !== ''),
        });
        return;
      }
      if (code === 20001) {
        const named = fieldsOf(cause).map(fieldNameOf);
        const next: Errors = {};
        for (const name of named)
          if (name !== undefined && name !== 'confirmed_stores') next[name] = t.errors[name];
        const onlyStores = named.includes('confirmed_stores') && Object.keys(next).length === 0;
        if (onlyStores) {
          const stores = body.confirmed_stores.length === 0 ? laggingStores(body) : [];
          if (stores.length > 0) {
            setConfirm({ body, stores, token });
            return;
          }
          setNotice({ type: 'error', text: t.errors.storesUnconfirmed });
          return;
        }
        setErrors(next);
        setNotice({
          type: 'error',
          text: Object.keys(next).length === 0 ? t.errors.invalid : t.errors.marked,
        });
        return;
      }
      if (code === 20902) {
        setNotice({ type: 'error', text: t.errors.conflict });
        setReading('conflict');
        void read(true);
        return;
      }
      if (code === 10403) setNotice({ type: 'error', text: t.errors.noPermission });
      else if (writeOutcomeUnknown(cause))
        setNotice({ type: 'warning', text: t.errors.unknown, check: true });
      else
        setNotice({
          type: 'error',
          text: t.errors.refused(serverMessage(cause) ?? t.errors.refusedNoReason),
        });
    }
  };

  const save = (): void => {
    if (busy || load.status !== 'ready') return;
    const body = requestOf(draft, original);
    setNotice(undefined);
    setErrors({});
    if (raisesMinimum(original?.min_supported_version, body.min_supported_version)) {
      setBusy(true);
      setStepUp({
        tier: stepUpTier(),
        details: [
          t.editor.stepUpDetail(
            original?.min_supported_version ?? t.dash,
            body.min_supported_version ?? t.dash,
          ),
          t.editor.stepUpImpact(body.min_supported_version ?? t.dash),
        ],
        // Empty: step-up was waived, no code was asked; a 10003 then still asks for one.
        run: (token) => void put(body, token, token !== ''),
      });
      return;
    }
    void put(body, undefined, false);
  };

  const closeStepUp = (): void => {
    setStepUp(undefined);
    setBusy(false);
  };
  const onVerified = (token: string): void => {
    const current = stepUp;
    setStepUp(undefined);
    current?.run(token);
  };

  const confirmStores = (): void => {
    const current = confirm;
    setConfirm(undefined);
    if (current === undefined) return;
    // Sent once more with all of them, and with the token of this save if it had one.
    void put(
      { ...current.body, confirmed_stores: current.stores.map((item) => item.store) },
      current.token,
      false,
    );
  };

  const set = (patch: Partial<Draft>): void => setDraft((previous) => ({ ...previous, ...patch }));
  const setListing = (id: number, patch: Partial<ListingDraft>): void =>
    setDraft((previous) => ({
      ...previous,
      listings: previous.listings.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    }));
  const move = (index: number, delta: -1 | 1): void =>
    setDraft((previous) => {
      const listings = [...previous.listings];
      const other = index + delta;
      if (other < 0 || other >= listings.length) return previous;
      [listings[index], listings[other]] = [listings[other]!, listings[index]!];
      return { ...previous, listings };
    });
  const remove = (id: number): void =>
    setDraft((previous) => ({
      ...previous,
      listings: previous.listings.filter((item) => item.id !== id),
    }));
  const add = (): void =>
    setDraft((previous) => ({
      ...previous,
      listings: [...previous.listings, { id: newListingId(), store: '', listed: '' }],
    }));

  const header = (
    <PageHeader
      title={
        load.status === 'ready' && original === undefined
          ? t.editor.newTitle(target)
          : t.editor.title(target)
      }
      back={onBack === undefined ? undefined : { label: t.editor.back, onClick: back }}
    />
  );

  if (load.status !== 'ready')
    return (
      <Flex vertical gap={16}>
        {header}
        <Card>
          {load.status === 'loading' ? (
            <FirstLoad rows={8} />
          ) : load.status === 'forbidden' ? (
            <Forbidden name={t.title} />
          ) : (
            <ListFailed
              name={t.object}
              onRetry={() => {
                setLoad({ status: 'loading' });
                void read(false);
              }}
            />
          )}
        </Card>
      </Flex>
    );

  const status = (name: FieldName) =>
    errors[name] === undefined
      ? {}
      : { validateStatus: 'error' as const, help: errors[name], 'data-refused': true };
  const storeOptions = [
    ...new Set(
      [...draft.listings.map((item) => item.store), draft.defaultStore].filter((s) => s !== ''),
    ),
  ].map((store) => ({ value: store, label: codeLabel('app_store', store) }));
  const suggestions = savedStores(original)
    .filter((store) => !draft.listings.some((item) => item.store === store))
    .map((store) => ({
      value: store,
      label: t.editor.storeOption(codeLabel('app_store', store), store),
    }));
  const changes = changedCount(draft, original);
  const locked = reading !== undefined;

  return (
    <Flex vertical gap={16}>
      {header}
      {leaveHolder}
      {original === undefined ? <Alert type="info" showIcon message={t.editor.missing} /> : null}
      <Flex vertical gap={16} ref={form}>
        <Form layout="vertical" component={false} disabled={locked}>
          <Card title={t.editor.versionSection}>
            <div style={COLUMNS}>
              <Form.Item label={t.editor.platform} htmlFor={ids.platform} {...status('platform')}>
                <Input
                  id={ids.platform}
                  value={codeLabel('client_platform', platform)}
                  title={platform}
                  variant="filled"
                  readOnly
                />
              </Form.Item>
              <Form.Item label={t.editor.channel} htmlFor={ids.channel} {...status('channel')}>
                <Input
                  id={ids.channel}
                  value={codeLabel('install_channel', channel)}
                  title={channel}
                  variant="filled"
                  readOnly
                />
              </Form.Item>
            </div>
            <div style={COLUMNS}>
              <Form.Item
                label={t.editor.latest}
                htmlFor={ids.latest}
                required
                style={{ marginBottom: 0 }}
                {...status('latest_version')}
              >
                <Input
                  id={ids.latest}
                  value={draft.latest}
                  placeholder="x.y.z"
                  onChange={(event) => set({ latest: event.target.value })}
                />
              </Form.Item>
              <Form.Item
                label={t.editor.minimum}
                htmlFor={ids.minimum}
                extra={t.editor.minimumHint}
                style={{ marginBottom: 0 }}
                {...status('min_supported_version')}
              >
                <Input
                  id={ids.minimum}
                  value={draft.minimum}
                  placeholder="x.y.z"
                  onChange={(event) => set({ minimum: event.target.value })}
                />
              </Form.Item>
              <Form.Item
                label={t.editor.recommended}
                htmlFor={ids.recommended}
                style={{ marginBottom: 0 }}
                {...status('recommended_version')}
              >
                <Input
                  id={ids.recommended}
                  value={draft.recommended}
                  placeholder="x.y.z"
                  onChange={(event) => set({ recommended: event.target.value })}
                />
              </Form.Item>
            </div>
          </Card>
          <Card title={t.editor.storeSection}>
            <Flex vertical gap={24}>
              <Flex
                vertical
                gap={8}
                role="group"
                aria-labelledby={ids.stores}
                {...(errors.store_listings === undefined ? {} : { 'data-refused': true })}
              >
                <Typography.Text id={ids.stores} strong>
                  {t.editor.stores}
                </Typography.Text>
                {errors.store_listings === undefined ? null : (
                  <Typography.Text type="danger" role="alert">
                    {errors.store_listings}
                  </Typography.Text>
                )}
                {draft.listings.length === 0 ? (
                  <Typography.Text type="secondary">{t.editor.noStores}</Typography.Text>
                ) : (
                  <div style={STORE_COLUMNS}>
                    <Typography.Text type="secondary">{t.editor.storeColumn}</Typography.Text>
                    <Typography.Text type="secondary">{t.editor.listedColumn}</Typography.Text>
                  </div>
                )}
                {draft.listings.map((listing, index) => {
                  const n = index + 1;
                  const name = t.editor.rowName(listing.store, n);
                  const odd = typing !== listing.id && unknownStore(listing.store, original);
                  return (
                    <div key={listing.id} style={STORE_COLUMNS}>
                      <AutoComplete
                        value={listing.store}
                        options={suggestions}
                        filterOption={(input, option) =>
                          String(option?.label ?? '').includes(input)
                        }
                        onFocus={() => setTyping(listing.id)}
                        onBlur={() => setTyping(undefined)}
                        onChange={(store: string) => setListing(listing.id, { store })}
                      >
                        {/* Its own input: AutoComplete would repeat the name on its box. */}
                        <Input
                          aria-label={t.editor.storeName(n)}
                          {...(odd ? { status: 'warning' as const } : {})}
                        />
                      </AutoComplete>
                      <Input
                        aria-label={t.editor.listedVersion(n)}
                        value={listing.listed}
                        placeholder={t.editor.listedPlaceholder}
                        onChange={(event) => setListing(listing.id, { listed: event.target.value })}
                      />
                      <Flex>
                        <Button
                          type="text"
                          icon={<ArrowUpOutlined aria-hidden />}
                          aria-label={t.editor.moveUp(name)}
                          disabled={locked || index === 0}
                          onClick={() => move(index, -1)}
                        />
                        <Button
                          type="text"
                          icon={<ArrowDownOutlined aria-hidden />}
                          aria-label={t.editor.moveDown(name)}
                          disabled={locked || index === draft.listings.length - 1}
                          onClick={() => move(index, 1)}
                        />
                        <Button
                          type="text"
                          danger
                          icon={<DeleteOutlined aria-hidden />}
                          aria-label={t.editor.remove(name)}
                          onClick={() => remove(listing.id)}
                        />
                      </Flex>
                      {/* In the row, not below: a new line would move the button being pressed. */}
                      {odd ? (
                        <Typography.Text type="warning">{t.editor.unknownStore}</Typography.Text>
                      ) : null}
                    </div>
                  );
                })}
                <div>
                  <Button icon={<PlusOutlined aria-hidden />} onClick={add}>
                    {t.editor.addStore}
                  </Button>
                </div>
              </Flex>
              <div style={COLUMNS}>
                <Form.Item
                  label={t.editor.defaultStore}
                  htmlFor={ids.defaultStore}
                  required
                  style={{ marginBottom: 0 }}
                  {...status('default_store')}
                >
                  <Select
                    id={ids.defaultStore}
                    virtual={false}
                    value={draft.defaultStore === '' ? null : draft.defaultStore}
                    disabled={locked || storeOptions.length === 0}
                    placeholder={
                      storeOptions.length === 0
                        ? t.editor.noDefaultStore
                        : t.editor.defaultStorePlaceholder
                    }
                    options={storeOptions}
                    onChange={(value: string) => set({ defaultStore: value })}
                  />
                </Form.Item>
                <Form.Item
                  label={t.editor.storeUrl}
                  htmlFor={ids.storeUrl}
                  required
                  extra={t.editor.storeUrlHint}
                  style={{ gridColumn: 'span 2', marginBottom: 0 }}
                  {...status('store_url')}
                >
                  <Input
                    id={ids.storeUrl}
                    value={draft.storeUrl}
                    placeholder="https://"
                    onChange={(event) => set({ storeUrl: event.target.value })}
                  />
                </Form.Item>
              </div>
            </Flex>
          </Card>
          <Card title={t.editor.copySection}>
            <Form.Item label={t.editor.updateTitle} htmlFor={ids.title} {...status('update_title')}>
              <Input
                id={ids.title}
                value={draft.title}
                maxLength={100}
                showCount
                onChange={(event) => set({ title: event.target.value })}
              />
            </Form.Item>
            <Form.Item label={t.editor.updateNotes} htmlFor={ids.notes} {...status('update_notes')}>
              <Input.TextArea
                id={ids.notes}
                value={draft.notes}
                rows={4}
                maxLength={2000}
                showCount
                onChange={(event) => set({ notes: event.target.value })}
              />
            </Form.Item>
          </Card>
        </Form>
      </Flex>
      {/* The content area has padding below; without the offset the form shows under the bar. */}
      <Card style={FOOTER} size="small">
        <Flex vertical gap={12}>
          {notice === undefined ? null : (
            <Alert
              type={notice.type}
              showIcon
              message={notice.text}
              action={
                notice.check === true ? (
                  <Button size="small" disabled={reading === 'check'} onClick={() => void check()}>
                    {t.errors.reload}
                  </Button>
                ) : undefined
              }
            />
          )}
          <Flex align="center" justify="end" gap={8}>
            {changes === 0 ? null : (
              <Typography.Text type="secondary" style={{ marginInlineEnd: 'auto' }}>
                {t.editor.changed(changes)}
              </Typography.Text>
            )}
            {onBack === undefined ? null : (
              <Button autoInsertSpace={false} onClick={back}>
                {t.editor.leave}
              </Button>
            )}
            <Button
              type="primary"
              autoInsertSpace={false}
              disabled={busy || reading === 'check'}
              aria-busy={busy || undefined}
              onClick={save}
            >
              {t.editor.save}
            </Button>
          </Flex>
        </Flex>
      </Card>
      <StepUpModal
        open={stepUp !== undefined}
        tier={stepUp?.tier ?? 'totp'}
        operation={t.editor.stepUpOperation(target)}
        details={stepUp?.details ?? []}
        onSubmit={verify}
        onClose={closeStepUp}
        onVerified={onVerified}
      />
      {confirm === undefined ? null : (
        <Modal
          {...DIALOG_PROPS}
          open
          width={DIALOG.form}
          styles={{ body: DIALOG_BODY }}
          title={t.confirm.title(confirm.stores.length)}
          destroyOnHidden
          onCancel={() => setConfirm(undefined)}
          footer={[
            <Button key="cancel" onClick={() => setConfirm(undefined)}>
              {t.confirm.cancel}
            </Button>,
            <Button key="ok" type="primary" onClick={confirmStores}>
              {t.confirm.ok}
            </Button>,
          ]}
        >
          <Flex vertical gap={16}>
            <Alert type="warning" showIcon message={t.confirm.effect} />
            <Descriptions
              size="small"
              column={1}
              colon={false}
              styles={{ label: { width: 104, flex: 'none' } }}
              items={[
                { key: 'target', label: t.confirm.target, children: target },
                {
                  key: 'minimum',
                  label: t.confirm.minimum,
                  children: confirm.body.min_supported_version ?? t.dash,
                },
                {
                  key: 'stores',
                  label: t.confirm.stores,
                  children: (
                    <Flex vertical gap={4}>
                      {confirm.stores.map((item) => (
                        <span key={item.store}>
                          {t.confirm.line(codeLabel('app_store', item.store), item.listed)}
                        </span>
                      ))}
                    </Flex>
                  ),
                },
              ]}
            />
          </Flex>
        </Modal>
      )}
    </Flex>
  );
}
