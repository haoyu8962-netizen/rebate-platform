// Hot words, the search box default word and keyword shortcuts (BR-TEXT-28 batch 1;
// /admin/v1/search/*, no step-up): a view inside the home configuration page, self-contained but
// for `onBack`. The three cards are read together and saved one by one, each with its own version.
// While the operations are still planned in the contract the shared placeholder stands in.
import { useDataProvider } from '@refinedev/core';
import { Card, Flex, message } from 'antd';
import { useEffect, useState, type ReactElement } from 'react';
import { FirstLoad, Forbidden, ListFailed } from '../../../components/list-state/index.ts';
import { PageHeader } from '../../../components/page-header/index.ts';
import { PlannedPanel, usePlanned } from '../../../components/planned/index.ts';
import { useHoldPage, useLeaveGuard } from '../../../components/unsaved/index.ts';
import { searchWordsTexts as t } from '../../../texts/search.ts';
import { codeOf } from '../model.ts';
import { DefaultWordCard, HotWordsCard, KeywordRoutesCard } from './cards.tsx';
import {
  DEFAULT_WORD,
  HOT_WORDS,
  KEYWORD_ROUTES,
  SETTINGS_URL,
  type SearchSettings,
} from './model.ts';
import { useSettingCard } from './useSettingCard.ts';

export interface SearchWordsViewProps {
  readonly onBack: () => void;
}

type State = 'loading' | 'failed' | 'forbidden' | SearchSettings;

export function SearchWordsView({ onBack }: SearchWordsViewProps): ReactElement {
  const planned = usePlanned(
    'adminGetSearchSettings',
    'adminUpdateSearchHotWords',
    'adminUpdateSearchKeywordRoutes',
    'adminUpdateSearchDefaultWord',
  );
  const getProvider = useDataProvider();
  const [state, setState] = useState<State>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (planned) return undefined;
    let current = true;
    const read = async (): Promise<State> => {
      try {
        const call = getProvider().custom;
        if (call === undefined) throw new Error('Missing custom data provider');
        return (await call<SearchSettings>({ url: SETTINGS_URL, method: 'get' })).data;
      } catch (cause) {
        return codeOf(cause) === 10403 ? 'forbidden' : 'failed';
      }
    };
    void read().then((next) => {
      if (current) setState(next);
    });
    return () => {
      current = false;
    };
  }, [planned, getProvider, attempt]);

  if (!planned && typeof state === 'object')
    return <Cards settings={state} onBack={onBack} onForbidden={() => setState('forbidden')} />;

  let content: ReactElement;
  if (state === 'forbidden') content = <Forbidden name={t.title} />;
  else if (state === 'failed')
    content = (
      <ListFailed
        name={t.title}
        onRetry={() => {
          setState('loading');
          setAttempt((count) => count + 1);
        }}
      />
    );
  else content = <FirstLoad rows={8} />;
  return (
    <Flex vertical gap={16}>
      <PageHeader title={t.title} back={{ label: t.back, onClick: onBack }} />
      {planned ? <PlannedPanel /> : <Card>{content}</Card>}
    </Flex>
  );
}

function Cards({
  settings,
  onBack,
  onForbidden,
}: SearchWordsViewProps & {
  readonly settings: SearchSettings;
  readonly onForbidden: () => void;
}): ReactElement {
  const [toast, toastHolder] = message.useMessage();
  const events = { onSaved: (text: string) => void toast.success(text), onForbidden };
  const hotWords = useSettingCard(HOT_WORDS, settings, events);
  const defaultWord = useSettingCard(DEFAULT_WORD, settings, events);
  const routes = useSettingCard(KEYWORD_ROUTES, settings, events);
  const cards = [hotWords, defaultWord, routes];
  const dirty = cards.some((card) => card.dirty);
  useHoldPage(dirty);
  const guardLeave = useLeaveGuard();

  const back = () => {
    if (cards.some((card) => card.busy)) return;
    // The page around this view may hold unsaved text of its own, which going back does not lose.
    if (dirty) guardLeave(onBack);
    else onBack();
  };

  return (
    <Flex vertical gap={16}>
      {toastHolder}
      <PageHeader title={t.title} back={{ label: t.back, onClick: back }} />
      <HotWordsCard card={hotWords} />
      <DefaultWordCard card={defaultWord} />
      <KeywordRoutesCard card={routes} />
    </Flex>
  );
}
