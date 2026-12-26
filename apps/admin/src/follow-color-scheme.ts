import type { ThemeConfig } from 'antd';
import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { createAntdTheme, sameAntdTheme } from './theme.ts';

// The antd theme follows the CSS in effect: rebuilt when the system scheme changes or <html>
// data-theme changes, and only when the resulting theme differs. The tree is never remounted.
// Reduced motion (规划/03 §10.6 第 8 条) switches antd motion off and follows the setting too.
export function useFollowColorScheme(
  setTheme: Dispatch<SetStateAction<ThemeConfig>>,
  reducedMotion: boolean,
): void {
  useEffect(() => {
    const refresh = (): void =>
      setTheme((previous) => {
        const next = createAntdTheme(document.documentElement, { reducedMotion });
        return sameAntdTheme(previous, next) ? previous : next;
      });
    const media =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-color-scheme: dark)')
        : undefined;
    media?.addEventListener('change', refresh);
    const observer = new MutationObserver(refresh);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    // The scheme may have changed between the first render and this effect.
    refresh();
    return () => {
      media?.removeEventListener('change', refresh);
      observer.disconnect();
    };
  }, [setTheme, reducedMotion]);
}
