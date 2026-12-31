// @vitest-environment jsdom
import { within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { orderTypeLabel } from '../../../../apps/admin/src/pages/commission-rules/model.ts';
import { ROUTE, createServer, detail, type Detail } from '../admin-orders/orders-fixtures.ts';
import { FLOW_TIMEOUT, loaded, mount, section } from '../admin-orders/orders-helpers.ts';

vi.mock('../../../../contracts/texts.admin.default.json', async (importOriginal) => {
  const actual = await importOriginal<{ default: { texts: Record<string, string> } }>();
  const texts = { ...actual.default.texts };
  const replacements = {
    'admin_dict.buy_type.self': '购买甲',
    'admin_dict.buy_type.share': '购买乙',
    'admin_dict.scene_basis.param': '来源甲',
    'admin_dict.user_basis.param': '归属甲',
  };
  for (const [key, name] of Object.entries(replacements)) {
    if (Object.hasOwn(texts, key)) texts[key] = name;
  }
  delete texts['admin_dict.user_basis.claim'];
  return { default: { ...actual.default, texts } };
});

// 纵向 Descriptions 的值在标签下一行的同一列。
function value(label: string, title = '归属信息') {
  const cell = within(section(title)).getByText(label).closest<HTMLTableCellElement>('th, td');
  expect(cell, label).not.toBeNull();
  return cell!.parentElement?.nextElementSibling?.children[cell!.cellIndex]?.textContent?.replace(
    /\s/g,
    '',
  );
}

it(
  '[AC-F1-08czo#3] 归属与分佣快照同格显示对应字典名和编码，缺名或未知只留编码，空值显示横线',
  async () => {
    const order = detail({ user_basis: 'param' });
    const view = await mount(
      createServer(undefined, {
        ...order,
        commission_split: { ...order.commission_split!, order_type: 'share' },
      }),
      ROUTE,
    );
    await loaded();
    expect(value('购买类型')).toBe('购买甲self');
    expect(value('来源依据')).toBe('来源甲param');
    expect(value('归属依据')).toBe('归属甲param');
    expect(value('订单类型', '分佣快照')).toBe('购买乙share');
    view.unmount();

    const fallback = detail({
      buy_type: null,
      scene_basis: 'future_scene' as Detail['scene_basis'],
      user_basis: 'claim',
    });
    fallback.commission_split!.order_type = 'future_type' as NonNullable<
      Detail['commission_split']
    >['order_type'];
    await mount(createServer(undefined, fallback), ROUTE);
    await loaded();
    expect(value('购买类型')).toBe('—');
    expect(value('来源依据')).toBe('future_scene');
    expect(value('归属依据')).toBe('claim');
    expect(value('订单类型', '分佣快照')).toBe('future_type');
  },
  FLOW_TIMEOUT,
);

it('[AC-F1-08czo#4] 分佣规则订单类型跟随购买类型字典，未知编码原样返回', () => {
  expect(orderTypeLabel('self')).toBe('购买甲');
  expect(orderTypeLabel('share')).toBe('购买乙');
  expect(orderTypeLabel('future_type')).toBe('future_type');
});
