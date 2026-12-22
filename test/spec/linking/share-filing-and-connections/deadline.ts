import { expect } from 'vitest';

export async function within<T>(work: Promise<T>, ms = 6000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    const outcome = await Promise.race([work.then((value) => ({ value })), expired]);
    expect(outcome, `应在 ${ms} 毫秒内完成`).not.toBeNull();
    return outcome!.value;
  } finally {
    clearTimeout(timer);
  }
}
