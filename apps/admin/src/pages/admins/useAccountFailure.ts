// 账号写操作失败后的共同处理：结果未知时先重新读取该账号，再写明读到了什么，不自动重发；20902
// （别人先改了）提示后关闭并重新读取。
import { useEffect, useRef, useState } from 'react';
import { adminsTexts } from '../../texts/admins.ts';
import { codeOf, commonFailure, refusal } from '../users/assist/model.ts';
import { fieldsOf, type WriteFailure } from '../users/relations/parts.tsx';
import type { Account, AccountDialogProps } from './types.ts';

const t = adminsTexts.account;

export interface AccountFailure {
  readonly failure: WriteFailure | undefined;
  /** 内容已锁定，只能关闭。 */
  readonly locked: boolean;
  clear(): void;
  refuse(text: string): void;
  /** 不属于某个输入框的失败；`now` 说明重新读到的状态。 */
  fail(cause: unknown, now: (account: Account) => string): void;
}

export function useAccountFailure({
  notify,
  onClose,
  reread,
}: Pick<AccountDialogProps, 'notify' | 'onClose' | 'reread'>): AccountFailure {
  const [failure, setFailure] = useState<WriteFailure>();
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const fail = (cause: unknown, now: (account: Account) => string) => {
    const code = codeOf(cause);
    if (code === 20902) {
      void notify.warning(t.changed);
      onClose();
      void reread();
      return;
    }
    if (code === 20001 && fieldsOf(cause).includes('admin_id')) {
      setFailure(refusal(t.missing));
      return;
    }
    const next = commonFailure(cause);
    if (!next.unknown) {
      setFailure(next);
      return;
    }
    setFailure({ unknown: true, text: t.rereading });
    void reread().then((account) => {
      if (!alive.current) return;
      setFailure({
        unknown: true,
        text: account === undefined ? t.rereadFailed : t.reread(now(account)),
      });
    });
  };

  return {
    failure,
    locked: failure?.unknown === true,
    clear: () => setFailure(undefined),
    refuse: (text) => setFailure(refusal(text)),
    fail,
  };
}
