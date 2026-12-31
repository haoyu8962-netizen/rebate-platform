// 日期框里手输了不存在的日期（如 2026-02-30）时，日期控件不上报，失焦后又显示回原来的日期；不管它，提交或
// 查询就会按原来的日期（或不带日期）发出去。这里记下哪些框里的字不是日期，点提交时先拦下并清空那一格。
import { useRef } from 'react';
import { isDay } from './model.ts';

export interface MistypedDays<Field extends string> {
  /** The box of `field` was typed into (`onChange` of an element around it). */
  note(field: Field, box: EventTarget): void;
  /** A date was picked for `field`, or the form was cleared (no field). */
  forget(field?: Field): void;
  /** The fields holding text that is no date; each is told once, its box is then emptied. */
  take(): ReadonlySet<Field>;
}

export function useMistypedDays<Field extends string>(): MistypedDays<Field> {
  const marked = useRef<ReadonlySet<Field>>(new Set());
  const without = (field: Field) => new Set([...marked.current].filter((item) => item !== field));
  return {
    note(field, box) {
      if (!(box instanceof HTMLInputElement)) return;
      const typed = box.value.trim();
      marked.current =
        typed === '' || isDay(typed) ? without(field) : new Set([...marked.current, field]);
    },
    forget(field) {
      marked.current = field === undefined ? new Set() : without(field);
    },
    take() {
      const taken = marked.current;
      marked.current = new Set();
      return taken;
    },
  };
}
