// The filters above a list: fields on a grid, then 【查询】【重置】 in the last cell. It keeps no
// values and sends nothing: the page owns the draft and applies it in `onSubmit`.
import { LoadingOutlined, SearchOutlined } from '@ant-design/icons';
import { Button, Card, Col, ConfigProvider, Flex, Form, Row, Typography, theme } from 'antd';
import { Children, useState, type ReactElement, type ReactNode } from 'react';
import { useAdminTier } from '../../layout/viewport.ts';
import { componentsTexts } from '../../texts/components.ts';
import { FILTER_THEME } from '../filter-bar/theme.ts';
import { cellWidth, fitting, freeColumns, isFilled, spanOf } from './cells.ts';

export interface FilterCardProps {
  /** FilterField and DateRangeField elements. */
  readonly children: ReactNode;
  readonly onSubmit: () => void;
  readonly onReset: () => void;
  /** The submit button spins and cannot be pressed. */
  readonly loading?: boolean | undefined;
  readonly submitDisabled?: boolean | undefined;
  /** The draft differs from the applied conditions. */
  readonly dirty?: boolean | undefined;
  readonly submitText?: string | undefined;
  readonly resetText?: string | undefined;
  /**
   * `form`: a native form, where Enter in a text box submits by itself. `div` (default): the page
   * binds `onPressEnter` on its text boxes. Never both.
   */
  readonly as?: 'div' | 'form' | undefined;
  /** Cells kept when the rest is folded away; `Infinity` never folds. */
  readonly collapseAfter?: number | undefined;
  /** Without the Card, inside another one. */
  readonly bare?: boolean | undefined;
}

const t = componentsTexts.filterBar;

export function FilterCard({
  children,
  onSubmit,
  onReset,
  loading = false,
  submitDisabled = false,
  dirty = false,
  submitText = t.submit,
  resetText = t.reset,
  as = 'div',
  collapseAfter = 7,
  bare = false,
}: FilterCardProps): ReactElement {
  const { token } = theme.useToken();
  const tier = useAdminTier();
  const [unfolded, setUnfolded] = useState(false);
  const fields = Children.toArray(children);
  const kept = fitting(fields.map(spanOf), collapseAfter);
  const folds = kept < fields.length;
  // A folded field that holds a value would filter unseen.
  const pinnedOpen = fields.slice(kept).some(isFilled);
  const open = unfolded || pinnedOpen;
  // Stays open once a value opened it: clearing that value must not remove the field being edited.
  if (pinnedOpen && !unfolded) setUnfolded(true);
  const shown = open ? fields : fields.slice(0, kept);
  const free = freeColumns(tier, shown.map(spanOf));
  // One of four cells has no room beside the buttons: the note then hangs in the card's padding,
  // so that nothing moves when it appears.
  const noteBelow = free < 12 && !bare;
  const native = as === 'form';

  const form = (
    <ConfigProvider theme={FILTER_THEME}>
      <Form
        layout="vertical"
        colon={false}
        component={as}
        {...(native ? { onFinish: onSubmit } : {})}
      >
        <Row gutter={[16, 16]}>
          {shown}
          <Col flex={`1 1 ${String((cellWidth(tier, 1) / 24) * 100)}%`} style={{ minWidth: 0 }}>
            {/* The blank label keeps the buttons level with the controls beside them. */}
            <Form.Item
              style={{ marginBottom: 0 }}
              {...(free === 24 ? {} : { label: <span aria-hidden>&nbsp;</span> })}
            >
              <Flex align="center" gap={8} wrap={!noteBelow} style={{ position: 'relative' }}>
                {folds ? (
                  <Button
                    type="link"
                    style={{ paddingInline: 0 }}
                    aria-expanded={open}
                    disabled={pinnedOpen}
                    onClick={() => setUnfolded(!open)}
                  >
                    {open ? t.collapse : t.more}
                  </Button>
                ) : null}
                <Button
                  type="primary"
                  htmlType={native ? 'submit' : 'button'}
                  icon={<SearchOutlined aria-hidden />}
                  loading={loading && { icon: <LoadingOutlined aria-hidden /> }}
                  disabled={submitDisabled}
                  {...(native ? {} : { onClick: onSubmit })}
                >
                  {submitText}
                </Button>
                <Button autoInsertSpace={false} onClick={onReset}>
                  {resetText}
                </Button>
                {dirty ? (
                  <Typography.Text
                    type="secondary"
                    style={{
                      whiteSpace: 'nowrap',
                      fontSize: token.fontSizeSM,
                      ...(noteBelow ? { position: 'absolute', top: '100%', left: 0 } : {}),
                    }}
                  >
                    {componentsTexts.filterCard.dirty}
                  </Typography.Text>
                ) : null}
              </Flex>
            </Form.Item>
          </Col>
        </Row>
      </Form>
    </ConfigProvider>
  );
  return bare ? form : <Card>{form}</Card>;
}
