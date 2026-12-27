// 上一页留在路由状态里的话（刚保存、刚发布、刚删掉），只取一次：取出来就从这条历史记录里抹掉，刷新或以后
// 再回到这条记录都不会重说一遍，也不会再自动校验一次。
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { HANDOVER, withoutHandover } from './route.ts';

export function useHandover<T>(read: (state: unknown) => T | undefined): T | undefined {
  const location = useLocation();
  const navigate = useNavigate();
  const [taken] = useState(() => read(location.state));
  const { state, pathname, search } = location;
  useEffect(() => {
    if (typeof state !== 'object' || state === null || !(HANDOVER in state)) return;
    void navigate({ pathname, search }, { replace: true, state: withoutHandover(state) });
  }, [navigate, state, pathname, search]);
  return taken;
}
