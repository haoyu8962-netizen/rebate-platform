// F1-08cp（界面把关 G5）：关闭 / 核销 / 扣回对话框的主体限高、超出时在主体内部竖向滚动，红色那条与结果未知
// 提示同时出现时标题与底部按钮仍在小屏可视区内；内容不超高时观感不变。横向不滚动；左右各留一点内边距
// （再用等量负外边距抵掉，宽度不变），免得滚动容器裁掉输入框的聚焦描边。
import { theme } from 'antd';
import type { CSSProperties } from 'react';

/** The `styles` of the close / write-off / clawback Modal: a capped body that scrolls inside. */
export function useDialogStyles(): { readonly body: CSSProperties } {
  const { token } = theme.useToken();
  return {
    body: {
      maxHeight: 'calc(100vh - 200px)',
      overflowY: 'auto',
      overflowX: 'hidden',
      marginInline: -token.paddingXXS,
      paddingInline: token.paddingXXS,
    },
  };
}
