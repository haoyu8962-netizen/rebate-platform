// 【新建调账】抽屉（adminCreateAdjustment 新建形状，fund.adjust，一步提交并生效）：用户 ID、方向（调增 /
// 调减）、金额（元，只经 @couli/money 换成整数分，不设上限）、原因码（对账修正 / 打款追回 / 其他）、关联单据
// （单据类型 + 单据号逐张添加，≤ 10、不重复）、原因说明、对方科目（只对账修正与其他，四选一；联盟应收另选
// 平台）。本地校验不过不发任何请求；通过后二次验证（短信；没登记验证手机号时改用动态码）、只发一次 POST
// （流程见 useAdjustmentWrite）。
// 写入被拒时抽屉保留、已填不丢；成功后由页面关抽屉、提示新单号与调账前后可用余额并刷新列表。
// 结果未知（没拿到带统一外壳的回答）时所有输入锁定、不能关闭，只有【重试】（原键原请求体）与【去列表核对】。
import { DeleteOutlined, LoadingOutlined, PlusOutlined } from '@ant-design/icons';
import {
  Alert,
  Button,
  Drawer,
  Flex,
  Form,
  Input,
  Modal,
  Radio,
  Select,
  Table,
  Typography,
  theme,
} from 'antd';
import { useId, useRef, useState, type ReactElement } from 'react';
import { DRAWER, drawerWidth, useRevealField } from '../../components/dialog/index.ts';
import { plannedButtonProps } from '../../components/planned/index.ts';
import { useStepUpWaived } from '../../components/step-up/waiver.ts';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { adjustmentsTexts } from '../../texts/adjustments.ts';
import { stepUpTexts } from '../../texts/step-up.ts';
import { directionLabel, platformLabel, reasonLabel, refTypeLabel } from './model.ts';
import { useAdjustmentWrite } from './useAdjustmentWrite.tsx';
import { WriteNotices } from './WriteNotices.tsx';
import {
  CHOOSABLE_REASONS,
  CHOOSABLE_SUBJECTS,
  EMPTY_NEW,
  MAX_NOTE,
  PLATFORMS,
  REF_TYPES,
  amountFen,
  checkNew,
  feedback,
  hasErrors,
  needsSubject,
  newBody,
  refAddError,
  writeErrorText,
  yuanOf,
  type ChoosableReason,
  type ChoosableSubject,
  type Direction,
  type Executed,
  type NewDraft,
  type NewErrors,
  type PlatformCode,
  type Ref,
  type RefType,
} from './write.ts';

const w = adjustmentsTexts.write;
const l = w.labels;

export interface CreateDrawerProps {
  readonly open: boolean;
  /** adminCreateAdjustment is still planned: the submit is greyed out. */
  readonly planned: boolean;
  /** The page's injected clock: the moment of the result-unknown marker (F1-08at). */
  readonly clock: MarkerClock;
  readonly onClose: () => void;
  readonly onCreated: (executed: Executed) => void;
  /** 【去列表核对】 while the result is unknown: close and read the list again. */
  readonly onCheck: () => void;
}

/** The checked fields in the order they are shown. */
const FIELDS = [
  'user',
  'direction',
  'amount',
  'reason',
  'refs',
  'note',
  'subject',
  'platform',
] as const satisfies readonly (keyof NewErrors)[];

const DIRECTIONS: readonly Direction[] = ['increase', 'decrease'];

