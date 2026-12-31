// Adds products to a pool one at a time, from a union search or from a pasted link or token
// (adminAddPoolItem). The settings above apply to every add. Adding a product already in the pool
// overwrites its order and window (and its tags when some are given) and checks it with the union
// again. The drawer stays open for the next product: order and window are kept, tags are cleared so
// that they do not replace those of the next one.
import { Drawer, Flex, Form, Input, Tabs, Typography, theme } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DRAWER, drawerWidth, useDiscard } from '../../components/dialog/index.ts';
import { useUnsavedFlag } from '../../components/unsaved/index.ts';
import { rawCodePointLength } from '../../text-length.ts';
import { poolsTexts } from '../../texts/pools.ts';
import { usePoolsApi } from './api.ts';
import { CandidateSearch } from './CandidateSearch.tsx';
import {
  LINK_MAX,
  NEW_SETTINGS,
  codeOf,
  fieldsOf,
  itemAddOf,
  noErrors,
  refusalText,
  refusedSettings,
  sameSettings,
  settingsErrors,
  wasInserted,
  type ItemAdd,
  type Pool,
  type PoolItem,
  type SettingsErrors,
} from './model.ts';
import { SettingsFields, WriteFooter } from './parts.tsx';
import { useWrite } from './useWrite.ts';

const t = poolsTexts.add;

type Source = 'search' | 'link';

interface Submission {
  readonly body: ItemAdd;
  /** The key of the search row; unknown for a link. */
  readonly productKey: string | undefined;
}

export interface AddDrawerProps {
  readonly pool: Pool;
  /** The keys of the list page shown. */
  readonly listed: ReadonlySet<string>;
  readonly onClose: () => void;
  /** Something was added or changed: says `text` when given and reads the list again. */
  readonly onChanged: (text?: string) => void;
}

