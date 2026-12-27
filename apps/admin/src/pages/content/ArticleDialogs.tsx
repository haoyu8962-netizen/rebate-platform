// 发布与整篇下线的确认框。只收集并核对输入，请求与结果由编辑页处理；提交中不能关闭。
import { Alert, Button, Descriptions, Flex, Form, Modal, Radio } from 'antd';
import { Fragment, useId, useState, type ReactElement, type ReactNode } from 'react';
import { DayField } from '../../components/date-range/index.ts';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { contentTexts } from '../../texts/content.ts';
import {
  publishedVersions,
  versionOf,
  type Article,
  type OfflineRequest,
  type PublishRequest,
} from './article.ts';
import { beijingTime, beijingToday, categoryName, instantOf } from './model.ts';
import { errorIdOf, errorProps, type Phase } from './Shared.tsx';

interface DialogProps<Request> {
  readonly article: Article;
  readonly phase: Phase;
  /** What the last attempt came to. */
  readonly outcome: ReactNode;
  readonly onClose: () => void;
  readonly onSubmit: (request: Request) => void;
}

const LABELS = { label: { width: 104, flex: 'none' } } as const;

export function PublishDialog({
  article,
  phase,
  outcome,
  onClose,
  onSubmit,
  now,
}: DialogProps<PublishRequest> & { readonly now: () => number }): ReactElement {
  const t = contentTexts.publish;
  const [later, setLater] = useState(false);
  const [at, setAt] = useState('');
  const [error, setError] = useState<string>();
  const ids = { when: useId(), at: useId() };
  const locked = phase !== 'edit';
  const running = phase === 'sending' || phase === 'checking';
  const discard = useDiscard({
    dirty: later && at !== '' && !locked,
    disabled: running,
    text: t.cancel,
    onClose,
  });
  const newest = article.versions[0]!;
  const online =
    article.current_version === null ? undefined : versionOf(article, article.current_version);

  const submit = (): void => {
    const instant = instantOf(at);
    if (later && instant === undefined) {
      setError(t.atMissing);
      return;
    }
    if (later && instant !== undefined && instant <= now()) {
      setError(t.atPast);
      return;
    }
    onSubmit({
      version: newest.version,
      expected_row_version: article.row_version,
      ...(later && instant !== undefined ? { published_at: new Date(instant).toISOString() } : {}),
    });
  };

  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={t.title}
      keyboard={false}
      onCancel={discard.close}
      footer={[
        <Fragment key="cancel">{discard.button}</Fragment>,
        <Button key="ok" type="primary" loading={running} disabled={locked} onClick={submit}>
          {t.ok}
        </Button>,
      ]}
    >
      <Flex vertical gap={16}>
        <Descriptions
          size="small"
          column={1}
          colon={false}
          styles={LABELS}
          items={[
            { key: 'article', label: t.article, children: newest.title },
            { key: 'category', label: t.category, children: categoryName(article.category) },
            {
              key: 'version',
              label: t.version,
              children: contentTexts.versionName(newest.version),
            },
            {
              key: 'online',
              label: t.online,
              children: online === undefined ? t.none : contentTexts.versionName(online.version),
            },
          ]}
        />
        <Form component="div" layout="vertical" disabled={locked}>
          <Form.Item label={<span id={ids.when}>{t.when}</span>} style={{ marginBottom: 0 }}>
            <Radio.Group
              aria-labelledby={ids.when}
              value={later}
              options={[
                { value: false, label: t.now },
                { value: true, label: t.later },
              ]}
              onChange={(event) => {
                setLater(event.target.value === true);
                setError(undefined);
              }}
            />
          </Form.Item>
          {later ? (
            <Form.Item
              label={t.at}
              htmlFor={ids.at}
              required
              style={{ marginBlock: 'var(--space-4) 0' }}
              {...errorProps(ids.at, error)}
            >
              <div style={{ width: 240 }}>
                <DayField
                  id={ids.at}
                  value={at}
                  showTime
                  min={beijingToday(now())}
                  disabled={locked}
                  describedBy={error === undefined ? undefined : errorIdOf(ids.at)}
                  onChange={(value) => {
                    setAt(value);
                    setError(undefined);
                  }}
                />
              </div>
            </Form.Item>
          ) : null}
        </Form>
        <Alert type="warning" showIcon message={later ? t.effectLater : t.effect} />
        {noticeEnded(newest.notice_end_at, article, now()) ? (
          <Alert type="warning" showIcon message={contentTexts.article.fields.endPast} />
        ) : null}
        {outcome}
      </Flex>
    </Modal>
  );
}

function noticeEnded(end: string | null, article: Article, nowMs: number): boolean {
  return article.category === 'notice' && end !== null && Date.parse(end) <= nowMs;
}

export function OfflineDialog({
  article,
  phase,
  outcome,
  onClose,
  onSubmit,
}: DialogProps<OfflineRequest>): ReactElement {
  const t = contentTexts.offline;
  const newest = article.versions[0]!;
  const versions = publishedVersions(article);
  const online =
    article.current_version === null ? undefined : versionOf(article, article.current_version);
  const running = phase === 'sending' || phase === 'checking';
  const close = (): void => {
    if (!running) onClose();
  };
  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.confirm}
      styles={{ body: DIALOG_BODY }}
      title={t.title}
      keyboard={!running}
      onCancel={close}
      footer={[
        <Button key="cancel" autoInsertSpace={false} disabled={running} onClick={close}>
          {t.cancel}
        </Button>,
        <Button
          key="ok"
          type="primary"
          danger
          loading={running}
          disabled={phase !== 'edit'}
          onClick={() => onSubmit({ expected_row_version: article.row_version })}
        >
          {t.ok}
        </Button>,
      ]}
    >
      <Flex vertical gap={16}>
        <Descriptions
          size="small"
          column={1}
          colon={false}
          styles={LABELS}
          items={[
            {
              key: 'article',
              label: contentTexts.publish.article,
              children: (online ?? newest).title,
            },
            {
              key: 'category',
              label: contentTexts.publish.category,
              children: categoryName(article.category),
            },
            { key: 'versions', label: t.versions, children: t.versionList(versions) },
            {
              key: 'online',
              label: contentTexts.publish.online,
              children:
                online === undefined
                  ? contentTexts.publish.none
                  : `${contentTexts.versionName(online.version)}${
                      online.published_at === null ? '' : ` ${beijingTime(online.published_at)}`
                    }`,
            },
          ]}
        />
        <Alert
          type="warning"
          showIcon
          message={t.effect}
          description={[
            newest.status === 'draft' ? t.draftKept(newest.version) : t.again,
            ...(article.category === 'notice' ? [t.notice] : []),
          ].join('')}
        />
        {outcome}
      </Flex>
    </Modal>
  );
}
