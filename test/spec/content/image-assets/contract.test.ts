import { expect, it } from 'vitest';
import { CONTRACT_ROUTE_SCHEMAS } from '../../../../apps/api/src/modules/platform/validation/route-schemas.gen.ts';
import { contract, PREFIX, ROUTE } from './kit.ts';

const METHODS = ['get', 'put', 'post', 'delete', 'patch'];

it('[AC-B1-36b#1] 契约登记 adminUploadImageAsset：已实现、后台鉴权、不要二次验证，purpose 只有两个取值', async () => {
  const operation = (await contract()).paths[ROUTE]?.['post'];
  expect(operation, `POST ${ROUTE}`).toBeDefined();
  expect(operation).toMatchObject({
    operationId: 'adminUploadImageAsset',
    'x-auth': 'admin',
    security: [{ adminBearerAuth: [] }],
    requestBody: { content: { 'multipart/form-data': expect.any(Object) } },
  });
  expect(operation).not.toHaveProperty('x-implementation');
  expect(operation).not.toHaveProperty('x-step-up');
  const parameters = (operation!.parameters ?? []) as {
    name: string;
    schema?: { enum?: string[] };
  }[];
  expect(parameters.map((p) => p.name.toLowerCase())).not.toContain('x-step-up-token');
  const purpose = parameters.find((p) => p.name === 'purpose');
  expect([...(purpose?.schema?.enum ?? [])].sort()).toEqual(['page_icon', 'page_image']);
  expect(CONTRACT_ROUTE_SCHEMAS).toHaveProperty('adminUploadImageAsset');
});

it('[AC-B1-36b#2] 图片素材只有上传一个操作，没有列表、删除、复用接口', async () => {
  const operations = Object.entries((await contract()).paths)
    .filter(([path]) => path === PREFIX || path.startsWith(`${PREFIX}/`))
    .flatMap(([path, item]) =>
      Object.keys(item)
        .filter((method) => METHODS.includes(method))
        .map((method) => `${method} ${path}`),
    );
  expect(operations).toEqual([`post ${ROUTE}`]);
});
