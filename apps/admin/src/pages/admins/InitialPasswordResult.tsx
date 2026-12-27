// 新建账号与重新生成后共用：初始密码只在这里显示一次。不能点遮罩、按 Esc 或右上角关掉，
// 只能点【已记录，关闭】。密码只在调用方的内存里，不写日志、地址和本地存储。
import { Alert, Button, Flex, Modal } from 'antd';
import type { ReactElement } from 'react';
import { CopyText } from '../../components/copy-text/index.ts';
import { DIALOG, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { adminsTexts } from '../../texts/admins.ts';
import { Summary, type SummaryItem } from '../users/relations/parts.tsx';
import type { Account } from './types.ts';

const t = adminsTexts.initialPassword;
/** 密码整段显示，不省略中间。 */
const WHOLE = 256;

export function accountSummary(account: Account): readonly SummaryItem[] {
  return [
    { key: 'username', label: adminsTexts.account.fields.username, value: account.username },
    {
      key: 'displayName',
      label: adminsTexts.account.fields.displayName,
      value: account.display_name ?? account.username,
    },
  ];
}

export interface InitialPasswordResultProps {
  readonly account: Account;
  readonly password: string;
  readonly onClose: () => void;
}

export function InitialPasswordResult({
  account,
  password,
  onClose,
}: InitialPasswordResultProps): ReactElement {
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.confirm}
      title={t.resultTitle}
      keyboard={false}
      closable={false}
      footer={
        <Button type="primary" autoInsertSpace={false} onClick={onClose}>
          {t.close}
        </Button>
      }
    >
      <Flex vertical gap={16}>
        <Summary
          items={[
            ...accountSummary(account),
            {
              key: 'password',
              label: t.password,
              value: <CopyText text={password} maxLength={WHOLE} />,
            },
          ]}
        />
        <Alert type="warning" showIcon message={t.once} />
      </Flex>
    </Modal>
  );
}
