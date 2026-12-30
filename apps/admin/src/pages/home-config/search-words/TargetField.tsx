// Jump target of a keyword shortcut. A minimal stand-in with the props of the shared TargetField
// of the slot forms (F1-16a), to be replaced by it once that is merged. The names come from
// contracts/routes.json; a stored name that is not listed is shown as it is.
import { bridge } from '@couli/contracts-ts';
import { Flex, Input, Select, Typography, theme } from 'antd';
import { useId, useState, type ReactElement } from 'react';
import { searchWordsTexts } from '../../../texts/search.ts';
import { EXTERNAL_ROUTE, type RouteTarget } from './model.ts';

const t = searchWordsTexts.target;

/** Full-screen gates and overlays, no pages to jump to; the route table has no field that says so. */
const NOT_PAGES: ReadonlySet<string> = new Set(['Launch', 'ForceUpdate', 'AuthSheet', 'JumpTip']);

/** The pages offered: opened inside the App and shipped on at least one platform. */
const ROUTES: readonly string[] = bridge.releaseRouteNames.filter((name) => {
  const { entry, since } = bridge.routes[name];
  return (
    (entry as readonly string[]).includes('in_app') &&
    Object.values(since).some((version) => version !== null) &&
    !NOT_PAGES.has(name)
  );
});

export interface TargetFieldProps {
  /** Read when mounted; give the field a new `key` to show another target. */
  readonly value: RouteTarget | undefined;
  /** undefined while no page is chosen or the parameters are not a JSON object. */
  readonly onChange: (value: RouteTarget | undefined) => void;
  readonly allowExternal: boolean;
  readonly disabled: boolean;
  readonly errors: readonly string[];
}

type Params = Record<string, unknown>;

function paramsOf(text: string): Params | undefined {
  if (text.trim() === '') return {};
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Params)
      : undefined;
  } catch {
    return undefined;
  }
}

export function TargetField({
  value,
  onChange,
  allowExternal,
  disabled,
  errors,
}: TargetFieldProps): ReactElement {
  const { token } = theme.useToken();
  const errorId = useId();
  const [route, setRoute] = useState(value?.route);
  const [text, setText] = useState(() => JSON.stringify(value?.params ?? {}));
  const params = paramsOf(text);
  const problems = params === undefined ? [t.paramsInvalid] : errors;
  const invalid =
    problems.length === 0
      ? {}
      : { status: 'error' as const, 'aria-invalid': true, 'aria-describedby': errorId };

  const change = (nextRoute: string | undefined, nextText: string) => {
    setRoute(nextRoute);
    setText(nextText);
    const next = paramsOf(nextText);
    onChange(
      nextRoute === undefined || next === undefined
        ? undefined
        : { route: nextRoute, params: next },
    );
  };

  return (
    <Flex vertical gap={4} style={{ flex: 1, minWidth: 0 }}>
      <Flex gap={8} align="flex-start">
        <Select<string>
          aria-label={t.route}
          placeholder={t.routePlaceholder}
          showSearch
          virtual={false}
          value={route ?? null}
          options={ROUTES.filter((name) => allowExternal || name !== EXTERNAL_ROUTE).map(
            (name) => ({ value: name, label: name }),
          )}
          disabled={disabled}
          {...invalid}
          onChange={(name) => change(name, '{}')}
          style={{ width: 200, flex: 'none' }}
        />
        {route === EXTERNAL_ROUTE && params !== undefined ? (
          <Input
            aria-label={t.url}
            placeholder={t.urlPlaceholder}
            value={typeof params['url'] === 'string' ? params['url'] : ''}
            disabled={disabled}
            {...invalid}
            onChange={(event) =>
              change(route, JSON.stringify({ ...params, url: event.target.value.trim() }))
            }
          />
        ) : (
          <Input.TextArea
            aria-label={t.params}
            value={text}
            spellCheck={false}
            autoSize={{ minRows: 1, maxRows: 6 }}
            disabled={disabled}
            {...invalid}
            onChange={(event) => change(route, event.target.value)}
            style={{ fontFamily: token.fontFamilyCode }}
          />
        )}
      </Flex>
      {problems.length === 0 ? null : (
        <Flex vertical id={errorId}>
          {problems.map((problem) => (
            <Typography.Text key={problem} type="danger">
              {problem}
            </Typography.Text>
          ))}
        </Flex>
      )}
    </Flex>
  );
}
