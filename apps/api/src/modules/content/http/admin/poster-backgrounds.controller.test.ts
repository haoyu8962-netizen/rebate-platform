import { HttpException } from '@nestjs/common';
import { expect, it, vi } from 'vitest';
import {
  AdminOperationGuard,
  type AdminActor,
  type AdminOperationInput,
  type AdminOperationResponse,
} from '../../../platform/index.ts';
import {
  PosterBackgroundAdmin,
  PosterBackgroundConflictError,
  PosterBackgroundFieldsError,
  PosterBackgroundNotFoundError,
  PosterBackgroundRejectedError,
} from '../../application/poster-background-admin.ts';
import { AdminPosterBackgroundsController } from './poster-backgrounds.controller.ts';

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

const ID = '0199a3b4-5c6d-7000-8a0b-1c2d3e4f6b02';

function fixture() {
  const guard = new FakeGuard();
  const isMultipart = vi.fn(() => true);
  const request = { id: 'trace-1', ip: '127.0.0.1', isMultipart } as never;
  const admin = {
    list: vi.fn(() => Promise.resolve('list')),
    upload: vi.fn(() => Promise.resolve('upload')),
    review: vi.fn(() => Promise.resolve('review')),
    disable: vi.fn(() => Promise.resolve('disable')),
  };
  const controller = new AdminPosterBackgroundsController(
    guard,
    admin as unknown as PosterBackgroundAdmin,
  );
  const calls = {
    list: () => controller.list(request, { page: 2 }),
    upload: () => controller.upload(request),
    review: () => controller.review(request, ID, { result: 'approved' }),
    disable: () => controller.disable(request, ID),
  };
  return { guard, admin, isMultipart, calls };
}

const NAMES = ['list', 'upload', 'review', 'disable'] as const;

it('[AC-B1-15zg] all four run under content.poster without step-up, as the verified admin', async () => {
  const f = fixture();
  for (const name of NAMES) {
    expect(await f.calls[name]()).toEqual({ code: 0, msg: '', data: name, trace_id: 'trace-1' });
  }
  expect(f.guard.calls).toEqual(
    NAMES.map(() => ({ request: expect.anything(), permission: 'content.poster' })),
  );
  const actor = { appId: 'app', adminId: 'admin-1', loginName: 'ops', ip: '127.0.0.1' };
  expect(f.admin.list).toHaveBeenCalledWith('app', { page: 2 });
  expect(f.admin.review).toHaveBeenCalledWith(actor, ID, { result: 'approved' });
  expect(f.admin.disable).toHaveBeenCalledWith(actor, ID);
});

it('[AC-B1-15zg] a refused permission reaches neither the service nor the body', async () => {
  const f = fixture();
  f.guard.refuse = true;
  for (const name of NAMES) {
    await expect(f.calls[name]()).rejects.toMatchObject({ status: 403 });
    expect(f.admin[name]).not.toHaveBeenCalled();
  }
  expect(f.isMultipart).not.toHaveBeenCalled();
});

it.each<[string, Error, number, object]>([
  [
    'file',
    new PosterBackgroundRejectedError('dimensions'),
    400,
    { code: 20001, data: { fields: ['file'], reason: 'dimensions' } },
  ],
  [
    'note',
    new PosterBackgroundFieldsError(['note']),
    400,
    { code: 20001, data: { fields: ['note'] } },
  ],
  ['unknown id', new PosterBackgroundNotFoundError(), 404, { code: 30701 }],
  [
    'status moved on',
    new PosterBackgroundConflictError(),
    409,
    { code: 20902, data: { resource: 'poster_background' } },
  ],
])('[AC-B1-15zg] maps a refusal: %s', async (_name, error, status, body) => {
  const f = fixture();
  f.admin.review.mockRejectedValueOnce(error);
  const caught: unknown = await f.calls.review().catch((thrown: unknown) => thrown);
  if (!(caught instanceof HttpException)) throw new Error('expected an HttpException');
  expect(caught.getStatus()).toBe(status);
  expect(caught.getResponse()).toMatchObject({ ...body, trace_id: 'trace-1' });
});
