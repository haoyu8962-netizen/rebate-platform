import { BridgeError, call, has, type BridgeMethods } from '@couli/bridge-sdk';
import { useRef, useState, type ReactElement } from 'react';
import { AsyncImage, Button, Sheet } from '../../../../components/base/index.ts';
import { inviteRuleSummary, inviteTexts } from '../../../../texts/invite.ts';

type ShareContent = BridgeMethods['share.open']['params']['content'];

/** Render the same first-party payload that will be sent. Never open the landing page here. */
export function InvitePreview({
  open,
  onClose,
  link,
  code,
  backfillHours = null,
  poster,
}: {
  open: boolean;
  onClose: () => void;
  link: string;
  code?: string;
  backfillHours?: number | null;
  poster: string | null;
}): ReactElement {
  const [pending, setPending] = useState<ShareContent['type'] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [posterFailed, setPosterFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const busy = useRef(false);
  const generation = useRef(0);
  const handle = has('share.open');
  const message = {
    type: 'link',
    url: link,
    title: inviteTexts.messageTitle,
    desc: code ? inviteTexts.withCode(code) : inviteTexts.messageBody,
  } as const;

  function close(): void {
    generation.current++;
    setFailure(null);
    setExpanded(false);
    setPosterFailed(false);
    onClose();
  }

  async function send(content: ShareContent): Promise<void> {
    if (busy.current || handle === null) return;
    const session = generation.current;
    busy.current = true;
    setFailure(null);
    setPending(content.type);
    try {
      const result = await call(handle, { channel: 'system', content });
      if (session === generation.current && result.shared === true) close();
    } catch (error) {
      if (session !== generation.current || (error instanceof BridgeError && error.code === 90004))
        return;
      setFailure(
        error instanceof BridgeError && error.code === 90403
          ? inviteTexts.blocked
          : inviteTexts.failed,
      );
    } finally {
      busy.current = false;
      setPending(null);
    }
  }

  return (
    <Sheet
      open={open}
      title={inviteTexts.previewTitle}
      closeLabel={inviteTexts.close}
      onClose={close}
    >
      <div className="flex min-w-0 flex-col gap-couli-3">
        <div className="flex min-w-0 flex-col gap-couli-2 rounded-couli-card bg-couli-background-muted p-couli-4">
          <p className="text-couli-body leading-couli-body font-couli-semibold">{message.title}</p>
          <p className="text-couli-footnote leading-couli-footnote">{message.desc}</p>
          <p className="text-couli-caption leading-couli-caption text-couli-text-secondary [overflow-wrap:anywhere]">
            {message.url}
          </p>
          <details className="text-couli-footnote leading-couli-footnote">
            <summary className="min-h-11 py-couli-3 font-couli-medium text-couli-brand-emphasis">
              {inviteTexts.guest}
            </summary>
            <div className="flex flex-col gap-couli-2 text-couli-text-secondary">
              <p>{inviteTexts.guestIntro}</p>
              <p>
                {backfillHours === null
                  ? inviteTexts.guestCheck
                  : inviteRuleSummary(backfillHours)[1]}
              </p>
              <p>{inviteTexts.guestPrivacy}</p>
            </div>
          </details>
        </div>
        {poster === null ? null : (
          <div className="flex flex-col items-center gap-couli-2">
            {expanded ? (
              <AsyncImage
                key={attempt}
                src={poster}
                alt={inviteTexts.posterDescription}
                referrerPolicy="no-referrer"
                onError={() => setPosterFailed(true)}
              />
            ) : null}
            {posterFailed ? (
              <Button
                variant="text"
                onClick={() => {
                  setPosterFailed(false);
                  setAttempt((value) => value + 1);
                }}
              >
                {inviteTexts.retryPoster}
              </Button>
            ) : (
              <Button variant="text" onClick={() => setExpanded(!expanded)}>
                {expanded ? inviteTexts.shrinkPoster : inviteTexts.enlargePoster}
              </Button>
            )}
          </div>
        )}
        {failure !== null ? (
          <p role="alert" className="text-couli-footnote leading-couli-footnote">
            {failure}
          </p>
        ) : null}
        {handle === null || failure === inviteTexts.failed ? (
          <p className="text-couli-footnote leading-couli-footnote text-couli-text-secondary">
            {has('clipboard.write') === null && code ? inviteTexts.manual : inviteTexts.copyInstead}
          </p>
        ) : null}
        {handle !== null ? (
          <>
            <Button
              fullWidth
              loading={pending === 'link'}
              disabled={pending !== null}
              onClick={() => void send(message)}
            >
              {inviteTexts.shareLink}
            </Button>
            {poster === null || posterFailed ? null : (
              <Button
                variant="secondary"
                fullWidth
                loading={pending === 'image'}
                disabled={pending !== null}
                onClick={() => void send({ type: 'image', images: [poster] })}
              >
                {inviteTexts.sharePoster}
              </Button>
            )}
          </>
        ) : null}
      </div>
    </Sheet>
  );
}
