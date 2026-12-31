// Made-up contents for the two kinds of mixed files (isMixedPath, CT-06flow). Only the paths are
// real, because the rules go by them: nothing here follows the wording or the code of the apps.
export const UNION = 'apps/api/src/modules/union/infra/pdd';
export const MAPPING = `${UNION}/goods.ts`;
export const MAPPING_TEST = `${UNION}/goods-image.test.ts`;
export const ORDERS = 'apps/admin/src/texts/orders.ts';

export const MAPPING_TEXT = `// sample
export const toItem = (row: Row, shop: Row) => ({
  price_fen: fen(field(row, 'sale_price')) * 2n,
  main_image_url: field(row, 'image_url'),
  image_urls: field(row, 'image_urls'),
  ...shopNameField(field(shop, 'shop_name')),
});
`;
/** Another image field; then a price beside it. */
export const MAPPING_NEXT = MAPPING_TEXT.replace("'image_url'", "'thumb_url'");
export const MAPPING_MONEY = MAPPING_NEXT.replace('* 2n', '* 3n');

export const ORDERS_TEXT = `export const texts = {
  title: '商品列表',
  split: '分佣',
  fee: '佣金',
  hold: '确认暂停',
  total: (n: number): string => \`共 \${n} 条\`,
};
`;
/** Another title; a funds text. */
export const ORDERS_NEXT = ORDERS_TEXT.replace('商品列表', '商品查询');
export const ORDERS_MONEY = ORDERS_TEXT.replace("'佣金'", "'商品'");
