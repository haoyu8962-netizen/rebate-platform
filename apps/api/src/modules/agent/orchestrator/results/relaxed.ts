// B3-05za · BR-AI-05 细则「追问改条件」/ BR-AI-08: what a no-result relaxation dropped from the
// conditions a chain or result set records — the user's spec and price ceiling only — so that a
// later condition change counts them as the user asked them (放宽只对当次结果有效), while 换一批 /
// 再便宜点 keep running on the effective conditions. The PG store keeps it inside
// the same conditions JSON under one internal key, written and read with them (no other read or
// write); both stores take it out before conditions leave them, so it is never a tool argument, a
// model view, a card or an effective condition. A leaf (schema bounds only): the stores and the
// search decorator import it without a cycle.
import { maxPriceFen, maxSpecLength } from '../../tools/search/schema.ts';
import type { RelaxedConditions, SearchConditions } from './types.ts';

/** The internal key of RelaxedConditions in a stored conditions object (never a search param). */
export const RELAXED_KEY = '$relaxed';

type Args = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Args {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSpec(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && [...value].length <= maxSpecLength();
}

/** BR-AI-08's price range, as shared.ts validPrice (an integer number of fen). */
function isPrice(value: unknown): value is number {
  return (
    Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= maxPriceFen()
  );
}

function relaxed(spec: string | undefined, max: number | undefined): RelaxedConditions | undefined {
  if (spec === undefined && max === undefined) return undefined;
  return {
    ...(spec === undefined ? {} : { spec }),
    ...(max === undefined ? {} : { price_max_fen: max }),
  };
}

/** The valid spec and price ceiling of `value`, nothing else; undefined when it has neither. */
export function relaxedOf(value: unknown): RelaxedConditions | undefined {
  if (!isRecord(value)) return undefined;
  const spec = value['spec'];
  const max = value['price_max_fen'];
  return relaxed(isSpec(spec) ? spec : undefined, isPrice(max) ? max : undefined);
}

/**
 * The spec and ceiling of `behind` (the first spec, the lowest ceiling) as far as restoring them
 * over `effective` would still change it: a spec it lacks; a ceiling it lacks or a lower one —
 * a server-tightened ceiling is never loosened (BR-PRICE-15) — that its floor allows.
 * undefined when nothing is left.
 */
export function relaxedOver(
  effective: Args,
  ...behind: readonly unknown[]
): RelaxedConditions | undefined {
  let spec: string | undefined;
  let max: number | undefined;
  for (const value of behind) {
    const own = relaxedOf(value);
    spec ??= own?.spec;
    const ceiling = own?.price_max_fen;
    if (ceiling !== undefined && (max === undefined || ceiling < max)) max = ceiling;
  }
  const current = effective['price_max_fen'];
  const floor = effective['price_min_fen'];
  const lower =
    max !== undefined && (!isPrice(current) || max < current) && (!isPrice(floor) || max >= floor);
  return relaxed(typeof effective['spec'] === 'string' ? undefined : spec, lower ? max : undefined);
}

/** `args` with what `behind` relaxed put back (BR-AI-05 追问改条件), as far as it still applies. */
export function restored(
  args: Args,
  behind: RelaxedConditions | undefined,
): Record<string, unknown> {
  return { ...args, ...relaxedOver(args, behind) };
}

/** `behind` without its ceiling: the user restated the price, the earlier one no longer counts. */
export function withoutCeiling(
  behind: RelaxedConditions | undefined,
): RelaxedConditions | undefined {
  return relaxed(behind?.spec, undefined);
}

/**
 * The stored JSON object of `conditions`: with what was relaxed behind them under RELAXED_KEY, or
 * exactly the conditions (the shape before B3-05za) when nothing was.
 */
export function toStored(
  conditions: SearchConditions,
  behind: unknown,
): Readonly<Record<string, unknown>> {
  const kept = relaxedOf(behind);
  return kept === undefined ? conditions : { ...conditions, [RELAXED_KEY]: kept };
}

/** A stored conditions object read back: the conditions without RELAXED_KEY, and what it held
 * (checked again). Rows without the key (older ones, purged ones) have nothing relaxed. */
export function fromStored(stored: unknown): {
  readonly conditions: SearchConditions;
  readonly relaxed?: RelaxedConditions;
} {
  if (!isRecord(stored)) return { conditions: stored as SearchConditions };
  const { [RELAXED_KEY]: held, ...conditions } = stored;
  const kept = relaxedOf(held);
  return {
    conditions: conditions as unknown as SearchConditions,
    ...(kept === undefined ? {} : { relaxed: kept }),
  };
}
