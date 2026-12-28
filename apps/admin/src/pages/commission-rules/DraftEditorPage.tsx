// 打开草稿编辑器前要读的：新建时是全部已发布版本和其中最新一版的内容，改草稿时是它的基准版本。读不出就不给
// 表单；基准版本已经不存在时，草稿照样能看，由编辑器说明。
import { Card, Flex } from 'antd';
import { useState, type ReactElement } from 'react';
import { PageHeader } from '../../components/page-header/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { useBackToList } from '../../layout/list-memory.tsx';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import { useRulesApi } from './api.ts';
import { DraftEditor } from './DraftEditor.tsx';
import {
  isForbidden,
  isMissingVersion,
  latestOf,
  versionLabel,
  type Version,
  type VersionDetail,
} from './model.ts';
import { ReadFailure, RulesForbidden, RulesLoading } from './Parts.tsx';
import { LIST_PATH } from './route.ts';
import { useRead } from './useRead.ts';

/** The title row while there is no form yet, so 【返回】 works at once. */
function Frame({
  title,
  children,
}: {
  readonly title: string;
  readonly children: ReactElement;
}): ReactElement {
  const back = useBackToList(LIST_PATH);
  return (
    <Flex vertical gap={16}>
      <PageHeader title={title} back={{ label: t.back, onClick: back }} />
      {children}
    </Flex>
  );
}

const Loading = ({ title }: { readonly title: string }): ReactElement => (
  <Frame title={title}>
    <Card>
      <RulesLoading rows={8} />
    </Card>
  </Frame>
);

function Failure({
  title,
  cause,
  onReload,
}: {
  readonly title: string;
  readonly cause: unknown;
  readonly onReload: () => void;
}): ReactElement {
  if (isForbidden(cause)) return <RulesForbidden />;
  return (
    <Frame title={title}>
      <ReadFailure cause={cause} body={t.detail.loadFailedBody} onReload={onReload} />
    </Frame>
  );
}

/** 新建草稿 on the latest published version. */
export function NewDraft({ clock }: { readonly clock: MarkerClock }): ReactElement {
  const api = useRulesApi();
  const [round, setRound] = useState(0);
  const again = (): void => setRound((value) => value + 1);
  // One reading: the version whose content is the start is the latest of the very same list.
  const start = useRead({
    key: String(round),
    keep: String(round),
    read: async () => {
      const published = await api.published();
      const latest = latestOf(published);
      const base = latest === undefined ? undefined : await api.detail(latest.rule_version_id);
      return { published, base };
    },
  });
  if (start.status === 'failed')
    return <Failure title={t.newDraft} cause={start.cause} onReload={again} />;
  if (start.status === 'loading') return <Loading title={t.newDraft} />;
  return (
    <DraftEditor
      key={round}
      saved={undefined}
      base={start.data.base}
      published={start.data.published}
      clock={clock}
      focusTrial={false}
      onRestart={again}
    />
  );
}

/** A saved draft, compared with the version it was drafted on. */
export function SavedDraft({
  draft,
  published,
  clock,
  focusTrial,
}: {
  readonly draft: VersionDetail;
  readonly published: readonly Version[];
  readonly clock: MarkerClock;
  readonly focusTrial: boolean;
}): ReactElement {
  const api = useRulesApi();
  const [round, setRound] = useState(0);
  const title = t.editor.title(versionLabel(draft));
  const baseId = draft.base_version_id;
  const read = useRead({
    key: baseId === null ? undefined : `${round}:${baseId}`,
    keep: String(round),
    read: () => api.detail(baseId ?? ''),
  });
  let base: VersionDetail | undefined;
  if (baseId !== null) {
    if (read.status === 'loading') return <Loading title={title} />;
    if (read.status === 'ready') base = read.data;
    else if (!isMissingVersion(read.cause))
      return (
        <Failure title={title} cause={read.cause} onReload={() => setRound((value) => value + 1)} />
      );
  }
  return (
    <DraftEditor
      saved={draft}
      base={base}
      published={published}
      clock={clock}
      focusTrial={focusTrial}
      onRestart={undefined}
    />
  );
}
