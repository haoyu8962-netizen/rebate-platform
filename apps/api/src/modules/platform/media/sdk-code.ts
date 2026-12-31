// What a log line may say of an SDK error (B1-30b, B1-30e). Apart from ./oss-sdk.ts, which the rule
// tests replace.
const SDK_CODE = /^[A-Za-z]{1,64}$/;

/** The `code` of an SDK error when it is a plain word; never its message, which names the request. */
export function sdkCodeOf(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined;
  return typeof error.code === 'string' && SDK_CODE.test(error.code) ? error.code : undefined;
}
