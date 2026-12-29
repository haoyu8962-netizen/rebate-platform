import { act, fireEvent, within } from '@testing-library/react';
import { expect } from 'vitest';
import { click, copy, main } from '../admin-commission-rules/helpers.ts';

export const immediate = '发布后立即生效';
export const scheduled = '指定时间';

function mode() {
  const page = within(main());
  const controls = ['radiogroup', 'group', 'combobox'].flatMap((role) =>
    page.queryAllByRole(role, { name: '生效方式' }),
  );
  expect(controls, '版本参数中的生效方式').toHaveLength(1);
  const control = controls[0]!;
  let section = control.parentElement;
  while (section && section !== main() && !copy(section).includes('版本参数')) {
    section = section.parentElement;
  }
  expect(section && section !== main(), '生效方式在版本参数内').toBe(true);
  return control;
}

export function expectMode(label: string) {
  const control = mode();
  if (control instanceof HTMLSelectElement) {
    expect([...control.options].map(copy).sort()).toEqual([scheduled, immediate].sort());
    expect([...control.selectedOptions].map(copy)).toEqual([label]);
  } else if (control.matches('[role="combobox"]')) {
    expect(copy(control.closest<HTMLElement>('.ant-select') ?? control)).toContain(label);
  } else {
    const group = within(control);
    expect(group.queryAllByRole('radio')).toHaveLength(2);
    for (const name of [scheduled, immediate]) {
      expect(group.queryAllByRole('radio', { name, checked: name === label })).toHaveLength(1);
    }
  }
  return control;
}

export async function choose(label: string) {
  const control = mode();
  if (control instanceof HTMLSelectElement) {
    const target = [...control.options].find((option) => copy(option) === label);
    expect(target).toBeDefined();
    await act(async () => {
      fireEvent.change(control, { target: { value: target!.value } });
    });
  } else if (control.matches('[role="combobox"]')) {
    await act(async () => {
      fireEvent.mouseDown(control);
    });
    const options = [
      ...document.querySelectorAll<HTMLElement>(
        '.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content',
      ),
    ];
    expect(options.map(copy).sort()).toEqual([scheduled, immediate].sort());
    await click(options.find((item) => copy(item) === label)!);
  } else {
    const options = within(control).queryAllByRole('radio', { name: label });
    expect(options).toHaveLength(1);
    await click(options[0]!);
  }
  expectMode(label);
}
