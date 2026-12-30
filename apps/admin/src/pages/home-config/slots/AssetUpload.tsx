// Sends one chosen file at once and hands the stored file on. An upload changes no page version, so
// the same file may be sent again; a failed one leaves the present value alone. The answer of an
// earlier choice is dropped and a running upload is aborted when the field goes away.
import { useDataProvider, type BaseRecord } from '@refinedev/core';
import { Button, Flex, Typography, Upload } from 'antd';
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { errorIdOf } from '../../../components/filter-card/index.ts';
import { homeConfigTexts } from '../../../texts/home-config.ts';

const t = homeConfigTexts.popupAsset;

/** What a field with an upload in it takes from the form around it. */
export interface UploadFieldProps {
  readonly onBusyChange?: ((busy: boolean) => void) | undefined;
  readonly disabled?: boolean | undefined;
  /** `id` of the button, for a label. */
  readonly id?: string | undefined;
  readonly describedBy?: string | undefined;
  /** What the form says is wrong; an upload's own refusal comes first. */
  readonly error?: string | undefined;
}

export interface AssetUploadProps<T> extends UploadFieldProps {
  readonly url: string;
  /** Parts sent before the file. */
  readonly parts?: Readonly<Record<string, string>>;
  readonly accept: string;
  readonly hint: string;
  /** There is a file already: the button offers another one. */
  readonly present: boolean;
  /** Why a file is not sent. */
  readonly check: (file: File) => Promise<string | undefined>;
  readonly refusal: (cause: unknown) => string;
  readonly onUploaded: (asset: T) => void;
  /** The present file. */
  readonly children?: ReactNode;
  /** Beside the button. */
  readonly extra?: ReactNode;
}

interface Choice {
  readonly name: string;
  readonly busy: boolean;
  readonly error?: string;
}

export function AssetUpload<T extends BaseRecord>({
  url,
  parts,
  accept,
  hint,
  present,
  check,
  refusal,
  onUploaded,
  onBusyChange,
  disabled = false,
  id,
  describedBy,
  error,
  children,
  extra,
}: AssetUploadProps<T>): ReactElement {
  const getProvider = useDataProvider();
  const [choice, setChoice] = useState<Choice>();
  const alive = useRef(true);
  const latest = useRef(0);
  const aborts = useRef(new Set<AbortController>());
  // The form may have changed while the file was on its way.
  const uploaded = useRef(onUploaded);
  useEffect(() => {
    uploaded.current = onUploaded;
  });

  useEffect(() => {
    const running = aborts.current;
    alive.current = true;
    return () => {
      alive.current = false;
      for (const abort of running) abort.abort();
    };
  }, []);

  const busy = choice?.busy === true;
  const tell = useEffectEvent((value: boolean) => onBusyChange?.(value));
  useEffect(() => {
    if (!busy) return undefined;
    tell(true);
    return () => tell(false);
  }, [busy]);

  const send = async (file: File) => {
    const sequence = latest.current + 1;
    latest.current = sequence;
    const current = () => alive.current && latest.current === sequence;
    const settle = (next: Omit<Choice, 'name'>) => {
      if (current()) setChoice({ name: file.name, ...next });
    };
    settle({ busy: true });
    const problem = await check(file);
    if (problem !== undefined) {
      settle({ busy: false, error: problem });
      return;
    }
    if (!current()) return;
    const abort = new AbortController();
    aborts.current.add(abort);
    try {
      const custom = getProvider().custom;
      if (custom === undefined) throw new Error('Missing custom data provider');
      const payload = new FormData();
      for (const [name, value] of Object.entries(parts ?? {})) payload.append(name, value);
      payload.append('file', file, file.name);
      const response = await custom<T>({
        url,
        method: 'post',
        payload,
        meta: { signal: abort.signal },
      });
      if (!current()) return;
      uploaded.current(response.data);
      settle({ busy: false });
    } catch (cause) {
      settle({ busy: false, error: refusal(cause) });
    } finally {
      aborts.current.delete(abort);
    }
  };

  const shown = choice?.error ?? (busy ? undefined : error);
  const errorId = id === undefined ? undefined : errorIdOf(id);
  const described = [describedBy, shown === undefined ? undefined : errorId]
    .filter((one) => one !== undefined)
    .join(' ');
  return (
    <Flex vertical gap={8} align="flex-start" data-error={error}>
      {children}
      <Flex gap={8} align="center">
        <Upload
          accept={accept}
          multiple={false}
          maxCount={1}
          showUploadList={false}
          fileList={[]}
          disabled={disabled}
          beforeUpload={(file) => {
            void send(file);
            return false;
          }}
        >
          <Button
            size="small"
            disabled={disabled}
            {...(id === undefined ? {} : { id })}
            {...(described === '' ? {} : { 'aria-describedby': described })}
          >
            {busy ? t.uploading : present ? t.reselect : t.choose}
          </Button>
        </Upload>
        {extra}
      </Flex>
      <Typography.Text type="secondary">{hint}</Typography.Text>
      {choice !== undefined && (busy || choice.error !== undefined) ? (
        <Typography.Text style={{ overflowWrap: 'anywhere' }}>{choice.name}</Typography.Text>
      ) : null}
      {shown === undefined ? null : (
        <Typography.Text
          type="danger"
          role="alert"
          {...(errorId === undefined ? {} : { id: errorId })}
        >
          {shown}
        </Typography.Text>
      )}
    </Flex>
  );
}
