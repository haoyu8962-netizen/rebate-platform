// F1-08cp（界面把关 G5）：关闭 / 核销 / 扣回对话框的主体限高、超出时在主体内部竖向滚动，红色那条与结果未知
// 提示同时出现时标题与底部按钮仍在小屏可视区内；内容不超高时观感不变。横向不滚动；左右各留一点内边距
// （再用等量负外边距抵掉，宽度不变），免得滚动容器裁掉输入框的聚焦描边。
// 界面把关 r2：没被动态码弹窗盖住时，结果未知提示刚出现、红色那条刚出现或换了文字、或从被盖住回来而这两样
// 有其一在，把主体这个滚动容器自己滚到底（只设它的 scrollTop，不动外层、不动焦点），免得小屏上最新状态与
// 【重新读取】落在折叠线以下；状态行变化、点【重新读取】、字段错误与其他重渲染都不滚。
import { theme } from 'antd';
import { useLayoutEffect, useRef, type CSSProperties, type RefObject } from 'react';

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

/** What decides whether the dialog's body is scrolled to its end. */
export interface RevealState {
  /** The step-up dialog is open above this one. */
  readonly covered: boolean;
  /** The unknown-outcome notice is shown. */
  readonly unknown: boolean;
  /** The red line's text, if any. */
  readonly error: string | undefined;
}

/**
 * Scrolls the Modal body that holds `anchor` to its end when, while not covered, the unknown-outcome
 * notice appears, the red line appears or changes its text, or the dialog stops being covered with
 * either of them shown. Nothing else (the notice's state line, 【重新读取】, a field error, any other
 * render) scrolls it: the effect runs only when one of these three values changes. Without that
 * body, nothing is done.
 */
export function useRevealNotices(
  anchor: RefObject<HTMLElement | null>,
  { covered, unknown, error }: RevealState,
): void {
  const seen = useRef<RevealState>({ covered, unknown: false, error: undefined });
  useLayoutEffect(() => {
    const before = seen.current;
    seen.current = { covered, unknown, error };
    if (covered) return;
    const reveal =
      (unknown && !before.unknown) ||
      (error !== undefined && error !== before.error) ||
      (before.covered && (unknown || error !== undefined));
    if (!reveal) return;
    const body = anchor.current?.closest<HTMLElement>('.ant-modal-body');
    if (body === null || body === undefined) return;
    body.scrollTop = body.scrollHeight;
  }, [anchor, covered, unknown, error]);
}
