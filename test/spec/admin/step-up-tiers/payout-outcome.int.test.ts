import { it } from 'vitest';
import {
  answer,
  approved,
  expectExecuted,
  expectRejected,
  fixture,
  newKey,
  payee,
  PLENTY,
  seedW,
  setSwitch,
  suite,
  withBatchAdmin,
} from '../../payout/admin-payout-batch/batch-harness.ts';

const s = suite();

it('[AC-B1-18l#17] 打款应答 code 0 且 outcome rejected 释放凭证，随后成功才核销', async () => {
  const f = fixture(s);
  await withBatchAdmin(f, async (h) => {
    const who = await payee(f, h);
    const first = await approved(f, h, who);
    const next = await approved(f, h, who);
    await seedW(f, { fen: PLENTY });
    const stepUp = await h.stepUp(h.executor);
    await setSwitch(f, 'payout.enabled', false);
    await expectRejected(await h.execute([first.id], { stepUp, key: newKey() }), 'payout_disabled');

    await setSwitch(f, 'payout.enabled', true);
    await expectExecuted(await h.execute([first.id], { stepUp, key: newKey() }), {
      paying: [first.id],
    });
    await answer(await h.execute([next.id], { stepUp, key: newKey() }), 10003, { tier: 'strict' });
  });
}, 30_000);
