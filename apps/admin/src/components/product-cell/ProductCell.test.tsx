import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { ProductCell } from './index.ts';

afterEach(cleanup);

it('[AC-ADMUI-S11-UNIT#1] 商品图加载失败换成占位块，换了地址再试新图', () => {
  const { container, rerender } = render(<ProductCell title="咖啡壶" imageUrl="/a.png" />);
  const image = (): HTMLImageElement | null => container.querySelector('img');
  fireEvent.error(image()!);
  expect(image()).toBeNull();
  expect(container.querySelector('.anticon-picture')).not.toBeNull();
  expect(container.textContent).toBe('咖啡壶');

  rerender(<ProductCell title="咖啡壶" imageUrl="/b.png" />);
  expect(image()?.getAttribute('src')).toBe('/b.png');
});
