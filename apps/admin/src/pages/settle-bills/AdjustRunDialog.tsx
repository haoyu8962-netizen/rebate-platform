// 【生成补差候选】（adminRunSettleAdjust，fund.settle_adjust，Idempotency-Key，不做二次验证，
// BR-FUND-09「finance 可手动触发」）：选平台与月结账单日（不晚于北京时间今天），只把生成任务排进队列；
// 不动钱，候选稍后由任务写出、批准后才入账。同平台同账单日已有任务在排队或执行时由服务端合并。
import { Form, Select, Typography } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DayField } from '../../components/date-range/index.ts';
import { DIALOG } from '../../components/dialog/index.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { settleBillsTexts } from '../../texts/settle-bills.ts';
import { KeyedWriteModal } from '../fund-ledger/KeyedWriteModal.tsx';
import { isDay } from '../fund-ledger/model.ts';
import { PLATFORMS, beijingDay, refusalText, searchable } from '../fund-ledger/receipts.ts';
import { useKeyedWrite } from '../fund-ledger/useKeyedWrite.ts';
import { useMistypedDays } from '../fund-ledger/useMistypedDays.ts';
import { ADJUST_MARKER, RUNS_URL, type AdjustRun, type AdjustRunRequest } from './adjust.ts';
import { fieldsOf, platformLabel, type PlatformCode } from './model.ts';

const t = settleBillsTexts.adjust.run;

export interface AdjustRunDialogProps {
  readonly clock: MarkerClock;
  readonly onClose: () => void;
  readonly onSubmitted: () => void;
  /** 【去列表核对】 while the result is unknown. */
  readonly onCheck: () => void;
}

export function AdjustRunDialog({
  clock,
  onClose,
  onSubmitted,
  onCheck,
}: AdjustRunDialogProps): ReactElement {
  const id = useId();
  const ids = { platform: `${id}-platform`, day: `${id}-day` };
  const [platform, setPlatform] = useState<PlatformCode>();
  const [day, setDay] = useState('');
  const [errors, setErrors] = useState<{ readonly platform?: string; readonly day?: string }>({});
  const write = useKeyedWrite<AdjustRun>({
    page: ADJUST_MARKER,
    clock,
    onDone: onSubmitted,
    onRefused: (cause) => {
      if (fieldsOf(cause).includes('bill_date')) setErrors({ day: t.dayLate });
      return false;
    },
  });
  const frozen = write.busy || write.unknown;
  const mistyped = useMistypedDays<'day'>();

  const submit = () => {
    const noDate = mistyped.take().size > 0;
    if (noDate) setDay('');
    const dayError =
      noDate || (day !== '' && !isDay(day))
        ? t.dayInvalid
        : day === ''
          ? t.dayRequired
          : day > beijingDay(clock.now())
            ? t.dayLate
            : undefined;
    if (platform === undefined || dayError !== undefined) {
      setErrors({
        ...(platform === undefined ? { platform: t.platformRequired } : {}),
        ...(dayError === undefined ? {} : { day: dayError }),
      });
      return;
    }
    setErrors({});
    const payload: AdjustRunRequest = { platform, bill_date: day };
    write.submit({ url: RUNS_URL, payload });
  };

  const field = (error: string | undefined, name: string) =>
    error === undefined
      ? {}
      : { validateStatus: 'error' as const, help: <span id={`${name}-error`}>{error}</span> };
  const atField = fieldsOf(write.refusal).includes('bill_date');
  return (
    <KeyedWriteModal
      title={t.title}
      width={DIALOG.form}
      write={write}
      submitText={t.submit}
      canSubmit
      dirty={platform !== undefined || day !== ''}
      refusal={write.refusal === undefined || atField ? undefined : refusalText(write.refusal)}
      onSubmit={submit}
      onClose={onClose}
      onCheck={onCheck}
    >
      <Typography.Text type="secondary">{t.note}</Typography.Text>
      <Form component="div" layout="vertical">
        <Form.Item
          label={t.platform}
          htmlFor={ids.platform}
          required
          {...field(errors.platform, ids.platform)}
        >
          <Select<PlatformCode, { readonly label: string; readonly value: PlatformCode }>
            id={ids.platform}
            {...searchable}
            value={platform ?? null}
            virtual={false}
            disabled={frozen}
            placeholder={t.platformPlaceholder}
            options={PLATFORMS.map((item) => ({ value: item, label: platformLabel(item) }))}
            onChange={(value) => {
              setPlatform(value);
              setErrors((now) => (now.day === undefined ? {} : { day: now.day }));
            }}
          />
        </Form.Item>
        <Form.Item
          label={t.day}
          htmlFor={ids.day}
          required
          style={{ marginBottom: 0 }}
          {...field(errors.day, ids.day)}
        >
          <div onChange={(event) => mistyped.note('day', event.target)}>
            <DayField
              id={ids.day}
              value={day}
              disabled={frozen}
              placeholder={t.dayPlaceholder}
              describedBy={errors.day === undefined ? undefined : `${ids.day}-error`}
              onChange={(value) => {
                mistyped.forget('day');
                setDay(value);
                setErrors((now) => (now.platform === undefined ? {} : { platform: now.platform }));
              }}
            />
          </div>
        </Form.Item>
      </Form>
    </KeyedWriteModal>
  );
}
