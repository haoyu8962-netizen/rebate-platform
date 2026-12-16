// 后台体验 N-3：antd 文本框的字数计数（showCount）绝对定位在框下方一行、不占位，紧跟的按钮或提示会
// 压住它。把文本框包在这里，下方按主题的一行高留出位置。只做布局，不碰计数与校验。
import { theme } from 'antd';
import type { ReactElement, ReactNode } from 'react';

export function CountRoom({ children }: { readonly children: ReactNode }): ReactElement {
  const { token } = theme.useToken();
  return <div style={{ paddingBottom: token.fontSize * token.lineHeight }}>{children}</div>;
}
