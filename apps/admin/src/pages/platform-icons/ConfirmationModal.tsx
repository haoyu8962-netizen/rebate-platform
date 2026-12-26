import { ReloadOutlined } from '@ant-design/icons';
import { Alert, Button, Descriptions, Flex, Modal, Typography, theme } from 'antd';
import { DIALOG, DIALOG_BODY, DIALOG_PROPS } from '../../components/dialog/index.ts';
import { platformIconsTexts as t } from '../../texts/platform-icons.ts';
import { currentLabel, time, type ActionError, type Confirmation } from './model.ts';
import { builtinRow, Preview, type PreviewRow } from './Preview.tsx';
import { VersionDetails } from './VersionDetails.tsx';

export function ConfirmationModal({
  action,
  busy,
  error,
  onCancel,
  onConfirm,
  onRefresh,
  onAudit,
  onRegister,
}: {
  readonly action: Confirmation;
  readonly busy: boolean;
  readonly error: ActionError | undefined;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly onRefresh: () => void;
  readonly onAudit: () => void;
  readonly onRegister: () => void;
}) {
  const { token } = theme.useToken();
  const { icon, kind, target } = action;
  const platform = t.names[icon.key];
  const n = target?.version ?? 0;
  const title =
    kind === 'restore'
      ? t.restoreTitle(platform)
      : kind === 'rollback'
        ? t.rollbackName(platform, n)
        : t.publishName(platform, n);
  const rows: PreviewRow[] = [];
  if (kind === 'restore') rows.push(builtinRow(icon.key, t.builtinRestored));
  else if (target)
    rows.push({
      label: kind === 'rollback' ? t.afterRollback(n) : t.afterPublish(n),
      url: target.url,
    });
  if (icon.current)
    rows.push({ label: t.currentVersion(icon.current.version), url: icon.current.url });
  if (kind !== 'restore')
    rows.push(builtinRow(icon.key, icon.current ? t.builtin : t.builtinCurrent));
  const effect =
    kind === 'restore'
      ? t.restoreEffect(platform)
      : kind === 'rollback'
        ? t.rollbackEffect(n)
        : t.publishEffect(n);
  const retained =
    kind === 'restore'
      ? t.restoreRetained(icon.latest_version ?? 0)
      : kind === 'rollback'
        ? t.rollbackRetained(action.retained)
        : t.publishLock(n);
  const needsRefresh = error !== undefined && error.kind !== 'source';
  const latest = error?.kind === 'conflict' ? error.latest : undefined;
  const conflict = error?.kind === 'conflict';
  const failure =
    error === undefined ? null : (
      <Alert
        role="alert"
        type={error.kind === 'failed' ? 'warning' : 'error'}
        showIcon
        message={
          error.kind === 'failed'
            ? error.message
            : error.kind === 'conflict'
              ? t.conflictTitle(t[kind])
              : error.kind === 'version'
                ? t.versionInvalid
                : t.sourceMissing
        }
        description={
          conflict ? (
            <>
              <div>{t.conflict(platform)}</div>
              {latest && (
                <div>
                  {t.latest(
                    currentLabel(latest),
                    time(latest.updated_at),
                    latest.updated_by ?? t.dash,
                  )}{' '}
                  {t.reconsider(
                    kind === 'restore'
                      ? t.restore
                      : kind === 'rollback'
                        ? t.rollbackDecision(n)
                        : t.publishDecision(n),
                  )}
                </div>
              )}
            </>
          ) : undefined
        }
      />
    );
  return (
    <Modal
      {...DIALOG_PROPS}
      open
      width={DIALOG.form}
      styles={{ body: DIALOG_BODY }}
      title={
        <div>
          {title}
          <div>
            <Typography.Text
              type="secondary"
              style={{ fontSize: token.fontSizeSM, fontWeight: 'normal' }}
            >
              {conflict ? icon.key : t.currentSubtitle(icon.key, currentLabel(icon))}
            </Typography.Text>
          </div>
        </div>
      }
      closable={!busy}
      maskClosable={!busy}
      keyboard={!busy}
      onCancel={onCancel}
      footer={
        <Flex justify="end" gap={8}>
          {!conflict && (
            <Button disabled={busy} onClick={onCancel}>
              {t.cancel}
            </Button>
          )}
          {needsRefresh ? (
            <>
              <Button disabled={busy} onClick={onAudit}>
                {t.audit}
              </Button>
              <Button
                disabled={busy}
                type="primary"
                icon={<ReloadOutlined aria-hidden />}
                onClick={onRefresh}
              >
                {t.refreshHistory}
              </Button>
            </>
          ) : error?.kind === 'source' ? (
            <Button key="register" type="primary" onClick={onRegister}>
              {t.register}
            </Button>
          ) : (
            <Button
              key="confirm"
              type="primary"
              danger={kind === 'rollback'}
              loading={busy}
              disabled={busy}
              onClick={onConfirm}
            >
              {t.confirm[kind]}
            </Button>
          )}
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        {conflict ? (
          <>
            {failure}
            <Descriptions
              title={t.openedState}
              size="small"
              column={1}
              colon={false}
              styles={{ label: { width: 80, flex: 'none' } }}
              items={[
                { key: 'current', label: t.current, children: currentLabel(icon) },
                {
                  key: 'target',
                  label: t.targetVersion,
                  children: kind === 'restore' ? t.builtin : t.version(n),
                },
                { key: 'opened', label: t.opened, children: time(action.openedAt) },
              ]}
            />
          </>
        ) : (
          <>
            <Flex vertical gap={8}>
              <Typography.Text strong>{t.preview}</Typography.Text>
              <Preview iconKey={icon.key} rows={rows} />
            </Flex>
            {target && <VersionDetails version={target} rollback={kind === 'rollback'} />}
            {/* Every user of the App and H5 sees the change at the next configuration read. */}
            {failure ?? (
              <Alert role="note" type="warning" showIcon message={effect} description={retained} />
            )}
          </>
        )}
      </Flex>
    </Modal>
  );
}
