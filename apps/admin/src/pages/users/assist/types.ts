import type { message } from 'antd';
import type { UserDetail } from '../model.ts';

export type Notify = ReturnType<typeof message.useMessage>[0];

/** 卸载式：父组件只在打开时渲染，关闭即卸载，填过的内容随之清掉。 */
export interface AssistDialogProps {
  readonly user: UserDetail;
  readonly notify: Notify;
  readonly onClose: () => void;
  /** 写接口直接返回了新的用户详情。 */
  readonly onUserChange: (user: UserDetail) => void;
  /** 详情可能已经变了（写成功但没有返回详情，或结果未知）：重新读取。 */
  readonly onStale: () => void;
}
