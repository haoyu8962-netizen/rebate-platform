import { waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import { RISK_PATH, type Server } from '../admin-user-risk-state/risk-fixtures.ts';
import { settled, stepUpDialogs, verify } from '../admin-user-risk-state/risk-helpers.ts';
import { SHORT, holdSudo } from './union-requests.ts';

// 不合法的原因可能被表单直接拦下，只在真正发出 PUT 时消耗下一次 10003。
export function checkUnfreezeReasons(server: Server) {
  function next() {
    const verified = server.verifies().length;
    return holdSudo(server, 'PUT', RISK_PATH, {
      submitted: server.writes().length,
      verified,
      token: `stepup-pass-${verified + 1}`,
    });
  }

  let held = next();
  async function complete() {
    try {
      await waitFor(held.first, SHORT);
      expect(stepUpDialogs()).toEqual([]);
    } finally {
      held.release();
    }
    await waitFor(() => expect(stepUpDialogs()).toHaveLength(1), SHORT);
    expect(server.answerOf(held.first())).toBe(10003);
    await verify(server);
    await waitFor(held.replayed, SHORT);
    await settled(server);
    const write = held.replayed();
    if (server.answerOf(write) === 20001) held = next();
    return write;
  }
  return { complete };
}
