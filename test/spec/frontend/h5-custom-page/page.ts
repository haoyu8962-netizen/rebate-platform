// 怎么拿到专题页：只从契约路由表按名字查 CustomPage，再用它的 h5_path 从 createAppRoutes() 找到懒加载
// 路由。页面源码的文件名没有定，这里不猜。主干上没有这条路由，每条用例都先红在第一条断言。
import { createElement, type ComponentType, type ReactElement } from 'react';
import { expect } from 'vitest';
import { MemoryRouter } from '../../../../apps/h5/src/entries/app/pages/notices/router.ts';
import { createAppRoutes } from '../../../../apps/h5/src/entries/app/routes.ts';
import { ApiProvider } from '../../../../apps/h5/src/shared/api/app-api.ts';
import type { H5ApiClient } from '../../../../apps/h5/src/shared/api/index.ts';
import {
  createQueryProvider,
  type createQueryClient,
} from '../../../../apps/h5/src/shared/query.ts';
import { contract } from '../bridge-sdk/kit.ts';

type RouteTable = Readonly<Record<string, { h5_path: string | null } | undefined>>;

/** 契约里 CustomPage 的 h5_path；没有登记时红在断言。 */
export function customPagePath(): string {
  const entry = (contract.routes as RouteTable)['CustomPage'];
  expect(entry, '契约路由表里有 CustomPage').toBeDefined();
  const path = entry?.h5_path ?? null;
  expect(path, 'CustomPage 有 h5_path').not.toBeNull();
  return path ?? '';
}

export async function loadCustomPage(): Promise<ComponentType> {
  const path = customPagePath();
  const route = createAppRoutes().find((candidate) => candidate.path === path);
  expect(route, `createAppRoutes() 里有 ${path}`).toBeDefined();
  const loaded = await route?.lazy();
  expect(loaded?.Component, `${path} 的懒加载模块导出 Component`).toBeDefined();
  return loaded?.Component as ComponentType;
}

export function pageElement(options: {
  Component: ComponentType;
  api: H5ApiClient | null;
  client: ReturnType<typeof createQueryClient>;
  url: string;
}): ReactElement {
  const { Component, api, client, url } = options;
  return createQueryProvider(
    createElement(
      ApiProvider,
      { api },
      createElement(MemoryRouter, { initialEntries: [url] }, createElement(Component)),
    ),
    client,
  );
}
