// Editor view of the home page configuration (design-hifi AdmHomeConfig): page selector, status
// tags, the block list (type, id, audience, and the actions of slots/useSlots.tsx) on the left and
// the whole-page sections JSON on the right, which is what gets saved. The preview card shows the
// token, its Beijing expiry and a QR code of the App's HomePreview deep link for this token (drawn as SVG, no icon).
import { HistoryOutlined } from '@ant-design/icons';
import { tokenValues } from '@couli/ui-tokens';
import {
  Alert,
  Button,
  Card,
  Flex,
  Form,
  Input,
  QRCode,
  Select,
  Tag,
  Typography,
  theme,
  type GetRef,
} from 'antd';
import type { ReactElement, ReactNode, Ref } from 'react';
import { PageHeader } from '../../components/page-header/index.ts';
import { homeConfigTexts as t } from '../../texts/home-config.ts';
import { searchWordsTexts } from '../../texts/search.ts';
import { CustomPageCard } from './custom-page.tsx';
import { ScheduleNotice } from './Modals.tsx';
import {
  beijingMinute,
  beijingTime,
  isCustomPage,
  pageLabel,
  previewDeepLink,
  type BlockSummary,
  type PageConfig,
  type PreviewToken,
  type VersionSummary,
} from './model.ts';

// Dark on light in both schemes: a phone camera may not read an inverted code.
const QR_INK = tokenValues.light.color.text.primary;
const QR_PAPER = tokenValues.light.color.background.surface;
const QR_SIZE = 120;
/** The widest that keeps the title row of an unsaved page on one line in a 1280 px window. */
const PAGE_SELECT_WIDTH = 220;

export interface EditorViewProps {
  readonly pageKeys: readonly string[];
  readonly pageKey: string;
  readonly page: PageConfig | null;
  /** The H5 address of a custom page as last read; undefined while none has been read. */
  readonly address: string | null | undefined;
  /** The page is saved, but reading it again failed. */
  readonly addressUnread: boolean;
  readonly latest: VersionSummary | null;
  readonly text: string;
  readonly textRef: Ref<GetRef<typeof Input.TextArea>>;
  /** Why the text was not saved: not JSON, or not an array. */
  readonly textError: string | undefined;
  /** The text differs from what was last read or saved. */
  readonly dirty: boolean;
  readonly blocks: readonly BlockSummary[];
  readonly blocksStale: boolean;
  readonly basedOn: number | null;
  readonly preview: PreviewToken | null;
  readonly busy: boolean;
  readonly switching: boolean;
  readonly notice: ReactNode;
  /** Reads the page again; the editor text is kept. */
  readonly onReload: () => void;
  readonly onSelectPage: (key: string) => void;
  readonly onText: (text: string) => void;
  readonly onNewPage: () => void;
  readonly onSave: () => void;
  readonly onPublish: () => void;
  readonly onPreview: () => void;
  readonly onClosePreview: () => void;
  readonly onHistory: () => void;
  readonly onCampaigns: () => void;
  readonly onSearchWords: () => void;
  readonly onCancelSchedule: () => void;
  /** Edit, move and delete of the listed block. */
  readonly blockActions: (index: number) => ReactNode;
  readonly addBlock: ReactNode;
}

