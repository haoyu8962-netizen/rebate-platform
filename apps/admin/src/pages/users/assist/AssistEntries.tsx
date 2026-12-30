// 「基本信息」标题行的四个入口，按权限点出现；对话框与抽屉只在打开时渲染。
import { useDataProvider } from '@refinedev/core';
import { Button, Flex, message } from 'antd';
import { useState, type ReactElement } from 'react';
import { plannedButtonProps, usePlanned } from '../../../components/planned/index.ts';
import type { MarkerClock } from '../../../components/unknown-marker/index.ts';
import type { AccessControl } from '../../../providers/access-control/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import type { UserDetail } from '../model.ts';
import { refreshDetail } from '../UnionBindingActions.tsx';
import { CopiesDrawer } from './CopiesDrawer.tsx';
import { DevicesDrawer } from './DevicesDrawer.tsx';
import {
  COPIES_PERMISSION,
  PROFILE_PERMISSION,
  REALNAME_PERMISSION,
  REVEAL_PERMISSION,
} from './model.ts';
import { ProfileDialog } from './ProfileDialog.tsx';
import { RealnameDialog } from './RealnameDialog.tsx';

const t = usersTexts.assist;

export interface AssistEntriesProps {
  readonly user: UserDetail;
  readonly access: AccessControl;
  readonly clock: MarkerClock;
  /** 会员信息可能已变：调用方要同时丢掉已查看的完整手机号。 */
  readonly onUserChange: (user: UserDetail) => void;
}

type Entry = keyof typeof t.entries;

export function AssistEntries({
  user,
  access,
  clock,
  onUserChange,
}: AssistEntriesProps): ReactElement | null {
  const getProvider = useDataProvider();
  const [notice, contextHolder] = message.useMessage();
  const [open, setOpen] = useState<Entry>();
  const planned = {
    profile: usePlanned('adminEditUserProfile'),
    realname: usePlanned('adminCorrectUserRealname'),
    devices: usePlanned('adminListUserDevices', 'adminAddUserReverifiedDevice'),
    copies: usePlanned('adminListUserDataExports', 'adminCreateUserDataExport'),
  };

  const entries: Entry[] = [
    ...(access.can(PROFILE_PERMISSION) ? (['profile'] as const) : []),
    ...(access.can(REALNAME_PERMISSION) ? (['realname'] as const) : []),
    ...(access.can(PROFILE_PERMISSION) ? (['devices'] as const) : []),
    ...(access.can(COPIES_PERMISSION) ? (['copies'] as const) : []),
  ];
  if (entries.length === 0) return null;

  /** 静默重新读取详情；失败时提示手动刷新。 */
  const refresh = () => {
    void refreshDetail(
      () =>
        getProvider()
          .getOne<UserDetail>({ resource: 'users', id: user.user_id })
          .then((response) => response.data),
      onUserChange,
      () => void notice.error(t.refreshFailed),
    );
  };

  const common = { user, notify: notice, onClose: () => setOpen(undefined) } as const;
  return (
    <>
      {contextHolder}
      <Flex gap={8} wrap>
        {entries.map((entry) => (
          <Button
            key={entry}
            size="small"
            autoInsertSpace={false}
            onClick={() => setOpen(entry)}
            {...plannedButtonProps(planned[entry])}
          >
            {t.entries[entry]}
          </Button>
        ))}
      </Flex>
      {open === 'profile' ? (
        <ProfileDialog {...common} onUserChange={onUserChange} onStale={refresh} />
      ) : null}
      {open === 'realname' ? (
        <RealnameDialog {...common} onUserChange={onUserChange} onStale={refresh} />
      ) : null}
      {open === 'devices' ? <DevicesDrawer {...common} /> : null}
      {open === 'copies' ? (
        <CopiesDrawer {...common} canDownload={access.can(REVEAL_PERMISSION)} clock={clock} />
      ) : null}
    </>
  );
}
