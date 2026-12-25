// F1-07ec: the member of a row: nickname on the first line (opens that UID's detail through the
// caller), the UID's last 8 characters with a copy button on the second; copying never opens the
// detail. No member (not attributed) shows only the placeholder text, with nothing to click.
import { Button, Flex, Typography, theme } from 'antd';
import type { ReactElement } from 'react';
import { componentsTexts } from '../../texts/components.ts';
import { IdText } from '../id-text/index.ts';

type Member = { readonly uid: string; readonly nickname: string };

export interface MemberCellProps {
  readonly member: Member | null;
  /** Left out when the operator may not open members: the nickname is plain text. */
  readonly onOpenDetail?: ((uid: string) => void) | undefined;
}

export function MemberCell({ member, onOpenDetail }: MemberCellProps): ReactElement {
  const { token } = theme.useToken();
  if (member === null)
    return (
      <Typography.Text type="secondary">{componentsTexts.memberCell.unattributed}</Typography.Text>
    );
  const { uid, nickname } = member;
  const name = (
    <Typography.Text ellipsis title={nickname} style={{ color: 'inherit' }}>
      {nickname}
    </Typography.Text>
  );
  return (
    <Flex vertical align="flex-start" style={{ minWidth: 0 }}>
      {onOpenDetail === undefined ? (
        name
      ) : (
        <Button
          type="link"
          size="small"
          autoInsertSpace={false}
          style={{ maxWidth: '100%', paddingInline: 0, fontWeight: 'inherit' }}
          onClick={() => onOpenDetail(uid)}
        >
          {name}
        </Button>
      )}
      <span style={{ color: token.colorTextSecondary, maxWidth: '100%' }}>
        <IdText value={uid} notice={false} />
      </span>
    </Flex>
  );
}
