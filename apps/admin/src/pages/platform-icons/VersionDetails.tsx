import { Descriptions } from 'antd';
import type { ReactElement, ReactNode } from 'react';
import { StatusTag } from '../../components/status-tag/index.ts';
import { platformIconsTexts as t } from '../../texts/platform-icons.ts';
import { SOURCE_STATUS, fileLabel, time, type Version } from './model.ts';

/** The value, or the 「未登记」 tag when it is missing. */
export function Registered({ value }: { readonly value: ReactNode }): ReactElement {
  return <>{value ?? <StatusTag value="missing" mapping={SOURCE_STATUS} />}</>;
}

/** What is about to go live, in the publish and rollback confirmations. */
export function VersionDetails({
  version,
  rollback,
}: {
  readonly version: Version;
  readonly rollback: boolean;
}): ReactElement {
  return (
    <Descriptions
      size="small"
      column={1}
      colon={false}
      styles={{ label: { width: 80, flex: 'none' }, content: { overflowWrap: 'anywhere' } }}
      items={[
        {
          key: 'file',
          label: rollback ? t.targetVersion : t.file,
          children: rollback
            ? `${t.version(version.version)} · ${fileLabel(version)}`
            : fileLabel(version),
        },
        {
          key: 'source',
          label: t.source,
          children: <Registered value={version.source_url} />,
        },
        {
          key: 'date',
          label: t.downloadDate,
          children: <Registered value={version.downloaded_on} />,
        },
        {
          key: 'saved',
          label: t.saved,
          children: `${version.created_by} · ${time(version.created_at)}`,
        },
      ]}
    />
  );
}
