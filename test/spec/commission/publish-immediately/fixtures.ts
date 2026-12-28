// 旧契约和用例服务分别要求 string 和 Date。仅在此处兼容放宽前的类型，线上入参均为 null。
export function blankTime<T extends string | Date | null>(): T {
  return null as unknown as T;
}

export function requireSeedTime(value: Date | null): asserts value is Date {
  if (value === null) throw new Error('seedVersion 需要明确的生效时间');
}
