// 第 4 批 App 内 H5 规则测试共用的查找工具：getBy* / findBy* 写成断言「页面上恰好有一个这样的元素」
// （*AllBy*：至少有一个）。元素没有出现就是断言失败，和 h5-help/helpers.ts 的 entry() 同一写法；
// testing-library 原来抛的是它自己的查找错误，先红核对不认。查询条件、范围与等待时间都不变。
import {
  type BoundFunctions,
  type queries,
  screen as pageQueries,
  waitFor,
  within as scoped,
} from '@testing-library/react';
import { expect } from 'vitest';

type Finder = (...args: unknown[]) => HTMLElement[];
type WaitOptions = Parameters<typeof waitFor>[1];

function labelOf(by: string, args: readonly unknown[]): string {
  const [matcher, options] = args;
  const name = (options as { name?: unknown } | undefined)?.name;
  return `${by} ${String(matcher)}${name === undefined ? '' : ` ${String(name)}`}`;
}

function asserting<T extends object>(source: T): T {
  return new Proxy(source, {
    get(target, key): unknown {
      const match = typeof key === 'string' ? /^(find|get)(All)?By([A-Z]\w*)$/.exec(key) : null;
      if (match === null) return Reflect.get(target, key);
      const [, kind, all, by = ''] = match;
      const find = Reflect.get(target, `queryAllBy${by}`) as Finder;
      const check = (args: readonly unknown[]): HTMLElement | HTMLElement[] | undefined => {
        const found = find(...args);
        if (all !== undefined) {
          expect(found.length, `至少一个 ${labelOf(by, args)}`).toBeGreaterThan(0);
          return found;
        }
        expect(found.length, `唯一的 ${labelOf(by, args)}`).toBe(1);
        return found[0];
      };
      if (kind === 'get') return (...args: unknown[]) => check(args);
      return (...args: unknown[]) => waitFor(() => check(args.slice(0, 2)), args[2] as WaitOptions);
    },
  });
}

export const screen = asserting(pageQueries);

export function within(element: HTMLElement): BoundFunctions<typeof queries> {
  return asserting(scoped(element));
}
