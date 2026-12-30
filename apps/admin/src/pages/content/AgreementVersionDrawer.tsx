// 一版已发布的协议（契约 adminGetAgreementVersion）：版本信息、法务确认、正文，内部编号放最后。
import { Card, Result, Tag, Typography } from 'antd';
import { useState, type ReactElement } from 'react';
import { DetailDrawer } from '../../components/detail-drawer/index.ts';
import { DRAWER } from '../../components/dialog/index.ts';
import { IdText } from '../../components/id-text/index.ts';
import { FirstLoad, Forbidden, ListFailed } from '../../components/list-state/index.ts';
import { contentTexts } from '../../texts/content.ts';
import type { AgreementDetail } from './agreement.ts';
import { isAllowedLink } from './body.ts';
import { BodyView } from './BodyView.tsx';
import {
  agreementName,
  agreementVersionUrl,
  beijingTime,
  codeOf,
  type AgreementType,
} from './model.ts';
import { useContentApi, useRead } from './useContentApi.ts';

const t = contentTexts.agreement;

export interface AgreementVersionDrawerProps {
  readonly type: AgreementType;
  readonly version: number;
  readonly onClose: () => void;
}

export function AgreementVersionDrawer({
  type,
  version,
  onClose,
}: AgreementVersionDrawerProps): ReactElement {
  const api = useContentApi();
  const [attempt, setAttempt] = useState(0);
  const read = useRead<AgreementDetail>(JSON.stringify([type, version, attempt]), () =>
    api.get(agreementVersionUrl(type, version)),
  );
  const detail = read.loading ? undefined : read.data;
  const code = codeOf(read.failure?.cause);
  const title = contentTexts.version.title(agreementName(type), version);
  if (detail === undefined)
    return (
      <DetailDrawer open title={title} width={DRAWER.table} groups={[]} onClose={onClose}>
        {read.failure === undefined ? (
          <FirstLoad rows={8} />
        ) : code === 30701 ? (
          <Result
            status="404"
            title={contentTexts.version.missing}
            subTitle={contentTexts.version.missingDescription}
          />
        ) : code === 10403 ? (
          <Forbidden name={contentTexts.agreements.object} />
        ) : (
          <ListFailed
            name={contentTexts.agreements.object}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        )}
      </DetailDrawer>
    );
  return (
    <DetailDrawer
      open
      title={title}
      width={DRAWER.table}
      onClose={onClose}
      groups={[
        {
          key: 'version',
          title: t.groups.version,
          fields: [
            { key: 'title', label: contentTexts.version.name, value: detail.title },
            {
              key: 'min',
              label: t.fields.min,
              value: contentTexts.versionName(detail.min_version),
            },
            ...(type === 'labor_agreement'
              ? [
                  {
                    key: 'resign',
                    label: t.fields.resign,
                    value: detail.requires_resign ? t.fields.yes : t.fields.no,
                  },
                ]
              : []),
            {
              key: 'published',
              label: t.fields.published,
              value: beijingTime(detail.published_at),
            },
          ],
        },
        {
          key: 'legal',
          title: t.groups.legal,
          fields: [
            { key: 'by', label: t.fields.confirmedBy, value: detail.legal_confirmed_by },
            { key: 'note', label: t.fields.confirmNote, value: detail.legal_confirm_note },
          ],
        },
        {
          key: 'technical',
          title: t.groups.technical,
          fields: [
            {
              key: 'publisher',
              label: t.fields.publishedBy,
              value: <IdText value={detail.published_by} full />,
            },
            {
              key: 'article',
              label: t.fields.articleVersion,
              value: t.fields.articleVersionOf(detail.article_version),
            },
            { key: 'sha', label: t.fields.sha, value: <IdText value={detail.text_sha256} full /> },
            {
              key: 'url',
              label: t.fields.url,
              value: isAllowedLink(detail.url) ? (
                <Typography.Link href={detail.url} target="_blank" rel="noopener noreferrer">
                  {detail.url}
                </Typography.Link>
              ) : (
                detail.url
              ),
            },
          ],
        },
      ]}
    >
      <Card size="small" title={t.groups.body}>
        <BodyView body={detail.body} />
      </Card>
    </DetailDrawer>
  );
}

/** Beside a version whose signers all had to sign again. */
export function ResignTag(): ReactElement {
  return (
    <Tag bordered={false} style={{ marginInlineEnd: 0 }}>
      {t.resignTag}
    </Tag>
  );
}
