import type { Schema } from '@couli/contracts-ts';
import type { Notify } from '../users/assist/types.ts';

export type Account = Schema<'AdminAccount'>;

/** 卸载式：父组件只在打开时渲染，关闭即卸载，填过或显示过的内容随之清掉。 */
export interface AccountDialogProps {
  readonly account: Account;
  readonly notify: Notify;
  readonly onClose: () => void;
  /** 写接口返回的新账号数据。 */
  readonly onSaved: (account: Account) => void;
  /** 重新读取这个账号（adminGetAdmin），页面随之更新；没读到时为 undefined。 */
  readonly reread: () => Promise<Account | undefined>;
}
