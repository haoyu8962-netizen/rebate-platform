// Filter cards above the lists: small labels close to the fields.
import type { ThemeConfig } from 'antd';

/** For the ConfigProvider around a filter card's Form; dialogs and drawers keep the app theme. */
export const FILTER_THEME: ThemeConfig = {
  components: {
    Form: { labelFontSize: 12, verticalLabelPadding: '0 0 4px' },
  },
};