export function EditorView({ textRef, ...props }: EditorViewProps): ReactElement {
  const { token } = theme.useToken();
  const { page, latest } = props;
  const small = { fontSize: token.fontSizeSM } as const;
  const code = { fontFamily: token.fontFamilyCode, fontSize: token.fontSizeSM } as const;
  const locked = props.busy || props.switching;

  const latestNumber = page?.latest_version ?? null;
  const schedule = page?.scheduled ?? null;
  const publishable =
    page !== null &&
    latest !== null &&
    latest.status === 'draft' &&
    latest.version === latestNumber &&
    page.gray_version === null &&
    schedule === null;
  // One primary button: what the state asks for next.
  const saveFirst = props.dirty || latestNumber === null;

  let state: ReactNode = null;
  if (page === null) state = <Alert type="info" showIcon message={t.empty} />;
  else if (page.gray_version !== null)
    state = (
      <Alert
        type="warning"
        showIcon
        message={t.publish.blockedByGray(page.gray_version)}
        action={
          <Button size="small" disabled={props.switching} onClick={props.onHistory}>
            {t.actions.handleGray}
          </Button>
        }
      />
    );
  else if (latest !== null && latest.status !== 'draft')
    state = <Alert type="info" showIcon message={t.publish.notDraft} />;
  else if (props.dirty && publishable && latestNumber !== null)
    state = (
      <Alert role="note" type="warning" showIcon message={t.publish.savedOnlyNote(latestNumber)} />
    );

  return (
    <Flex vertical gap={16}>
      <PageHeader
        title={t.title}
        tags={
          <>
            <Select<string>
              aria-label={t.pageLabel}
              value={props.pageKey}
              options={props.pageKeys.map((key) => ({ value: key, label: pageLabel(key) }))}
              virtual={false}
              // The list is as wide as its longest name.
              popupMatchSelectWidth={false}
              disabled={locked}
              onChange={props.onSelectPage}
              style={{ width: PAGE_SELECT_WIDTH }}
            />
            <StateTags page={page} latest={latest} />
          </>
        }
        extra={
          <>
            <Button disabled={locked} onClick={props.onNewPage}>
              {t.customPage.create}
            </Button>
            <Button disabled={props.busy} onClick={props.onCampaigns}>
              {t.actions.campaigns}
            </Button>
            <Button disabled={locked} onClick={props.onSearchWords}>
              {searchWordsTexts.title}
            </Button>
            <Button
              icon={<HistoryOutlined aria-hidden />}
              disabled={props.switching}
              onClick={props.onHistory}
            >
              {t.actions.history}
            </Button>
            <Button disabled={locked || latestNumber === null} onClick={props.onPreview}>
              {t.actions.preview}
            </Button>
            <Button
              {...(saveFirst ? { type: 'primary' as const } : {})}
              disabled={locked}
              onClick={props.onSave}
            >
              {t.actions.save}
            </Button>
            <Button
              {...(saveFirst ? {} : { type: 'primary' as const })}
              disabled={locked || !publishable}
              onClick={props.onPublish}
            >
              {t.actions.publish}
            </Button>
          </>
        }
      />
      {schedule === null ? null : (
        <ScheduleNotice schedule={schedule} disabled={locked} onCancel={props.onCancelSchedule} />
      )}
      {state}
      {props.notice}
      {isCustomPage(props.pageKey) && !props.switching ? (
        <CustomPageCard
          address={props.address}
          unread={props.addressUnread}
          busy={props.busy}
          onReload={props.onReload}
        />
      ) : null}
      {props.preview === null ? null : (
        <PreviewCard preview={props.preview} dirty={props.dirty} onClose={props.onClosePreview} />
      )}
      <Flex gap={16} align="flex-start">
        <Card
          size="small"
          style={{ width: 280, flex: 'none' }}
          title={t.blocks.title(props.blocks.length)}
          extra={props.addBlock}
        >
          <Flex vertical gap={16}>
            {props.blocksStale ? (
              <Typography.Text type="warning" style={small}>
                {t.blocks.stale}
              </Typography.Text>
            ) : null}
            {props.blocks.length === 0 ? (
              <Typography.Text type="secondary">{t.blocks.empty}</Typography.Text>
            ) : (
              props.blocks.map((block, index) => (
                <Flex key={block.key} vertical gap={4} align="flex-start">
                  <Typography.Text style={{ ...code, overflowWrap: 'anywhere' }}>
                    {block.type}
                    {t.blocks.separator}
                    {block.id}
                  </Typography.Text>
                  <Tag
                    bordered={false}
                    color={block.everyone ? 'default' : 'processing'}
                    style={{ marginInlineEnd: 0, whiteSpace: 'normal' }}
                  >
                    {block.audience}
                  </Tag>
                  {props.blockActions(index)}
                </Flex>
              ))
            )}
          </Flex>
        </Card>
        <Card
          size="small"
          style={{ flex: 1, minWidth: 0 }}
          title={t.editor.title}
          extra={
            <Typography.Text type="secondary" style={small}>
              {[
                page === null || page.updated_at === null
                  ? t.neverSaved
                  : t.lastSaved(page.updated_by ?? t.systemActor, beijingTime(page.updated_at)),
                ...(props.basedOn === null ? [] : [t.editor.basedOn(props.basedOn)]),
              ].join(t.blocks.separator)}
            </Typography.Text>
          }
        >
          <Form layout="vertical">
            <Form.Item
              style={{ marginBottom: 0 }}
              validateStatus={props.textError === undefined ? '' : 'error'}
              help={props.textError}
            >
              <Input.TextArea
                ref={textRef}
                aria-label={t.editor.label}
                aria-invalid={props.textError === undefined ? undefined : true}
                value={props.text}
                spellCheck={false}
                autoSize={{ minRows: 16, maxRows: 32 }}
                readOnly={props.switching}
                onChange={(event) => props.onText(event.target.value)}
                style={code}
              />
            </Form.Item>
          </Form>
        </Card>
      </Flex>
    </Flex>
  );
}

