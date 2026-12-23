import { within } from '@testing-library/react';
import { expect } from 'vitest';
import { createServer, detail } from '../admin-claims/claims-fixtures.ts';
import * as claims from '../admin-claims/claims-helpers.ts';
import { TARGET, createServer as switchesServer, item } from '../admin-kill-switches/fixtures.ts';
import * as switches from '../admin-kill-switches/helpers.ts';

function tableCell(row: HTMLElement, title: string): HTMLElement {
  const table = row.closest('table');
  expect(table, title).not.toBeNull();
  const headings = within(table!).queryAllByRole('columnheader');
  const index = headings.findIndex((node) => node.textContent?.trim() === title);
  expect(index, title).toBeGreaterThanOrEqual(0);
  const cell = within(row).queryAllByRole('cell')[index];
  expect(cell, title).toBeDefined();
  return cell!;
}

export function cellText(row: HTMLElement, title: string): string {
  return tableCell(row, title).textContent?.trim() ?? '';
}

// 用时间对应各条证据，定位行时不依赖场景名或编码。
export async function reviewSceneCells(): Promise<HTMLElement[]> {
  const claim = detail();
  const scenes = ['search', 'detail', 'clipboard', 'watch_alert', 'wechat_bot'] as const;
  const times = ['10:58', '10:57', '10:56', '10:55', '10:54'];
  const links = scenes.map((scene, i) => ({
    at: `2026-10-05T${times[i]}:12+08:00`,
    scene,
  }));
  claim.items[0]!.evidence_links = links.slice(0, 3);
  claim.items[1]!.evidence_links = links.slice(3);
  await claims.review(createServer(undefined, claim));
  const rows = within(claims.mainElement()).queryAllByRole('row');
  return times.map((time) => {
    const found = rows.filter((row) => row.textContent?.includes(`2026-10-05 ${time}`));
    expect(found, time).toHaveLength(1);
    return tableCell(found[0]!, '场景');
  });
}

export async function reviewScenes(): Promise<string[]> {
  return (await reviewSceneCells()).map((cell) => cell.textContent?.trim() ?? '');
}

export const ALIPAY = 'pay.channel_enabled.alipay';
export const WECHAT = 'pay.channel_enabled.wechat_pay';
export const SALES_JD = 'detail.sales.enabled.jd';

export async function showSwitches(): Promise<void> {
  await switches.mount(switchesServer([item(TARGET), item(ALIPAY), item(WECHAT), item(SALES_JD)]));
  await switches.loaded(WECHAT);
}

export function switchName(key: string): string {
  return cellText(switches.row(key), '功能 / 开关键');
}
