// 「上次发布结果未知」的提示（后台共用的标记）。只有能发布的账号才会留下它，所以只读账号不挂这个组件，也不为它
// 多查一次当前账号。
import type { ReactElement } from 'react';
import {
  UnknownMarkerBanner,
  useUnknownMarker,
  type MarkerClock,
} from '../../components/unknown-marker/index.ts';
import { COMMISSION_RULES_MENU_ID } from './route.ts';

export function UnknownBanner({ clock }: { readonly clock: MarkerClock }): ReactElement {
  const { scope } = useUnknownMarker(COMMISSION_RULES_MENU_ID, clock);
  return <UnknownMarkerBanner scope={scope} />;
}