/** One opening of the drawer (the page mounts a new one for every opening: an empty form). */
export function CreateDrawer({
  open,
  planned,
  onClose,
  onCreated,
  onCheck,
  clock,
}: CreateDrawerProps): ReactElement {
  const { token } = theme.useToken();
  const ids = {
    user: useId(),
    direction: useId(),
    amount: useId(),
    reason: useId(),
    refType: useId(),
    refId: useId(),
    note: useId(),
    subject: useId(),
    platform: useId(),
    phone: useId(),
  };
  const [draft, setDraft] = useState<NewDraft>(EMPTY_NEW);
  const [refType, setRefType] = useState<RefType>();
  const [refId, setRefId] = useState('');
  const [addError, setAddError] = useState<string>();
  /** After the first press of submit the local checks are shown (and kept up to date). */
  const [checked, setChecked] = useState(false);
  const [writeError, setWriteError] = useState<string>();
  const [modal, modalHolder] = Modal.useModal();
  const reveal = useRevealField();
  /** The discard question is open (Esc pressed twice asks once). */
  const asking = useRef(false);

  const fen = amountFen(draft.amount);
  const user = draft.user.trim();
  const booking =
    user !== '' && draft.direction !== undefined && fen !== undefined && draft.reason !== undefined
      ? ([user, directionLabel(draft.direction), yuanOf(fen), reasonLabel(draft.reason)] as const)
      : undefined;
  const waived = useStepUpWaived();
  const write = useAdjustmentWrite({
    operation: w.createOperation,
    confirmDetails: booking === undefined ? [] : w.confirmDetails(...booking),
    confirmWarning: w.confirmWarning,
    clock,
    onDone: onCreated,
    onFailed: (cause) => setWriteError(writeErrorText(cause)),
  });

  /** The result of the last submission is unknown: nothing can be changed. */
  const locked = write.unknown;
  /**
   * What is being sent is fixed at the press of submit, before the code is even sent, and stays
   * fixed while it may have taken effect (an enveloped 5xx / 40901): only the same content goes
   * out again. An edited one would be refused 20901, and the next one book a second form.
   */
  const frozen = locked || write.busy || write.undetermined;
  const errors = checked ? checkNew(draft) : {};
  const change = (patch: Partial<NewDraft>) => setDraft((previous) => ({ ...previous, ...patch }));

  const addRef = () => {
    if (frozen) return;
    const error = refAddError(draft.refs, refType, refId);
    if (error !== undefined || refType === undefined) {
      setAddError(error);
      return;
    }
    const ref: Ref = { ref_type: refType, ref_id: refId.trim() };
    change({ refs: [...draft.refs, ref] });
    setRefId('');
    setAddError(undefined);
  };
  const removeRef = (index: number) => {
    if (frozen) return;
    change({ refs: draft.refs.filter((_, position) => position !== index) });
  };

  const submit = () => {
    if (write.busy || write.phoneMissing || locked || planned) return;
    setChecked(true);
    const problems = checkNew(draft);
    if (hasErrors(problems)) {
      const first = FIELDS.find((key) => problems[key] !== undefined);
      if (first !== undefined) reveal(first === 'refs' ? ids.refId : ids[first]);
      return;
    }
    setWriteError(undefined);
    write.submit(newBody(draft));
  };
  const close = () => {
    if (write.busy || locked) return;
    onClose();
  };
  /**
   * 后台体验 D-4: Esc and × (easy to hit by mistake) ask before throwing a filled form away;
   * 【取消】 closes at once. Nothing is kept for the next opening (a new form, a new key).
   */
  const closeByMistake = () => {
    if (write.busy || locked) return;
    const dirty =
      JSON.stringify(draft) !== JSON.stringify(EMPTY_NEW) ||
      refType !== undefined ||
      refId.trim() !== '';
    if (!dirty) {
      onClose();
      return;
    }
    if (asking.current) return;
    asking.current = true;
    void modal.confirm({
      title: w.discard.title,
      content: w.discard.content,
      okText: w.discard.discard,
      cancelText: w.discard.keep,
      okButtonProps: { danger: true, autoInsertSpace: false },
      autoFocusButton: 'cancel',
      onOk: close,
      afterClose: () => {
        asking.current = false;
      },
    });
  };
  const retry = () => {
    if (write.busy || !locked) return;
    setWriteError(undefined);
    write.retry();
  };
  const check = () => {
    if (write.busy || !locked) return;
    onCheck();
  };

  const preview = booking === undefined ? undefined : w.preview(...booking);

  const subjectShown = needsSubject(draft.reason);
  const platformShown = subjectShown && draft.subject === 'UNION_RECEIVABLE';
  const code = { fontFamily: token.fontFamilyCode, wordBreak: 'break-all' } as const;
  const item = { marginBottom: 0 } as const;

  // Spins while a write is under way; hidden from readers, so the button keeps its name (antd's own
  // `loading` would add to it).
  const busyIcon = write.busy ? <LoadingOutlined aria-hidden="true" spin /> : undefined;

  const buttons = locked ? (
    <Flex justify="flex-end" gap={8}>
      <Button autoInsertSpace={false} disabled={write.busy} onClick={check}>
        {w.check}
      </Button>
      <Button
        type="primary"
        autoInsertSpace={false}
        disabled={write.busy}
        icon={busyIcon}
        onClick={retry}
      >
        {w.retry}
      </Button>
    </Flex>
  ) : (
    <Flex justify="flex-end" gap={8}>
      <Button autoInsertSpace={false} disabled={write.busy} onClick={close}>
        {w.cancel}
      </Button>
      <Button
        type="primary"
        autoInsertSpace={false}
        disabled={write.busy}
        icon={busyIcon}
        aria-disabled={write.phoneMissing ? true : undefined}
        aria-describedby={write.phoneMissing ? ids.phone : undefined}
        {...plannedButtonProps(planned)}
        onClick={submit}
      >
        {waived ? w.submitWaived : w.submit}
      </Button>
    </Flex>
  );
  // 后台体验 D-3: what went wrong and the preview of what will be booked are the last things read
  // before the buttons, in view however far the form is scrolled.
  const footer = (
    <Flex vertical gap={12} style={{ paddingBlock: token.paddingXS }}>
      {write.phoneMissing ? (
        <div id={ids.phone}>
          <Alert type="warning" showIcon message={stepUpTexts.verifyPhoneMissing} />
        </div>
      ) : null}
      <WriteNotices
        unknown={locked ? w.unknown : write.undetermined ? w.unsettled : undefined}
        error={writeError}
      />
      {preview === undefined ? null : (
        <Typography.Text strong style={{ wordBreak: 'break-all' }}>
          {preview}
        </Typography.Text>
      )}
      {buttons}
    </Flex>
  );

  return (
    <Drawer
      open={open}
      width={drawerWidth(DRAWER.detail)}
      title={w.createTitle}
      destroyOnHidden
      maskClosable={false}
      closable={!locked}
      keyboard={!locked}
      footer={footer}
      styles={{ footer: { paddingInline: token.paddingLG } }}
      onClose={closeByMistake}
    >
      <Flex vertical gap={16}>
        <Alert type="warning" showIcon role="note" message={waived ? w.oneStepWaived : w.oneStep} />
        <Form layout="vertical" component="div">
          <Flex vertical gap={16}>
            <Form.Item
              required
              label={l.user}
              htmlFor={ids.user}
              {...feedback(errors.user)}
              style={item}
            >
              <Input
                id={ids.user}
                value={draft.user}
                disabled={frozen}
                autoComplete="off"
                style={code}
                onChange={(event) => change({ user: event.target.value })}
              />
            </Form.Item>
            <Form.Item required label={l.direction} {...feedback(errors.direction)} style={item}>
              <Radio.Group
                id={ids.direction}
                value={draft.direction ?? null}
                disabled={frozen}
                options={DIRECTIONS.map((value) => ({ value, label: directionLabel(value) }))}
                onChange={(event) => change({ direction: event.target.value as Direction })}
              />
            </Form.Item>
            <Form.Item
              required
              label={l.amount}
              htmlFor={ids.amount}
              {...feedback(errors.amount)}
              style={item}
            >
              <Input
                id={ids.amount}
                value={draft.amount}
                disabled={frozen}
                inputMode="decimal"
                autoComplete="off"
                style={{ width: 240, fontVariantNumeric: 'tabular-nums' }}
                onChange={(event) => change({ amount: event.target.value })}
              />
            </Form.Item>
            <Form.Item
              required
              label={l.reason}
              htmlFor={ids.reason}
              {...feedback(errors.reason)}
              style={item}
            >
              <Select<ChoosableReason>
                id={ids.reason}
                value={draft.reason ?? null}
                disabled={frozen}
                virtual={false}
                style={{ width: 240 }}
                options={CHOOSABLE_REASONS.map((value) => ({ value, label: reasonLabel(value) }))}
                onChange={(value: ChoosableReason) => change({ reason: value })}
              />
            </Form.Item>
            <Flex vertical gap={8}>
              <Flex wrap gap={8} align="flex-start">
                <Form.Item label={l.refType} htmlFor={ids.refType} style={item}>
                  <Select<RefType>
                    id={ids.refType}
                    value={refType ?? null}
                    disabled={frozen}
                    virtual={false}
                    style={{ width: 160 }}
                    options={REF_TYPES.map((value) => ({ value, label: refTypeLabel(value) }))}
                    onChange={(value: RefType) => {
                      setRefType(value);
                      setAddError(undefined);
                    }}
                  />
                </Form.Item>
                <Form.Item
                  label={l.refId}
                  htmlFor={ids.refId}
                  {...feedback(addError)}
                  style={{ ...item, flex: 1, minWidth: 240 }}
                >
                  <Flex gap={8}>
                    <Input
                      id={ids.refId}
                      value={refId}
                      disabled={frozen}
                      autoComplete="off"
                      style={code}
                      onChange={(event) => {
                        setRefId(event.target.value);
                        setAddError(undefined);
                      }}
                      onPressEnter={addRef}
                    />
                    <Button
                      icon={<PlusOutlined aria-hidden />}
                      autoInsertSpace={false}
                      disabled={frozen}
                      onClick={addRef}
                    >
                      {w.addRef}
                    </Button>
                  </Flex>
                </Form.Item>
              </Flex>
              <Flex vertical gap={4}>
                {draft.refs.length === 0 ? null : (
                  <Table<Ref>
                    size="small"
                    pagination={false}
                    rowKey={(ref) => `${ref.ref_type}:${ref.ref_id}`}
                    dataSource={[...draft.refs]}
                    columns={[
                      {
                        key: 'type',
                        title: w.refColumns.type,
                        render: (_, ref) => refTypeLabel(ref.ref_type),
                      },
                      {
                        key: 'id',
                        title: w.refColumns.id,
                        render: (_, ref) => <span style={code}>{ref.ref_id}</span>,
                      },
                      {
                        key: 'actions',
                        title: w.refColumns.actions,
                        width: 80,
                        render: (_, ref, index) => (
                          <Button
                            type="link"
                            size="small"
                            danger
                            disabled={frozen}
                            icon={<DeleteOutlined aria-hidden />}
                            aria-label={`${w.removeRef} ${refTypeLabel(ref.ref_type)} ${ref.ref_id}`}
                            onClick={() => removeRef(index)}
                          />
                        ),
                      },
                    ]}
                  />
                )}
                {errors.refs === undefined ? null : (
                  <Typography.Text type="danger">{errors.refs}</Typography.Text>
                )}
                {draft.reason === 'OTHER' ? (
                  <Typography.Text type="secondary">{w.otherRefsHint}</Typography.Text>
                ) : null}
              </Flex>
            </Flex>
            <Form.Item
              required={draft.reason === 'OTHER'}
              label={l.note}
              htmlFor={ids.note}
              {...feedback(errors.note)}
              // Room for the character count under the box.
              style={{ marginBottom: token.margin }}
            >
              <Input.TextArea
                id={ids.note}
                value={draft.note}
                disabled={frozen}
                autoSize={{ minRows: 3, maxRows: 8 }}
                count={{ show: true, max: MAX_NOTE }}
                onChange={(event) => change({ note: event.target.value })}
              />
            </Form.Item>
            {subjectShown ? (
              <Form.Item
                required
                label={l.subject}
                htmlFor={ids.subject}
                {...feedback(errors.subject)}
                style={item}
              >
                <Select<ChoosableSubject>
                  id={ids.subject}
                  value={draft.subject ?? null}
                  disabled={frozen}
                  virtual={false}
                  style={{ width: 240 }}
                  options={CHOOSABLE_SUBJECTS.map((value) => ({
                    value,
                    label: adjustmentsTexts.subject[value],
                  }))}
                  onChange={(value: ChoosableSubject) => change({ subject: value })}
                />
              </Form.Item>
            ) : null}
            {draft.reason === 'PAYOUT_RECOVERY' ? (
              <Typography.Paragraph type="secondary" style={item}>
                {w.payoutSubjectHint}
              </Typography.Paragraph>
            ) : null}
            {platformShown ? (
              <Form.Item
                required
                label={l.platform}
                htmlFor={ids.platform}
                {...feedback(errors.platform)}
                style={item}
              >
                <Select<PlatformCode>
                  id={ids.platform}
                  value={draft.platform ?? null}
                  disabled={frozen}
                  virtual={false}
                  style={{ width: 240 }}
                  options={PLATFORMS.map((value) => ({
                    value,
                    label: platformLabel(value),
                  }))}
                  onChange={(value: PlatformCode) => change({ platform: value })}
                />
              </Form.Item>
            ) : null}
          </Flex>
        </Form>
      </Flex>
      {write.stepUp}
      {modalHolder}
    </Drawer>
  );
}
