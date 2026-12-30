// Creates a pool, or renames it and switches it on or off. The id of a new pool is made once when
// the dialog opens, so sending the same create again can never make a second pool: 20902 then means
// it exists, and it is read back. An update carries the revision it was based on; on 20902 the pool
// is read again and what the operator changed is kept.
import { Alert, Flex, Form, Input, Modal, Radio } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { useUnsavedFlag } from '../../components/unsaved/index.ts';
import { poolsTexts } from '../../texts/pools.ts';
import { usePoolsApi } from './api.ts';
import {
  POOL_STATUSES,
  codeOf,
  fieldsOf,
  hasUpdate,
  nameValid,
  newPoolId,
  poolDraftOf,
  poolUpdateOf,
  rebased,
  refusalText,
  type Pool,
  type PoolCreate,
  type PoolStatus,
  type PoolUpdate,
} from './model.ts';
import { WriteFooter } from './parts.tsx';
import { useWrite, type Refusal } from './useWrite.ts';

const t = poolsTexts.form;

export interface PoolDialogProps {
  /** The pool to edit; undefined creates one. */
  readonly pool: Pool | undefined;
  readonly onClose: () => void;
  readonly onSaved: (pool: Pool) => void;
  /** Closed without knowing the result, or the pool turned out different: read it again. */
  readonly onStale: () => void;
}

type Body =
  | { readonly kind: 'create'; readonly body: PoolCreate }
  | { readonly kind: 'update'; readonly body: PoolUpdate };

export function PoolDialog({ pool, onClose, onSaved, onStale }: PoolDialogProps): ReactElement {
  const api = usePoolsApi();
  const nameId = useId();
  const statusId = useId();
  const [newId] = useState(() => newPoolId());
  // What the form is compared with; replaced by the latest answer after a conflict.
  const [base, setBase] = useState(pool);
  const [draft, setDraft] = useState(() => poolDraftOf(pool));
  const [nameError, setNameError] = useState<string>();
  const poolId = pool?.pool_id ?? newId;

  const createExists = async (): Promise<Refusal | undefined> => {
    try {
      onSaved(await api.pool(poolId));
      return undefined;
    } catch {
      return { type: 'warning', text: '', result: 'unknown' };
    }
  };
  const updateConflict = async (body: PoolUpdate, again: boolean): Promise<Refusal | undefined> => {
    let latest: Pool;
    try {
      latest = await api.pool(poolId);
    } catch {
      return again
        ? { type: 'warning', text: '', result: 'unknown' }
        : { type: 'error', text: t.conflictUnread };
    }
    // The first submission had been applied, its answer was lost.
    if (again && hasUpdate(latest, body)) {
      onSaved(latest);
      return undefined;
    }
    if (base !== undefined) setDraft(rebased(draft, base, latest));
    setBase(latest);
    onStale();
    return {
      type: 'warning',
      text: again ? t.conflictAgain : t.conflict,
      result: 'settled',
    };
  };

  const write = useWrite<Body, Pool>({
    send: (request) =>
      request.kind === 'create'
        ? api.createPool(request.body)
        : api.updatePool(poolId, request.body),
    onDone: (saved) => {
      onSaved(saved);
      return undefined;
    },
    onRefused: (cause, request, again) => {
      const code = codeOf(cause);
      if (code === 20902)
        return request.kind === 'create' ? createExists() : updateConflict(request.body, again);
      if (code === 20001 && fieldsOf(cause).includes('name')) {
        setNameError(t.nameInvalid);
        return undefined;
      }
      return { type: 'error', text: refusalText(cause) };
    },
  });

  const update = base === undefined ? undefined : poolUpdateOf(base, draft);
  const dirty =
    base === undefined ? draft.name !== '' || draft.status !== 'active' : update !== undefined;
  const typed = dirty && write.phase !== 'unknown';
  useUnsavedFlag(typed);
  const check = () => {
    onStale();
    onClose();
  };
  const discard = useDiscard({
    dirty: typed,
    disabled: write.phase === 'sending',
    text: poolsTexts.cancel,
    onClose: write.phase === 'unknown' ? check : onClose,
  });

  const submit = () => {
    if (!nameValid(draft.name)) {
      setNameError(t.nameInvalid);
      document.getElementById(nameId)?.focus();
      return;
    }
    setNameError(undefined);
    if (base === undefined)
      write.submit({
        kind: 'create',
        body: { pool_id: newId, name: draft.name.trim(), status: draft.status },
      });
    else if (update !== undefined) write.submit({ kind: 'update', body: update });
  };

  const errorId = `${nameId}-error`;
  const effect =
    base === undefined || draft.status === base.status
      ? undefined
      : draft.status === 'disabled'
        ? t.disabling
        : t.enabling;
  return (
    <Modal
      open
      {...DIALOG_PROPS}
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={pool === undefined ? t.create : t.editTitle(pool.name)}
      keyboard={!typed && write.phase !== 'sending'}
      onCancel={discard.close}
      footer={
        <WriteFooter
          write={write}
          cancel={discard.button}
          onCheck={check}
          submit={{
            text: pool === undefined ? t.submitCreate : t.save,
            disabled: base !== undefined && update === undefined,
            onClick: submit,
          }}
        />
      }
    >
      <Flex vertical gap={16}>
        <Form layout="vertical" component="div">
          <Form.Item
            label={t.name}
            htmlFor={nameId}
            required
            {...(nameError === undefined
              ? { extra: t.nameHint }
              : { validateStatus: 'error', help: <span id={errorId}>{nameError}</span> })}
          >
            <Input
              id={nameId}
              autoFocus
              disabled={write.locked}
              value={draft.name}
              aria-invalid={nameError !== undefined}
              {...(nameError === undefined ? {} : { 'aria-describedby': errorId })}
              onChange={(event) => {
                setDraft({ ...draft, name: event.target.value });
                setNameError(undefined);
              }}
              onBlur={() => {
                if (draft.name !== '' && !nameValid(draft.name)) setNameError(t.nameInvalid);
              }}
              onPressEnter={submit}
            />
          </Form.Item>
          <Form.Item label={<span id={statusId}>{t.status}</span>} style={{ marginBottom: 0 }}>
            <Radio.Group
              aria-labelledby={statusId}
              name={`${statusId}-options`}
              disabled={write.locked}
              value={draft.status}
              onChange={(event) => setDraft({ ...draft, status: event.target.value as PoolStatus })}
              options={POOL_STATUSES.map((status) => ({
                value: status,
                label: t.statusOptions[status],
              }))}
            />
          </Form.Item>
        </Form>
        {effect === undefined ? null : <Alert type="warning" showIcon message={effect} />}
      </Flex>
    </Modal>
  );
}
