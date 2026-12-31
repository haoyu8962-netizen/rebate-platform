import { HttpException } from '@nestjs/common';
import { pino } from 'pino';
import { expect, it, vi } from 'vitest';
import {
  AdminOperationGuard,
  type AdminActor,
  type AdminOperationInput,
  type AdminOperationResponse,
  type AuditInput,
} from '../../../platform/index.ts';
import { ImageAssetUploader } from '../../application/image-asset-uploader.ts';
import { AdminImageAssetsController } from './image-assets.controller.ts';

const BASE = 'https://media.example.invalid';

class FakeGuard extends AdminOperationGuard {
  readonly calls: AdminOperationInput[] = [];
  refuse = false;

  override async run(
    input: AdminOperationInput,
    business: (actor: AdminActor) => Promise<AdminOperationResponse>,
  ): Promise<AdminOperationResponse> {
    this.calls.push(input);
    if (this.refuse) throw new HttpException({ code: 10403, msg: 'refused', trace_id: 't' }, 403);
    return business({ adminId: 'admin-1', appId: 'app', isSuper: false, loginName: 'ops' });
  }
}

/** A request whose one part `file` holds `bytes`. */
function requestOf(bytes: Uint8Array) {
  const isMultipart = vi.fn(() => true);
  const request = {
    id: 'trace-1',
    ip: '127.0.0.1',
    headers: {},
    raw: { on: vi.fn(), removeListener: vi.fn(), unpipe: vi.fn() },
    routeOptions: { bodyLimit: 1_048_576 },
    isMultipart,
    async *parts() {
      yield {
        type: 'file',
        fieldname: 'file',
        filename: 'x.bin',
        mimetype: 'text/plain',
        toBuffer: () => Promise.resolve(Buffer.from(bytes)),
      };
    },
  };
  return { request: request as never, isMultipart };
}

function fixture() {
  const guard = new FakeGuard();
  const audits: AuditInput[] = [];
  const uploader = new ImageAssetUploader({
    media: { put: () => Promise.resolve({ url: 'unused' }) },
    audit: {
      append: (input) => {
        audits.push(input);
        return Promise.resolve();
      },
    },
    mediaPublicBaseUrl: BASE,
    logger: pino({ level: 'silent' }),
    monotonicMs: () => 0,
  });
  return { guard, audits, controller: new AdminImageAssetsController(guard, uploader) };
}

async function refusedWith(promise: Promise<unknown>): Promise<unknown> {
  const error: unknown = await promise.catch((caught: unknown) => caught);
  if (!(error instanceof HttpException)) throw new Error('expected an HttpException');
  expect(error.getStatus()).toBe(400);
  return error.getResponse();
}

const PNG = new Uint8Array(33);
PNG.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
PNG.set([0, 0, 0, 200, 0, 0, 0, 100], 16);

it('[AC-B1-36b] uploads under content.page without step-up, as the verified admin', async () => {
  const f = fixture();
  const response = await f.controller.upload(requestOf(PNG).request, 'page_image');
  expect(response).toMatchObject({
    code: 0,
    data: { bytes: 33, width: 200, height: 100 },
    trace_id: 'trace-1',
  });
  expect(f.guard.calls).toEqual([{ request: expect.anything(), permission: 'content.page' }]);
  expect(f.audits).toMatchObject([{ appId: 'app', actor: 'admin-1', ip: '127.0.0.1' }]);
});

it('[AC-B1-36b] a refused permission never reads the body', async () => {
  const f = fixture();
  f.guard.refuse = true;
  const { request, isMultipart } = requestOf(PNG);
  await expect(f.controller.upload(request, 'page_image')).rejects.toMatchObject({ status: 403 });
  expect(isMultipart).not.toHaveBeenCalled();
});

it('[AC-B1-36b] refusals name the file with a reason, or the purpose', async () => {
  const f = fixture();
  expect(await refusedWith(f.controller.upload(requestOf(PNG).request, 'page_icon'))).toMatchObject(
    { code: 20001, data: { fields: ['file'], reason: 'dimensions' } },
  );
  const purpose = await refusedWith(f.controller.upload(requestOf(PNG).request, 'avatar'));
  expect(purpose).toMatchObject({ code: 20001, trace_id: 'trace-1' });
  expect((purpose as { data: unknown }).data).toEqual({ fields: ['purpose'] });
  expect(f.audits).toEqual([]);
});