function StateTags({
  page,
  latest,
}: Pick<EditorViewProps, 'page' | 'latest'>): ReactElement | null {
  if (page === null) return null;
  const number = page.latest_version;
  const draft = latest?.status === 'draft';
  return (
    <Flex gap={4} wrap>
      <Tag
        bordered={false}
        color={page.current_version === null ? 'default' : 'success'}
        style={{ marginInlineEnd: 0 }}
      >
        {page.current_version === null ? t.tags.noCurrent : t.tags.current(page.current_version)}
      </Tag>
      {page.gray_version === null ? null : (
        <Tag bordered={false} color="warning" style={{ marginInlineEnd: 0 }}>
          {t.tags.gray(page.gray_version, page.gray_percent)}
        </Tag>
      )}
      {number === null ? null : (
        <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
          {draft ? t.tags.draft(number) : t.tags.latest(number)}
        </Tag>
      )}
    </Flex>
  );
}

function PreviewCard({
  preview,
  dirty,
  onClose,
}: {
  readonly preview: PreviewToken;
  readonly dirty: boolean;
  readonly onClose: () => void;
}): ReactElement {
  const { token } = theme.useToken();
  const small = { fontSize: token.fontSizeSM } as const;
  return (
    <Card size="small">
      <Flex gap={16} align="center">
        <div
          role="img"
          aria-label={t.preview.qrLabel(preview.page_key, preview.version)}
          style={{ flex: 'none' }}
        >
          <QRCode
            value={previewDeepLink(preview)}
            type="svg"
            errorLevel="M"
            size={QR_SIZE}
            color={QR_INK}
            bgColor={QR_PAPER}
            aria-hidden="true"
          />
        </div>
        <Flex vertical gap={4} style={{ flex: 1, minWidth: 0 }}>
          <Typography.Text strong>{t.preview.title(preview.version)}</Typography.Text>
          <Typography.Text>{t.preview.scan(beijingMinute(preview.expire_at))}</Typography.Text>
          {isCustomPage(preview.page_key) ? (
            <Typography.Text type="secondary">{t.customPage.preview}</Typography.Text>
          ) : null}
          {dirty ? <Typography.Text type="warning">{t.preview.savedOnly}</Typography.Text> : null}
          <Typography.Text
            type="secondary"
            copyable
            style={{ ...small, fontFamily: token.fontFamilyCode, overflowWrap: 'anywhere' }}
          >
            {preview.token}
          </Typography.Text>
        </Flex>
        <Button style={{ alignSelf: 'flex-start' }} onClick={onClose}>
          {t.actions.close}
        </Button>
      </Flex>
    </Card>
  );
}
