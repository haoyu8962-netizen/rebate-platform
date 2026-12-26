// Filter cards above the lists: every control one height, small labels above the fields.
import type { ThemeConfig } from 'antd';

const CONTROL = { controlHeight: 36 } as const;

/** For the ConfigProvider around a filter card's Form; dialogs and drawers keep the app theme. */
export const FILTER_THEME: ThemeConfig = {
  components: {
    Input: CONTROL,
    Select: CONTROL,
    DatePicker: CONTROL,
    Button: CONTROL,
    Form: { labelFontSize: 12, verticalLabelPadding: '0 0 4px' },
  },
};
