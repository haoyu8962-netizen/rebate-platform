// 卸载式对话框与抽屉：关闭（卸载）后把焦点还给打开它的控件。
import { useEffect, useState } from 'react';

export function useReturnFocus(): void {
  // 第一次渲染时焦点还在触发按钮上。
  const [opener] = useState(() => document.activeElement);
  useEffect(
    () => () => {
      // 等本层的 inert 与焦点锁拆完；期间焦点已经去了别处就不抢。
      setTimeout(() => {
        const active = document.activeElement;
        const lost = active === null || active === document.body;
        if (lost && opener instanceof HTMLElement && opener.isConnected) opener.focus();
      }, 0);
    },
    [opener],
  );
}
