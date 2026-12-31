// Activity pages (page_key custom:<name>, shown by H5): the dialog that names a new one, which only
// opens it in the editor (the first save creates it), and the card with its address and how to use it.
import { Button, Card, Flex, Form, Input, Modal, Typography, type InputRef } from 'antd';
import { useRef, useState, type ReactElement } from 'react';
import { CopyText } from '../../components/copy-text/index.ts';
import { DIALOG, DIALOG_PROPS, useDiscard } from '../../components/dialog/index.ts';
import { homeConfigTexts } from '../../texts/home-config.ts';
import { customNameProblem, customPageKey } from './model.ts';
import { Field, inputProps } from './slots/Field.tsx';

const t = homeConfigTexts.customPage;

export function NewPageModal({
  keys,
  onCancel,
  onCreate,
}: {
  /** The pages there are. */
  readonly keys: readonly string[];
  readonly onCancel: () => void;
  readonly onCreate: (key: string) => void;
}): ReactElement {
  const input = useRef<InputRef>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string>();
  const discard = useDiscard({
    dirty: name !== '',
    text: homeConfigTexts.actions.cancel,
    onClose: onCancel,
  });
  const submit = () => {
    const problem = customNameProblem(name, keys);
    if (problem === undefined) onCreate(customPageKey(name));
    else setError(t.errors[problem]);
  };
  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.confirm}
      title={t.create}
      keyboard={name === ''}
      onCancel={discard.close}
      // The dialog takes the focus once it has opened: hand it to the input.
      afterOpenChange={(open) => {
        if (open) input.current?.focus();
      }}
      footer={
        <Flex justify="end" gap={8}>
          {discard.button}
          <Button type="primary" onClick={submit}>
            {t.submit}
          </Button>
        </Flex>
      }
    >
      <Form layout="vertical" component="div">
        <Field label={t.name} required error={error} hint={t.nameHint}>
          {(id, describedBy) => (
            <Input
              {...inputProps(id, describedBy)}
              ref={input}
              autoComplete="off"
              spellCheck={false}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError(undefined);
              }}
              onPressEnter={submit}
            />
          )}
        </Field>
      </Form>
    </Modal>
  );
}

/** Long enough for any usual address: the whole of it can be checked by eye. */
const ADDRESS_LENGTH = 160;

export function CustomPageCard({
  address,
  unread,
  busy,
  onReload,
}: {
  /** null: the server has no usable H5 base address; undefined: none has been read. */
  readonly address: string | null | undefined;
  /** The page is saved, but reading it again failed. */
  readonly unread: boolean;
  readonly busy: boolean;
  readonly onReload: () => void;
}): ReactElement {
  return (
    <Card size="small" title={t.address}>
      <Flex vertical gap={4}>
        {typeof address === 'string' ? (
          <Typography.Text style={{ overflowWrap: 'anywhere' }}>
            <CopyText text={address} maxLength={ADDRESS_LENGTH} />
          </Typography.Text>
        ) : address === null ? (
          <Typography.Text type="warning">{t.noBase}</Typography.Text>
        ) : unread ? (
          // Its own button: the notice that also has one may be closed by now.
          <Flex gap={8} align="center">
            <Typography.Text type="warning">{t.unread}</Typography.Text>
            <Button size="small" disabled={busy} onClick={onReload}>
              {homeConfigTexts.actions.reload}
            </Button>
          </Flex>
        ) : (
          <Typography.Text>{t.unsaved}</Typography.Text>
        )}
        <Typography.Text type="secondary">{t.usage}</Typography.Text>
        <Typography.Text type="secondary">{t.takeDown}</Typography.Text>
      </Flex>
    </Card>
  );
}
