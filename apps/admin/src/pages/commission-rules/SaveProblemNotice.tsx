// 保存没有办成时，底部栏上面的一条：被拒的说在哪儿改；结果未知的列出刚保存的草稿，由人认出是不是刚才那份。
import { Alert, Button, Flex, Typography } from 'antd';
import { useId, type ReactElement } from 'react';
import { commissionRulesTexts } from '../../texts/commission-rules.ts';
import { beijingSecond, errorText, versionLabel, type Version } from './model.ts';
import type { SaveProblem, SavedLook } from './useDraftFlow.ts';

const t = commissionRulesTexts.save;

function Found({
  look,
  onOpen,
}: {
  readonly look: SavedLook;
  readonly onOpen: (draft: Version) => void;
}): ReactElement {
  const prefix = useId();
  if (look.status === 'looking')
    return <Typography.Text type="secondary">{t.looking}</Typography.Text>;
  if (look.status === 'failed') return <span>{`${t.lookFailed}${errorText(look.cause)}`}</span>;
  if (look.drafts.length === 0 && look.newest === undefined) return <span>{t.none}</span>;
  return (
    <Flex vertical gap={4}>
      {look.newest === undefined ? null : <span>{t.noneRecent}</span>}
      {(look.newest === undefined ? look.drafts : [look.newest]).map((draft) => (
        <Flex key={draft.rule_version_id} wrap align="center" gap={8}>
          <span id={`${prefix}${draft.rule_version_id}`}>{versionLabel(draft)}</span>
          <Button
            size="small"
            aria-describedby={`${prefix}${draft.rule_version_id}`}
            onClick={() => onOpen(draft)}
          >
            {t.open}
          </Button>
          <span>{t.savedAt(beijingSecond(draft.created_at))}</span>
          {draft.note === null ? null : <span>{draft.note}</span>}
        </Flex>
      ))}
      {look.newest === undefined ? null : <span>{t.noneRecentNext}</span>}
    </Flex>
  );
}

export function SaveProblemNotice({
  problem,
  onLookAgain,
  onToList,
  onOpen,
}: {
  readonly problem: SaveProblem;
  readonly onLookAgain: () => void;
  readonly onToList: () => void;
  readonly onOpen: (draft: Version) => void;
}): ReactElement {
  if (problem.kind === 'refused') {
    const { refusal, cause } = problem;
    const baseRefused = refusal?.base === true;
    return (
      <Alert
        type="error"
        showIcon
        message={baseRefused ? t.baseInvalid : refusal === undefined ? errorText(cause) : t.refused}
        action={
          baseRefused ? (
            <Button size="small" onClick={onToList}>
              {commissionRulesTexts.backToList}
            </Button>
          ) : undefined
        }
      />
    );
  }
  const { look } = problem;
  return (
    <Alert
      type="warning"
      showIcon
      message={t.unknown}
      description={
        <Flex vertical align="flex-start" gap={8} role="status">
          <span>{t.unknownHint}</span>
          <Found look={look} onOpen={onOpen} />
          <Button size="small" disabled={look.status === 'looking'} onClick={onLookAgain}>
            {t.lookAgain}
          </Button>
        </Flex>
      }
    />
  );
}
