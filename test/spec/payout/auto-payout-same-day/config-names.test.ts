import { expect, it } from 'vitest';
import { configItemNames } from '../../../../apps/admin/src/texts/config-center-names.ts';
import {
  BILL_SUPPORTED,
  LIMITS_SUPPORTED,
  RECON_REQUIRED_DAYS,
  STATUS_CODES_SUPPORTED,
} from '../auto-config/kit.ts';

it('[AC-B2-11g#11] 后台只把限额和失败码列为自动到账前提，账单和对账天数注明不影响开启', () => {
  for (const key of [LIMITS_SUPPORTED, STATUS_CODES_SUPPORTED]) {
    expect(configItemNames[key], key).toContain('自动到账前提');
    expect(configItemNames[key], key).not.toContain('不影响开启');
  }
  for (const key of [BILL_SUPPORTED, RECON_REQUIRED_DAYS]) {
    expect(configItemNames[key], key).toContain('不影响开启');
    expect(configItemNames[key], key).not.toContain('自动到账前提');
  }
});
