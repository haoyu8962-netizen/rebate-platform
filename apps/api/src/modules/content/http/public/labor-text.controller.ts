// F1-08czf: GET /legal/labor-agreement/<sha256>.txt, the labor agreement file behind
// legal.labor_agreement.text_url (BR-WDR-31). The apps fetch it bare: no token, signature, X-App-Id
// or cookie, no redirect followed, only 200 accepted, and they compare the SHA-256 of the raw bytes.
// So it stands outside the client contract (no operationId, no route schema; the entry's request
// checks leave such a route alone) and answers the stored bytes with nothing added or converted.
// Published text only, addressed by digest: immutable, cacheable for good. An unknown name is 404.
import { Controller, Get, HttpException, Inject, Param, Req, Res } from '@nestjs/common';
import { LABOR_TEXT_PATH, laborTextDigestOf } from '../../domain/agreements/labor-text-file.ts';

/** Nest token of the read: digest → stored bytes, null when no published file has it. */
export const LABOR_TEXT_READER = Symbol('CONTENT_LABOR_TEXT_READER');
export type LaborTextReader = (sha256: string) => Promise<Buffer | null>;

interface TextRequest {
  readonly id: string;
}

export interface LaborTextReply {
  code(statusCode: number): LaborTextReply;
  headers(values: Readonly<Record<string, string>>): LaborTextReply;
  send(payload: Buffer): unknown;
}

export const LABOR_TEXT_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'content-type': 'text/plain; charset=utf-8',
  'cache-control': 'public, max-age=31536000, immutable',
  'x-content-type-options': 'nosniff',
});

export class LaborTextController {
  readonly #read: LaborTextReader;

  constructor(read: LaborTextReader) {
    this.#read = read;
  }

  async file(request: TextRequest, fileName: string, reply: LaborTextReply): Promise<void> {
    const sha256 = laborTextDigestOf(fileName);
    const content = sha256 === null ? null : await this.#read(sha256);
    if (content === null) {
      throw new HttpException(
        { code: 30701, msg: '页面或内容不存在', data: {}, trace_id: request.id },
        404,
      );
    }
    reply.code(200).headers(LABOR_TEXT_HEADERS).send(content);
  }
}

// Plain decorator calls keep the test project's erasable-syntax compilation compatible.
{
  const prototype = LaborTextController.prototype;
  const file = Object.getOwnPropertyDescriptor(prototype, 'file')!;
  Inject(LABOR_TEXT_READER)(LaborTextController, undefined, 0);
  Req()(prototype, 'file', 0);
  Param('file')(prototype, 'file', 1);
  Res()(prototype, 'file', 2);
  Get(':file')(prototype, 'file', file);
  Controller(LABOR_TEXT_PATH)(LaborTextController);
}
