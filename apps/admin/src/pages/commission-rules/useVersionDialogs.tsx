// 撤销 / 删除草稿的确认对话框（版本列表、待生效条与版本详情共用）。点【撤销】先查它的影响（revocation.ts），
// 查完才打开对话框，所以一打开说明与受影响草稿就是定下来的；列表重新读取时对话框里的内容不跟着变，只有
// 再查一次才整个换成那一次的：点【重新查】，或结果未知、核对后发现还没有撤销时自动查。同一时刻只有一次
// 查询算数：又点了别的入口、关了对话框或离开页面，晚到的结果都丢掉。删除草稿不用查，点了直接打开。成功后
// 提示、关闭，并让页面把读过的全部重新读一遍。
import { Typography, message } from 'antd';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { MarkerClock } from '../../components/unknown-marker/index.ts';
import { LOADING_DELAY_MS } from '../../motion.ts';
import { commissionRulesTexts as t } from '../../texts/commission-rules.ts';
import { useRulesApi } from './api.ts';
import { versionLabel, type Version } from './model.ts';
import { lookUpRevocation, revokeImpactOf, type RevokeFindings } from './revocation.ts';
import { RevokeContent } from './RevokeContent.tsx';
import { VersionWriteModal } from './VersionWriteModal.tsx';

/** Where 【撤销】 was pressed: the same version has one in its row and one in its strip. */
export type RevokePlace = 'row' | 'strip' | 'detail';

interface TargetBase {
  readonly version: Version;
  /** Where the focus goes back to. */
  readonly opener: HTMLElement;
}
interface RevokeTarget extends TargetBase {
  readonly kind: 'revoke';
  /** The published versions the page had when 【撤销】 was pressed. */
  readonly known: readonly Version[];
  readonly findings: RevokeFindings;
}
interface DeleteTarget extends TargetBase {
  readonly kind: 'deleteDraft';
  readonly onDeleted: (() => void) | undefined;
}
type Target = RevokeTarget | DeleteTarget;

/** The lookup that counts now, by the button that shows it. */
interface Lookup {
  readonly button: string;
}
const LOOK_AGAIN = 'look again';
const buttonOf = (version: Version, place: RevokePlace): string =>
  `${place} ${version.rule_version_id}`;

/** One object for every render: a quick answer never shows the icon. */
const LOOKING_UP = { delay: LOADING_DELAY_MS } as const;

export interface VersionDialogs {
  /** A write was answered 10403 on this page: its write entries are no longer offered. */
  readonly forbidden: boolean;
  /** `published`: all of them as the page has them; used only when they cannot be read again. */
  readonly askRevoke: (
    version: Version,
    place: RevokePlace,
    opener: HTMLElement,
    published: readonly Version[],
  ) => void;
  /** The `loading` of that 【撤销】: its lookup is running. */
  readonly lookingUp: (version: Version, place: RevokePlace) => false | { readonly delay: number };
  /** `onDeleted`: what to do once the draft is gone, instead of reading the page again. */
  readonly askDelete: (version: Version, opener: HTMLElement, onDeleted?: () => void) => void;
  /** The open dialog and the messages: rendered by the page whatever else it shows. */
  readonly element: ReactElement;
}

export function useVersionDialogs({
  clock,
  onRefresh,
}: {
  readonly clock: MarkerClock;
  readonly onRefresh: () => void;
}): VersionDialogs {
  const api = useRulesApi();
  const [notice, noticeHolder] = message.useMessage();
  const [target, setTarget] = useState<Target>();
  const [forbidden, setForbidden] = useState(false);
  const [looking, setLooking] = useState<string>();
  // Read at once by the next click, before the page renders the new state.
  const lookup = useRef<Lookup>(undefined);

  useEffect(
    () => () => {
      lookup.current = undefined;
    },
    [],
  );

  /** Whatever is being looked up no longer counts. */
  const dropLookup = (): void => {
    lookup.current = undefined;
    setLooking(undefined);
  };

  const lookUp = async (
    button: string,
    onFound: (findings: RevokeFindings) => void,
  ): Promise<void> => {
    if (lookup.current?.button === button) return;
    const mine: Lookup = { button };
    lookup.current = mine;
    setLooking(button);
    const findings = await lookUpRevocation(api);
    if (lookup.current !== mine) return;
    dropLookup();
    onFound(findings);
  };

  const close = (): void => {
    const opener = target?.opener;
    dropLookup();
    setTarget(undefined);
    // Once the dialog is gone; the button may be gone too when the list was read again.
    setTimeout(() => {
      if (opener?.isConnected === true) opener.focus();
    }, 0);
  };

  const revoking = target?.kind === 'revoke' ? target : undefined;
  const impact =
    revoking === undefined
      ? undefined
      : revokeImpactOf(revoking.version, revoking.known, revoking.findings);
  /** For the open dialog: this lookup's findings replace the earlier ones as a whole. */
  const lookAgain = (): void =>
    void lookUp(LOOK_AGAIN, (findings) =>
      setTarget((shown) => (shown?.kind === 'revoke' ? { ...shown, findings } : shown)),
    );

  return {
    forbidden,
    askRevoke: (version, place, opener, published) =>
      void lookUp(buttonOf(version, place), (findings) =>
        setTarget({ kind: 'revoke', version, opener, known: published, findings }),
      ),
    lookingUp: (version, place) => (looking === buttonOf(version, place) ? LOOKING_UP : false),
    askDelete: (version, opener, onDeleted) => {
      dropLookup();
      setTarget({ kind: 'deleteDraft', version, opener, onDeleted });
    },
    element: (
      <>
        {noticeHolder}
        {target === undefined ? null : (
          <VersionWriteModal
            key={`${target.kind}:${target.version.rule_version_id}`}
            kind={target.kind}
            version={target.version}
            found={impact?.ending}
            lookup={
              revoking === undefined || impact === undefined
                ? undefined
                : {
                    complete: impact.complete,
                    // Another entry's lookup too: once it has ended, its dialog replaces this one.
                    running: looking !== undefined,
                    causes: revoking.findings.causes,
                    again: lookAgain,
                  }
            }
            onClose={close}
            onRefresh={onRefresh}
            onForbidden={() => setForbidden(true)}
            onDone={() => {
              close();
              void notice.success(t[target.kind].done(versionLabel(target.version)));
              if (target.kind === 'deleteDraft' && target.onDeleted !== undefined)
                target.onDeleted();
              else onRefresh();
            }}
          >
            {impact === undefined ? (
              <Typography.Text>{t.deleteDraft.body(versionLabel(target.version))}</Typography.Text>
            ) : (
              <RevokeContent version={target.version} impact={impact} now={clock.now()} />
            )}
          </VersionWriteModal>
        )}
      </>
    ),
  };
}
