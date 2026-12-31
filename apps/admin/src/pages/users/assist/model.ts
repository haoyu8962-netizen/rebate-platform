// 客服代办各对话框共用的判断：手机号与昵称的本地检查、服务端拒绝原因的说明。
import { AdminApiError } from '../../../providers/data/index.ts';
import { writeOutcomeUnknown } from '../../../providers/data/write-outcome.ts';
import { dictName } from '../../../providers/dict/index.ts';
import { usersTexts } from '../../../texts/users.ts';
import { fieldsOf, type WriteFailure } from '../relations/parts.tsx';

const t = usersTexts.assist;

export const PROFILE_PERMISSION = 'user.phone_change';
export const REALNAME_PERMISSION = 'user.realname_fix';
export const COPIES_PERMISSION = 'user.data_export';
/** 下载副本还要求它：副本里有完整手机号。 */
export const REVEAL_PERMISSION = 'pii.reveal_phone';

/** 副本状态与交付方式的名字只从后台字典取，缺键显示编码（BR-TEXT-25）。 */
export const copyStatusName = (status: string): string =>
  dictName('personal_data_copy_status', status) ?? status;
export const copyDeliveryName = (delivery: string): string =>
  dictName('personal_data_copy_delivery', delivery) ?? delivery;

const SEPARATORS = /[\s\u200B-\u200D\uFEFF\-\u2010-\u2015]/gu;
const MAINLAND_MOBILE = /^(?:\+86|0086|86)?(1[3-9]\d{9})$/;

/** 11 位大陆手机号（BR-ID-05 规范化）；服务端仍会再规范化、再校验。 */
export function mobileOf(input: string): string | undefined {
  return MAINLAND_MOBILE.exec(input.normalize('NFKC').replace(SEPARATORS, ''))?.[1];
}

/** 前 3 后 4（BR-ID-33）。 */
export function maskMobile(phone: string): string {
  return `${phone.slice(0, 3)}****${phone.slice(-4)}`;
}

export const NICKNAME_MAX = 16;

/** 昵称按扩展字形簇计（BR-ID-44：组合表情算 1 个字），去首尾空白后。 */
export function nicknameLength(nickname: string): number {
  return Array.from(new Intl.Segmenter('zh', { granularity: 'grapheme' }).segment(nickname.trim()))
    .length;
}

export function reasonOf(cause: unknown): string | undefined {
  if (!(cause instanceof AdminApiError)) return undefined;
  const data = cause.data;
  return typeof data === 'object' &&
    data !== null &&
    'reason' in data &&
    typeof data.reason === 'string'
    ? data.reason
    : undefined;
}

export function codeOf(cause: unknown): number | undefined {
  return cause instanceof AdminApiError && cause.kind === 'api' ? cause.code : undefined;
}

export const refusal = (text: string): WriteFailure => ({ unknown: false, text });

/** 不属于某一个输入框、各对话框相同的失败。 */
export function commonFailure(cause: unknown): WriteFailure {
  const code = codeOf(cause);
  if (code === 10403) return refusal(t.forbidden);
  if (code === 20001 && fieldsOf(cause).includes('user_id')) return refusal(t.userMissing);
  if (code === 30419) {
    const reason = reasonOf(cause);
    if (reason === 'account_deleting') return refusal(t.accountDeleting);
    if (reason === 'account_deleted') return refusal(t.accountDeleted);
  }
  return writeOutcomeUnknown(cause) ? { unknown: true, text: t.unknown } : refusal(t.failed);
}
