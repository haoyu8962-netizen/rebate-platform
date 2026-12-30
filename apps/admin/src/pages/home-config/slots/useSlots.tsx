// The forms beside the JSON text (F1-16a): actions of each listed section, 「add」 and the drawer.
// Every action rewrites the whole text, as the popup files did before, and moves the paths the
// server refused along with their sections. Without readable text all of it is off.
import { Button, Dropdown, Flex, Popconfirm, Typography } from 'antd';
import { useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { homeConfigTexts } from '../../../texts/home-config.ts';
import { parseSections, sectionsText, type Section } from '../model.ts';
import { isRecord, moved, pathsIn, placeAfterMove, renumber, type Json } from './convert.ts';
import { SlotDrawer } from './SlotDrawer.tsx';
import { SLOTS, canAdd, newSection, placeOfNew, slotOf, type Slot } from './slots.ts';

const t = homeConfigTexts.slots;

export interface SlotsOptions {
  readonly pageKey: string;
  readonly text: string;
  readonly disabled: boolean;
  /** Paths of the last refused save that still point into the text. */
  readonly refused: readonly string[];
  /** A form is about to cover the page. */
  readonly onOpen: () => void;
  readonly onApply: (text: string, refused: readonly string[]) => void;
}

interface Open {
  readonly slot: Slot;
  readonly section: Json;
  /** null: not on the page yet. */
  readonly index: number | null;
}

export interface Slots {
  readonly rowActions: (index: number) => ReactNode;
  /** null on a page no form knows. */
  readonly add: ReactElement | null;
  readonly drawer: ReactElement | null;
}

export function useSlots({
  pageKey,
  text,
  disabled,
  refused,
  onOpen,
  onApply,
}: SlotsOptions): Slots {
  const [open, setOpen] = useState<Open>();
  const start = (next: Open) => {
    onOpen();
    setOpen(next);
  };
  const sections = useMemo((): readonly unknown[] | undefined => {
    const parsed = parseSections(text);
    return parsed.ok ? parsed.sections : undefined;
  }, [text]);
  const off = disabled || sections === undefined;
  const now = sections ?? [];

  const apply = (next: readonly unknown[], place: (index: number) => number | undefined) =>
    onApply(sectionsText(next as readonly Section[]), renumber(refused, place));
  const remove = (index: number) =>
    apply(
      now.filter((_, at) => at !== index),
      (at) => (at === index ? undefined : at > index ? at - 1 : at),
    );
  const fill = ({ index }: Open, section: Json | null) => {
    setOpen(undefined);
    if (index === null) {
      if (section === null) return;
      const place = placeOfNew(now);
      apply([...now.slice(0, place), section, ...now.slice(place)], (at) =>
        at >= place ? at + 1 : at,
      );
    } else if (section === null) remove(index);
    // What was refused in it was shown in the form; the next save says what is still wrong.
    else
      apply(
        now.map((one, at) => (at === index ? section : one)),
        (at) => (at === index ? undefined : at),
      );
  };

  const rowActions = (index: number): ReactNode => {
    const section = now[index];
    const slot = slotOf(pageKey, section);
    const name = isRecord(section)
      ? [section['type'], section['id']].filter((one) => typeof one === 'string').join(' ')
      : t.sectionAt(index + 1, '');
    const button = (label: string, blocked: boolean, run?: () => void) => (
      <Button
        size="small"
        type="text"
        aria-label={t.rowAction(label, name)}
        disabled={off || blocked}
        {...(run === undefined ? {} : { onClick: run })}
      >
        {label}
      </Button>
    );
    const move = (by: -1 | 1) => () =>
      apply(moved(now, index, by), (at) => placeAfterMove(at, index, by));
    return (
      <Flex vertical gap={4}>
        <Flex wrap>
          {button(t.edit, slot === undefined, () => {
            if (slot !== undefined && isRecord(section)) start({ slot, section, index });
          })}
          {button(t.up, index === 0, move(-1))}
          {button(t.down, index >= now.length - 1, move(1))}
          <Popconfirm
            title={t.removeTitle}
            description={t.removeNote}
            okText={t.remove}
            cancelText={homeConfigTexts.actions.cancel}
            okButtonProps={{ danger: true }}
            disabled={off}
            onConfirm={() => remove(index)}
          >
            {button(t.remove, false)}
          </Popconfirm>
        </Flex>
        {sections !== undefined && slot === undefined ? (
          <Typography.Text type="secondary">{t.jsonOnly}</Typography.Text>
        ) : null}
      </Flex>
    );
  };

  const offered = SLOTS.filter((slot) => slot.page === pageKey);
  const add =
    offered.length === 0 ? null : (
      <Dropdown
        trigger={['click']}
        disabled={off}
        menu={{
          items: offered.map((slot) => {
            const fits = canAdd(slot, now);
            return {
              key: slot.kind,
              label: fits ? t.kinds[slot.kind] : t.taken(t.kinds[slot.kind]),
              disabled: !fits,
            };
          }),
          onClick: ({ key }) => {
            const slot = offered.find((one) => one.kind === key);
            if (slot !== undefined) start({ slot, section: newSection(slot, now), index: null });
          },
        }}
      >
        <Button size="small" disabled={off}>
          {t.add}
        </Button>
      </Dropdown>
    );

  return {
    rowActions,
    add,
    drawer:
      open === undefined ? null : (
        <SlotDrawer
          slot={open.slot}
          section={open.section}
          added={open.index === null}
          refused={open.index === null ? [] : pathsIn(refused, open.index)}
          onClose={() => setOpen(undefined)}
          onFill={(section) => fill(open, section)}
        />
      ),
  };
}