export function AddDrawer({ pool, listed, onClose, onChanged }: AddDrawerProps): ReactElement {
  const { token } = theme.useToken();
  const api = usePoolsApi();
  const linkId = useId();
  const [source, setSource] = useState<Source>('search');
  const [settings, setSettings] = useState(NEW_SETTINGS);
  // Settings kept from the last add are not input that closing would lose.
  const [kept, setKept] = useState(NEW_SETTINGS);
  const [errors, setErrors] = useState<SettingsErrors>({});
  const [link, setLink] = useState('');
  const [linkError, setLinkError] = useState<string>();
  const [added, setAdded] = useState<ReadonlySet<string>>(new Set());
  const [adding, setAdding] = useState<string>();

  const write = useWrite<Submission, PoolItem>({
    send: ({ body }) => api.addItem(pool.pool_id, body),
    asksUnion: () => true,
    onDone: (item, { body }) => {
      const next = { ...settings, tags: [] };
      setSettings(next);
      setKept(next);
      if (body.link_text !== undefined) setLink('');
      setAdded((keys) => new Set([...keys, item.product_key]));
      if (item.status !== 'online') {
        onChanged();
        return {
          type: 'warning',
          text: t.notPassed(item.title, item.invalid_reason ?? poolsTexts.action.noReason),
        };
      }
      onChanged(wasInserted(item) ? t.added(item.title) : t.updated(item.title));
      return undefined;
    },
    onRefused: (cause, { body }) => {
      const code = codeOf(cause);
      const text = refusalText(cause);
      if (code === 20001) {
        const refused = refusedSettings(cause);
        const many = body.link_text !== undefined && fieldsOf(cause).includes('link_text');
        setErrors(refused);
        if (many) setLinkError(t.linkMany);
        return many || !noErrors(refused) ? undefined : { type: 'error', text };
      }
      return { type: 'error', text };
    },
  });

  const start = (body: ItemAdd, productKey: string | undefined) => {
    setAdding(productKey);
    write.submit({ body, productKey });
  };
  const settingsReady = (): boolean => {
    const found = settingsErrors(settings);
    setErrors(found);
    return noErrors(found);
  };
  const submitLink = () => {
    const text = link.trim();
    const wrong =
      text === ''
        ? t.linkRequired
        : rawCodePointLength(text) > LINK_MAX
          ? t.linkTooLong
          : undefined;
    setLinkError(wrong);
    if (settingsReady() && wrong === undefined)
      start(itemAddOf({ link_text: text }, settings), undefined);
  };

  const unknown = write.phase === 'unknown';
  const typed = !unknown && (link.trim() !== '' || !sameSettings(settings, kept));
  useUnsavedFlag(typed);
  const check = () => {
    onChanged();
    onClose();
  };
  const discard = useDiscard({
    dirty: typed,
    disabled: write.phase === 'sending',
    text: poolsTexts.close,
    onClose: unknown ? check : onClose,
  });
  const closable = !typed && write.phase !== 'sending';
  const linkErrorId = `${linkId}-error`;

  return (
    <Drawer
      open
      width={drawerWidth(DRAWER.table)}
      title={t.title(pool.name)}
      maskClosable={closable && !unknown}
      keyboard={closable && !unknown}
      onClose={discard.close}
      // The focus starts on the full-screen root: a ring there would only frame the window.
      rootStyle={{ outline: 'none' }}
      styles={{ footer: { paddingBlock: token.paddingSM, paddingInline: token.paddingLG } }}
      footer={
        <WriteFooter
          write={write}
          cancel={discard.button}
          onCheck={check}
          submit={source === 'link' ? { text: t.submit, onClick: submitLink } : undefined}
        />
      }
    >
      <Flex vertical gap={24}>
        <section aria-label={t.settings}>
          <Flex vertical gap={16}>
            <Typography.Text type="secondary">{t.overwrite}</Typography.Text>
            <SettingsFields
              value={settings}
              onChange={(next) => {
                setSettings(next);
                setErrors({});
              }}
              errors={errors}
              disabled={write.locked}
              tagsHint={poolsTexts.settings.tagsAddHint}
            />
          </Flex>
        </section>
        <Tabs
          activeKey={source}
          onChange={(key) => {
            setSource(key === 'link' ? 'link' : 'search');
            write.clearNotice();
          }}
          items={[
            {
              key: 'search',
              label: t.tabs.search,
              disabled: write.locked,
              children: (
                <CandidateSearch
                  inPool={new Set([...listed, ...added])}
                  withTags={settings.tags.length > 0}
                  adding={write.phase === 'sending' ? adding : undefined}
                  disabled={write.locked}
                  onAdd={(candidate) => {
                    if (settingsReady())
                      start(
                        itemAddOf({ item_ref: candidate.item_ref }, settings),
                        candidate.product_key,
                      );
                  }}
                />
              ),
            },
            {
              key: 'link',
              label: t.tabs.link,
              disabled: write.locked,
              children: (
                <Form layout="vertical" component="div">
                  <Form.Item
                    label={t.link}
                    htmlFor={linkId}
                    required
                    style={{ marginBottom: 0 }}
                    {...(linkError === undefined
                      ? { extra: t.linkHint }
                      : {
                          validateStatus: 'error',
                          help: <span id={linkErrorId}>{linkError}</span>,
                        })}
                  >
                    <Input.TextArea
                      id={linkId}
                      autoSize={{ minRows: 4, maxRows: 10 }}
                      disabled={write.locked}
                      placeholder={t.linkPlaceholder}
                      value={link}
                      {...(linkError === undefined
                        ? {}
                        : { 'aria-invalid': true, 'aria-describedby': linkErrorId })}
                      onChange={(event) => {
                        setLink(event.target.value);
                        setLinkError(undefined);
                      }}
                    />
                  </Form.Item>
                </Form>
              ),
            },
          ]}
        />
      </Flex>
    </Drawer>
  );
}
